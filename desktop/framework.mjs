// Native main-process grants only. A build executes trusted project code and
// may resolve dependencies. Private homes keep personal settings out of scope.
import {execFile,spawn} from 'node:child_process'
import {constants} from 'node:fs'
import {link,lstat,mkdtemp,open,readdir,realpath,rename,rm,stat,writeFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {promisify,isDeepStrictEqual} from 'node:util'
import {digest,MiB,projectRoot,reportFile,scan} from '../tracker/project.mjs'
import {runtimeFor,runtimeUnchanged} from './runtime.mjs'
import {snapshotReports,collectReports} from './framework-reports.mjs'

const windows=process.platform==='win32',mac=process.platform==='darwin'
const plans=new WeakMap(),active=new Set()
const configs={
  maven:/(^|\/)pom\.xml$/i,
  gradle:/(^|\/)(?:[^/]+\.gradle(?:\.kts)?|gradle\.properties|gradle\.lockfile|gradle\/[^/]+\.toml)$|(^|\/)buildSrc\//i,
  pytest:/(^|\/)(?:pytest\.ini|pytest\.toml|pyproject\.toml|setup\.cfg|tox\.ini|conftest\.py)$/i
}
const entryNames={
  maven:['pom.xml'],
  gradle:['build.gradle','build.gradle.kts','settings.gradle','settings.gradle.kts'],
  pytest:['pytest.ini','pytest.toml','pyproject.toml','tox.ini','setup.cfg','conftest.py']
}
class FrameworkError extends Error {}
function fail(message,code='FRAMEWORK_ERROR') {throw Object.assign(new FrameworkError(message),{code})}
const changed=()=>fail('工程、构建配置或测试环境已变化，请重新授权。')
const conflict=()=>fail('专用报告文件已存在或被其他程序修改，请保留原文件并检查报告路径。','REPORT_CONFLICT')
const unavailable=kind=>fail(kind==='pytest'?'请选择安装了 pytest 的 Python 3 解释器。':
  '请选择已安装的 '+(kind==='maven'?'Maven':'Gradle')+' 发行版入口，并确认已安装 JDK 17 或更高版本。','RUNTIME_UNAVAILABLE')
const inside=(dir,file)=>{
  const rel=path.relative(dir,file)
  return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep)
}
async function info(file) {
  try {return await lstat(file)} catch(err){if(err.code!=='ENOENT')throw err}
}
async function identity(root,file,executable=false) {
  const actual=await realpath(file)
  if(inside(root,actual)||/^[/\\]{2}/.test(actual))changed()
  const s=await stat(actual)
  if(!s.isFile()||(!windows&&((s.mode&2)||(executable&&!(s.mode&0o111)))))changed()
  return [actual,s.dev,s.ino,s.ctimeMs,s.mtimeMs,s.size].join(':')
}

function installers(kind) {
  const tool=kind==='maven'?'mvn':'gradle'
  if(windows)return ['C:\\Program Files','C:\\Tools'].map(base=>path.join(base,kind,'bin',kind==='maven'?'mvn.cmd':'gradle.bat'))
  const bases=mac?['/opt/homebrew','/usr/local']:['/usr','/usr/local']
  return [...bases.map(base=>base+'/bin/'+tool),'/opt/'+kind+'/bin/'+tool]
}

// Derive the JVM entry from an installed distribution, never run mvnw,
// gradlew, .bat files or launcher scripts. No selected tool runs at preview.
async function distribution(root,kind,file) {
  const maven=kind==='maven',actual=await realpath(file)
  const valid=maven?/^mvn(?:\.cmd)?$/i:/^gradle(?:\.bat)?$/i
  if(!valid.test(path.basename(file))||!valid.test(path.basename(actual))||inside(root,file))changed()
  const base=path.dirname(path.dirname(actual))
  for(const home of [base,path.join(base,'libexec')]){
    const lib=path.join(home,'lib')
    const jars=await readdir(lib).catch(()=>[])
    const main=maven?(await readdir(path.join(home,'boot')).catch(()=>[])).find(n=>/^plexus-classworlds-[\d.]+\.jar$/.test(n)):
      jars.find(n=>/^gradle-gradle-cli-main-[\d.]+\.jar$/.test(n))||jars.find(n=>/^gradle-launcher-[\d.]+\.jar$/.test(n))
    if(!main)continue
    const version=(maven?jars.find(n=>/^maven-core-[\d.]+\.jar$/.test(n)):main)?.match(/([\d.]+)\.jar$/)?.[1]
    const jar=path.join(home,maven?'boot':'lib',main)
    const deps=[jar,...(maven?[path.join(home,'bin','m2.conf')]:[])]
    const stamps=await Promise.all([identity(root,file,true),...deps.map(dep=>identity(root,dep))])
    return {file,jar,home,deps,stamps,label:(maven?'Maven':'Gradle')+(version?' '+version:'')}
  }
  unavailable(kind)
}

