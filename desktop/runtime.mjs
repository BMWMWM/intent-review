// Only system installation locations. Never resolve a command via PATH, an
// active virtual environment, a project setting, or a file supplied by IPC.
import {execFile} from 'node:child_process'
import {mkdtemp,readdir,realpath,rm,stat,writeFile} from 'node:fs/promises'
import {homedir,tmpdir} from 'node:os'
import path from 'node:path'
import {promisify} from 'node:util'
import {runUnittest,suiteFor} from './suites.mjs'

const exec = promisify(execFile)
const windows = process.platform === 'win32'
const mac = process.platform === 'darwin'
const environment = () => ({LANG:mac?'en_US.UTF-8':'C.UTF-8',NODE_V8_COVERAGE:''})
const inside = (dir,file) => {
  const rel = path.relative(dir,file)
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}

async function locations(python) {
  const candidates = []
  const add = (file,base=path.dirname(file)) => candidates.push({file,base})
  async function installed(parent,pattern,relative) {
    const names = await readdir(parent).catch(()=>[])
    for (const name of names.filter(n=>pattern.test(n)).sort().reverse().slice(0,24)) {
      add(path.join(parent,name,relative),parent)
    }
  }
  if (windows) {
    for (const base of ['C:\\Program Files','C:\\Program Files (x86)']) {
      if (python) await installed(base,/^Python3\d+$/i,'python.exe')
      else {
        for (const vendor of ['Java','Eclipse Adoptium','Microsoft','Amazon Corretto','BellSoft']) {
          await installed(path.join(base,vendor),/^(?:jdk|LibericaJDK|corretto)[-\d.]/i,'bin/java.exe')
        }
      }
    }
    if (python) {
      await installed(path.join(homedir(),'AppData/Local/Programs/Python'),/^Python3\d+$/i,'python.exe')
      for (let i=15;i>=8;i--) add('C:\\Python3'+i+'\\python.exe')
    }
  } else if (mac) {
    for (const base of ['/opt/homebrew','/usr/local']) {
      if (python) add(base+'/bin/python3',base)
      else for (const version of ['@17','@21','','@11']) add(base+'/opt/openjdk'+version+'/bin/java',base)
    }
    if (python) {
      add('/Library/Frameworks/Python.framework/Versions/Current/bin/python3','/Library/Frameworks/Python.framework')
      add('/Library/Developer/CommandLineTools/usr/bin/python3','/Library/Developer/CommandLineTools')
      add('/Applications/Xcode.app/Contents/Developer/usr/bin/python3','/Applications/Xcode.app')
    } else {
      // /usr/bin/java is a launcher which can display an installation prompt.
      await installed('/Library/Java/JavaVirtualMachines',/\.jdk$/i,'Contents/Home/bin/java')
    }
  } else if (python) {
    add('/usr/bin/python3')
    add('/usr/local/bin/python3')
  } else {
    add('/usr/bin/java','/usr')
    add('/usr/local/bin/java','/usr/local')
    add('/opt/java/openjdk/bin/java','/opt/java/openjdk')
    await installed('/usr/lib/jvm',/^(?:java-|jdk-|default-java)/,'bin/java')
  }
  return candidates
}

async function identity(file) {
  if (await realpath(file)!==file) throw Error()
  const s = await stat(file)
  if (!s.isFile() || (!windows && (!(s.mode&0o111) || (s.mode&0o002)))) throw Error()
  return [s.dev,s.ino,s.size,s.ctimeMs,s.mtimeMs].join(':')
}

export async function runtimeFor(root,entry,reportPath) {
  const ext = path.extname(entry).toLowerCase()
  if (['.js','.cjs','.mjs'].includes(ext)) {
    return {kind:'node',label:'Node.js '+process.versions.node,file:process.execPath}
  }
  if (ext!=='.py' && ext!=='.java') return null
  const python = ext==='.py'
  for (const candidate of await locations(python)) {
    try {
      const file = await realpath(candidate.file)
      if (!inside(candidate.base,file) || inside(root,file) || /^[/\\]{2}/.test(file)) continue
      const stamp = await identity(file)
      if (!python) await identity(path.join(path.dirname(file),windows?'javac.exe':'javac'))
      const args = python?['-I','-S','-B','--version']:['--version']
      const {stdout,stderr} = await exec(file,args,{
        cwd:path.dirname(file),env:environment(),timeout:4000,killSignal:'SIGKILL',
        maxBuffer:8192,windowsHide:true,shell:false
      })
      const version = (stdout||stderr).trim().match(python?
        /^Python (3\.\d+(?:\.\d+)?)\b/:/^(?:openjdk|java) (\d+(?:\.\d+)*)\b/i)?.[1]
      if (!version || (!python && parseInt(version,10)<11)) continue
      const suite = suiteFor(entry)
      const label = (python?'Python ':'Java ')+version+(suite?' · unittest':'')
      return {kind:python?'python':'java',file,stamp,label,suite,root,reportPath}
    } catch { /* Try another supported installation. */ }
  }
  return null
}

export async function runtimeUnchanged(runtime) {
  if (runtime.kind==='node') return true
  try { return runtime.stamp===await identity(runtime.file) } catch { return false }
}

// The bootstrap is constant. The path is a separate argv item, never source
// code. Only the already verified bytes are compiled, with normal script-local
// imports, __file__ and argv. Do not create __pycache__ in the project.
const bootstrap = `import os, sys
sys.argv.pop(0)
__file__ = sys.argv[0]
sys.path.insert(0, os.path.dirname(__file__))
exec(compile(sys.stdin.buffer.read(), __file__, "exec"))
`

export async function launchSource(runtime,entry,bytes,launch) {
  if (runtime.suite==='unittest') {
    return runUnittest(runtime,entry,bytes,options=>launch({...options,env:environment()}))
  }
  if (runtime.kind==='python') {
    return launch({args:['-I','-B','-X','utf8','-c',bootstrap,entry],env:environment(),input:bytes})
  }
  // JDK source-file mode reads a pathname, not stdin. Stage only the checked
  // source, outside the project, and remove it on exit, cancellation or error.
  const dir = await mkdtemp(path.join(tmpdir(),'intent-review-java-'))
  try {
    const source = path.join(dir,path.basename(entry).slice(0,-5)+'.java')
    await writeFile(source,bytes,{flag:'wx',mode:0o600})
    return await launch({args:['-Dfile.encoding=UTF-8',source],env:environment()})
  } finally { await rm(dir,{recursive:true,force:true}) }
}