async function discover(project,kind,selected) {
  const {root}=project
  if(selected!==undefined&&(typeof selected!=='string'||!path.isAbsolute(selected)||/^[/\\]{2}/.test(selected)||/[\u0000-\u001f]/.test(selected)))unavailable(kind)
  if(kind==='pytest'){
    const python=selected===undefined?await runtimeFor(root,'check.py'):null
    const file=selected??python?.file
    if(!file||!/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/i.test(path.basename(file)))unavailable(kind)
    if(inside(root,file)&&!/^\.?venv[\\/](?:bin|Scripts)[\\/]/i.test(path.relative(root,file)))unavailable(kind)
    try {
      const stamp=await identity(root,file,true)
      if(!/^python(?:3(?:\.\d+)?)?(?:\.exe)?$/i.test(path.basename(await realpath(file))))unavailable(kind)
      // A venv's symlink path must remain intact or Python loses its packages.
      if(python)await promisify(execFile)(file,['-I','-B','-c','import importlib.util,sys;sys.exit(importlib.util.find_spec("pytest") is None)'],
        {cwd:path.dirname(file),env:{NODE_V8_COVERAGE:''},timeout:4000,windowsHide:true,shell:false})
      return {file,stamps:[stamp],deps:[],label:'pytest · '+(python?.label||'Python 3')}
    }catch{unavailable(kind)}
  }
  const java=await runtimeFor(root,'Check.java')
  if(!java||parseInt(java.label.slice(5),10)<17)unavailable(kind)
  for(const file of selected?[selected]:installers(kind)){
    try{
      const tool=await distribution(root,kind,file)
      return {...tool,java,label:tool.label+' · '+java.label}
    }catch{}
  }
  unavailable(kind)
}

// Tracker ignores hidden directories. Fingerprint only these known build
// inputs separately; never expose their contents in the plan or a receipt.
async function hiddenInputs(project,kind) {
  const {root}=project
  const values={}
  if(kind==='maven'){
    const folder=await info(path.join(root,'.mvn'))
    if(folder&&!folder.isDirectory())changed()
  }
  const files=kind==='maven'?['.mvn/jvm.config','.mvn/maven.config','.mvn/extensions.xml']:
    kind==='pytest'?['.pytest.ini','.pytest.toml']:[]
  for(const name of files){
    const file=path.join(root,name),s=await info(file)
    if(!s)continue
    if(!s.isFile()||s.nlink!==1||s.size>2*MiB||await realpath(file)!==file)changed()
    const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try{
      const actual=await handle.stat()
      if(s.dev!==actual.dev||s.ino!==actual.ino||actual.size!==s.size)changed()
      const bytes=Buffer.alloc(s.size)
      if((await handle.read(bytes,0,s.size,0)).bytesRead!==s.size)changed()
      values[name]=digest(bytes)
    }finally{await handle.close()}
  }
  return values
}
async function inspect(project,kind,guard) {
  const state=await scan(project,new Map(),null,guard,()=>{})
  const files=Object.keys(state.files).sort()
  const entry=entryNames[kind].find(name=>state.files[name])||
    (kind==='pytest'&&files.find(name=>/(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/.test(name)))
  const guarded=Object.fromEntries(files.filter(name=>name===entry||configs[kind].test(name)).map(name=>[name,state.files[name]]))
  for(const name of entryNames[kind]){
    if(!state.files[name]&&await info(path.join(project.root,name)))changed()
  }
  const hidden=await hiddenInputs(project,kind)
  guard()
  return {state,entry,guarded,hidden}
}

const marker=(plan,body)=>'\n<!-- intent-review '+digest(JSON.stringify([plan.worktree,plan.kind,body]))+' -->\n'
async function previous(project,plan,guard) {
  let report
  try{report=await reportFile(project,plan.reportPath,guard)}
  catch(err){guard();if(err.code==='ENOENT')return null;conflict()}
  const at=report.xml.lastIndexOf('\n<!-- intent-review ')
  if(at<0||report.xml.slice(at)!==marker(plan,report.xml.slice(0,at)))conflict()
  return report.hash+':'+report.mtimeMs
}
async function publish(project,plan,prior,body,guard) {
  const data=body+marker(plan,body)
  if(Buffer.byteLength(data)>2*MiB)fail('汇总报告过大，请缩小测试范围。')
  const file=path.join(project.root,plan.reportPath)
  const temp=path.join(project.root,'.intent-'+randomUUID()+'.tmp')
  if(await previous(project,plan,guard)!==prior)conflict()
  guard()
  await writeFile(temp,data,{flag:'wx',mode:0o600})
  try{
    if(await previous(project,plan,guard)!==prior)conflict()
    guard()
    if(prior===null)await link(temp,file)
    else await rename(temp,file)
  }finally{await rm(temp,{force:true})}
  const report=await reportFile(project,plan.reportPath,guard)
  if(report.hash!==digest(data))conflict()
  return report
}

export async function prepareFramework(root,kind,options={}) {
  try{
    if(!Object.hasOwn(configs,kind)||typeof kind!=='string'||typeof root!=='string'||!path.isAbsolute(root)||
      /^[/\\]{2}/.test(root)||!options||Object.keys(options).some(k=>k!=='executable'))changed()
    const project=await projectRoot(root)
    const {state,guarded,hidden,entry}=await inspect(project,kind,()=>{})
    if(!entry||!state.complete)fail('未找到可核对的构建文件或测试入口，请选择对应工程根目录。')
    const reportPath='验收助手-'+kind+'.xml'
    await previous(project,{worktree:project.worktree,kind,reportPath},()=>{})
    const tool=await discover(project,kind,options.executable)
    const plan=Object.freeze({root:project.root,worktree:project.worktree,kind,entry,hash:guarded[entry],
      reportPath,runtimeLabel:tool.label,runtimePath:tool.file,guarded:Object.freeze(guarded)})
    plans.set(plan,{project,tool,hidden})
    return plan
  }catch(err){
    if(err instanceof FrameworkError)throw err
    fail('无法核对本机工程或测试工具，请检查路径和读取权限。')
  }
}

// Import the installed pytest before exposing project modules. Keep normal
// root and src imports, together with the project's own pytest configuration.
const pytestMain=`import os, sys, pytest
root = os.getcwd()
src = os.path.join(root, "src")
sys.path.insert(0, root)
if os.path.isdir(src) and not os.path.islink(src):
    sys.path.insert(0, src)
sys.exit(pytest.main(sys.argv[1:]))
`
async function command(plan,context,home,reportPath) {
  const {tool,hidden}=context
  const {root,kind,guarded}=plan
  const env={
    HOME:home,USERPROFILE:home,TMPDIR:home,TEMP:home,TMP:home,XDG_CONFIG_HOME:home,XDG_CACHE_HOME:home,
    LANG:mac?'en_US.UTF-8':'C.UTF-8',NODE_V8_COVERAGE:'',
    PATH:windows?'C:\\Windows\\System32':'/usr/bin:/bin'
  }
  if(kind==='pytest'){
    const selected=['pytest.ini','.pytest.ini','pytest.toml','.pytest.toml','pyproject.toml','tox.ini','setup.cfg']
      .find(name=>guarded[name]||hidden[name])
    const config=selected?path.join(root,selected):path.join(home,'pytest.ini')
    if(!selected)await writeFile(config,'[pytest]\n',{flag:'wx',mode:0o600})
    env.PYTEST_DISABLE_PLUGIN_AUTOLOAD='1'
    return {file:tool.file,env,args:['-I','-B','-X','utf8','-c',pytestMain,'-c',config,
      '--rootdir',root,'--confcutdir',root,'-p','no:cacheprovider','--junitxml',path.join(root,reportPath)]}
  }
  const java=tool.java.file
  env.JAVA_HOME=path.dirname(path.dirname(java))
  env.PATH=path.dirname(java)+path.delimiter+env.PATH
  if(/["\r\n]/.test(home))changed()
  env.JAVA_TOOL_OPTIONS='"-Duser.home='+home+'" "-Djava.io.tmpdir='+home+'" -Dfile.encoding=UTF-8'
  const launch=['-cp',tool.jar]
  if(kind==='maven'){
    env.MAVEN_USER_HOME=path.join(home,'.m2')
    const settings=path.join(home,'settings.xml')
    await writeFile(settings,'<settings/>',{flag:'wx',mode:0o600})
    return {file:java,env,args:[...launch,'-Dmaven.home='+tool.home,'-Dclassworlds.conf='+path.join(tool.home,'bin','m2.conf'),
      '-Dmaven.multiModuleProjectDirectory='+root,'org.codehaus.plexus.classworlds.launcher.Launcher',
      '--batch-mode','--no-transfer-progress','--settings',settings,'--global-settings',settings,
      '-Dmaven.repo.local='+path.join(home,'repository'),'--file',path.join(root,'pom.xml'),'test']}
  }
  env.GRADLE_USER_HOME=path.join(home,'gradle')
  return {file:java,env,args:[...launch,'-Dorg.gradle.appname=gradle','-Dorg.gradle.internal.instrumentation.agent=false',
    'org.gradle.launcher.GradleMain','--no-daemon','--console=plain','--no-build-cache','--rerun-tasks',
    '--project-cache-dir',path.join(home,'cache'),'--project-dir',root,'--max-workers=2',
    '-Dorg.gradle.java.installations.auto-download=false','-Dorg.gradle.jvmargs=','test']}
}

function execute({file,env,args},cwd,signal) {
  signal.throwIfAborted()
  return new Promise((resolve,reject)=>{
    const child=spawn(file,args,{cwd,env,stdio:'ignore',shell:false,windowsHide:true,detached:!windows})
    function stop(){
      if(!child.pid||child.exitCode!==null||child.signalCode!==null)return
      if(windows){
        const taskkill=path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe')
        execFile(taskkill,['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:3000,env:{NODE_V8_COVERAGE:''}},
          err=>{if(err)child.kill('SIGKILL')})
      }else{
        try{process.kill(-child.pid,'SIGKILL')}catch{child.kill('SIGKILL')}
      }
    }
    signal.addEventListener('abort',stop,{once:true})
    child.once('error',()=>{signal.removeEventListener('abort',stop);reject(new FrameworkError('本机测试环境启动失败。'))})
    child.once('close',code=>{signal.removeEventListener('abort',stop);resolve(code)})
  })
}

async function validate(plan,{project,tool,hidden},guard) {
  guard()
  const current=await projectRoot(project.original)
  if(current.worktree!==plan.worktree||tool.java&&!await runtimeUnchanged(tool.java))changed()
  const stamps=await Promise.all([identity(plan.root,tool.file,true),...tool.deps.map(dep=>identity(plan.root,dep))])
  if(!isDeepStrictEqual(tool.stamps,stamps))changed()
  const next=await inspect(project,plan.kind,guard)
  if(next.entry!==plan.entry||!isDeepStrictEqual(plan.guarded,next.guarded)||!isDeepStrictEqual(next.hidden,hidden))changed()
  return next.state
}

export async function runFramework(plan,{signal,timeoutMs=120000}={}) {
  const context=plans.get(plan)
  if(!context)changed()
  const {root,kind,worktree}=plan
  const {project}=context
  if(active.has(worktree))fail('该项目已有测试正在运行。')
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>600000)fail('测试超时时间无效。')
  const control=new AbortController()
  const abort=()=>control.abort()
  const guard=()=>{
    if(signal?.aborted)fail('已取消本次测试。')
    if(control.signal.aborted)fail('测试超时，已停止本次运行。')
  }
  const reportPath=kind==='pytest'?'验收助手-临时-'+randomUUID()+'.xml':undefined
  const options={reportPath,signal:control.signal}
  let home,raw
  active.add(worktree)
  const timer=setTimeout(abort,timeoutMs)
  signal?.addEventListener('abort',abort,{once:true})
  try{
    guard()
    home=await mkdtemp(path.join(tmpdir(),'intent-framework-'))
    const launch=await command(plan,context,home,reportPath)
    const first=await validate(plan,context,guard)
    if(!first.complete)fail('运行前无法完整核对受测版本。')
    const prior=await previous(project,plan,guard)
    const before=await snapshotReports(root,kind,options)
    guard()
    if(reportPath)raw=path.join(root,reportPath)
    const started=Date.now()
    const exitCode=await execute(launch,root,control.signal)
    const endedAtMs=Date.now()
    guard()
    const collected=await collectReports(root,kind,started,{...options,before,exitCode,endedAtMs})
    const after=await validate(plan,context,guard)
    guard()
    const report=collected?await publish(project,plan,prior,collected.xml,guard):null
    guard()
    const confirmedVersion=!!report&&after.complete&&after.snapshot===first.snapshot
    const error=!report?'未取得本次可核对的用例，请检查测试环境、依赖和报告。':
      !confirmedVersion?'测试期间工程有变化或读取不完整，请重新运行。':
      exitCode!==0?'测试未通过，请核对失败用例。':''
    return {ok:!error,error,exitCode,report,worktree,confirmedVersion,complete:confirmedVersion,
      snapshot:first.snapshot,files:first.files,startedAt:new Date(started).toISOString(),at:new Date(endedAtMs).toISOString()}
  }catch(err){
    plans.delete(plan)
    guard()
    if(err instanceof FrameworkError)throw err
    fail('无法安全核对工程或本次测试报告，请检查文件和权限后重新授权。')
  }finally{
    clearTimeout(timer)
    signal?.removeEventListener('abort',abort)
    try{
      if(raw&&(await projectRoot(project.original)).worktree===worktree)await rm(raw,{force:true})
    }finally{
      active.delete(worktree)
      if(home)await rm(home,{recursive:true,force:true,maxRetries:3})
    }
  }
}
