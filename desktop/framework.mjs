// Native main-process grants only. A build executes trusted project code and
// may resolve dependencies. Private homes keep personal settings out of scope.
import {execFile,spawn} from 'node:child_process'
import {treeCancellation} from './process-tree.mjs'
import {constants} from 'node:fs'
import {link,lstat,mkdir,mkdtemp,open,readdir,realpath,rename,rm,stat,writeFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {promisify,isDeepStrictEqual} from 'node:util'
import {digest,MiB,projectRoot,reportFile,scan} from '../tracker/project.mjs'
import {runtimeFor,runtimeUnchanged} from './runtime.mjs'
import {snapshotReports,collectReports,verifiedErrors} from './framework-reports.mjs'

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
// Incremental JVM builds can still run an old class after its source file
// moves. Remember only source paths observed during this grant. Never run a
// cleanup task, remove class files or infer coverage from binary contents.
const jvmTestSource=name=>/\.(?:java|kts?|groovy|scala)$/i.test(name)&&(
  /(?:^|\/)(?:tests?|__tests__|testFixtures|specs?|(?:integration|unit|functional|acceptance)[_-]?tests?)\//i.test(name)||
  /(?:^|\/)(?:Test[A-Z][^/]*|[^/]+(?:Test|Tests|TestCase|IT|Spec))\.[^.]+$/.test(name))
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

// Only resolve the shape of an absolute JVM distribution path. The native
// preview below must still verify the tool, JDK and project before approval.
export function explicitJvmEntry(kind,location){
 if(!['maven','gradle'].includes(kind)||typeof location!=='string'||!location||
    location.length>2048||location!==location.trim()||!path.isAbsolute(location)||
    /[\x00-\x1f\x7f\p{Cf}\u2028\u2029]/u.test(location)||/^[\\/]{2}/.test(location)||
    location.split(/[\\/]/).includes('..')||location.includes(path.delimiter))changed()
 const tool=kind==='maven'?(windows?'mvn.cmd':'mvn'):(windows?'gradle.bat':'gradle')
 const file=path.normalize(location)
 return path.basename(file)===tool?file:path.join(file,'bin',tool)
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
    const main=maven?(await readdir(path.join(home,'boot')).catch(()=>[])).find(n=>/^plexus-classworlds(?:-[\dx.]+)?\.jar$/.test(n)):
      jars.find(n=>/^gradle-gradle-cli-main-[\d.]+\.jar$/.test(n))||jars.find(n=>/^gradle-launcher-[\d.]+\.jar$/.test(n))
    if(!main)continue
    const version=(maven?jars.find(n=>/^maven-core-[\d.]+\.jar$/.test(n)):main)?.match(/([\d.]+)\.jar$/)?.[1]
    const jar=path.join(home,maven?'boot':'lib',main)
    if(jar.includes(path.delimiter))changed()
    const deps=[jar,...(maven?[path.join(home,'bin','m2.conf')]:[])]
    const stamps=await Promise.all([identity(root,file,true),...deps.map(dep=>identity(root,dep))])
    return {file,jar,home,deps,stamps,label:(maven?'Maven':'Gradle')+(version?' '+version:'')}
  }
  unavailable(kind)
}

async function discover(project,kind,selected,storedJava) {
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
  // Restoring a grant must not probe a potentially changed program by running it.
  const java=storedJava??await runtimeFor(root,'Check.java')
  if(storedJava&&(java.kind!=='java'||!/^java(?:\.exe)?$/i.test(path.basename(java.file))||
    !path.isAbsolute(java.file)||inside(root,java.file)||!await runtimeUnchanged(java)))changed()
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
const pythonTest=name=>/(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/.test(name)
async function inspect(project,kind,guard,preferred) {
  const state=await scan(project,new Map(),null,guard,()=>{})
  const files=Object.keys(state.files).sort()
  const entry=entryNames[kind].find(name=>state.files[name])||
    (kind==='pytest'&&(preferred&&state.files[preferred]&&pythonTest(preferred)?preferred:files.find(pythonTest)))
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
async function mavenTarget(project,create) {
  const dir=path.join(project.root,'target')
  let s=await info(dir)
  if(!s&&create){
    if((await projectRoot(project.original)).worktree!==project.worktree)changed()
    await mkdir(dir,{mode:0o700})
    s=await lstat(dir)
  }
  if(s&&(!s.isDirectory()||s.dev!==project.stat.dev||await realpath(dir)!==dir||await info(path.join(dir,'.git'))))conflict()
}
async function publish(project,plan,prior,body,guard) {
  const data=body+marker(plan,body)
  if(Buffer.byteLength(data)>2*MiB)fail('汇总报告过大，请缩小测试范围。')
  const file=path.join(project.root,plan.reportPath)
  const temp=path.join(path.dirname(file),'.intent-'+randomUUID()+'.tmp')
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

export function prepareFramework(root,kind,options={}) {
  return prepare(root,kind,options)
}

// Called only on an integrity-checked native grant. Still apply the normal
// project, executable, distribution, report and configuration guards.
export async function reopenFramework(root,{kind,runtimePath,java,entry}) {
  if(!runtimePath||(kind!=='pytest'&&!java))changed()
  return prepare(root,kind,{executable:runtimePath},java&&Object.freeze({...java}),entry)
}

async function prepare(root,kind,options,storedJava,preferred) {
  try{
    if(!Object.hasOwn(configs,kind)||typeof kind!=='string'||typeof root!=='string'||!path.isAbsolute(root)||
      /^[/\\]{2}/.test(root)||!options||Object.keys(options).some(k=>k!=='executable'))changed()
    const project=await projectRoot(root)
    const {state,guarded,hidden,entry}=await inspect(project,kind,()=>{},preferred)
    if(!entry||!state.complete)fail('未找到可核对的构建文件或测试入口，请选择对应工程根目录。')
    const filename='验收助手-'+kind+'.xml'
    const reportPath=kind==='maven'?'target/'+filename:filename
    let warning=''
    if(kind==='maven'){
      await mavenTarget(project,false)
      // Root XML can fail project license checks (e.g. Apache RAT). Only
      // warn for our own old receipt. Never modify a file in the old location.
      const legacy=await previous(project,{worktree:project.worktree,kind,reportPath:filename},()=>{}).catch(()=>null)
      if(legacy)warning='检测到旧版助手在工程根目录留下的报告。若许可检查报错，请将其移出工程或归档。原文件会保留。'
    }
    await previous(project,{worktree:project.worktree,kind,reportPath},()=>{})
    const tool=await discover(project,kind,options.executable,storedJava)
    const plan=Object.freeze({root:project.root,worktree:project.worktree,kind,entry,hash:guarded[entry],warning,
      reportPath,runtimeLabel:tool.label,runtimePath:tool.file,guarded:Object.freeze(guarded)})
    const testSources=kind==='pytest'?null:new Set(Object.keys(state.files).filter(jvmTestSource))
    plans.set(plan,{project,tool,hidden,testSources,revoked:false})
    return plan
  }catch(err){
    if(err instanceof FrameworkError)throw err
    fail('无法核对本机工程或测试工具，请检查路径和读取权限。')
  }
}

// This directory belongs to a single grant, not to the installation, user or
// even the project. Create nothing during a native preview. Never adopt a
// pre-existing directory, and do not delete a replacement on revocation.
async function checkCache(cache) {
  const {dir,dev,ino,birthtimeMs}=cache
  const current=await lstat(dir)
  if(!current.isDirectory()||current.dev!==dev||current.ino!==ino||
    current.birthtimeMs!==birthtimeMs||await realpath(dir)!==dir)changed()
}
async function dependencies(context) {
  if(!context.cache){
    const dir=await realpath(await mkdtemp(path.join(tmpdir(),'intent-dependencies-')))
    const {dev,ino,birthtimeMs}=await lstat(dir)
    context.cache={dir,dev,ino,birthtimeMs}
  }
  await checkCache(context.cache)
  return context.cache.dir
}

// Transfer just Gradle's module cache. init.d, gradle.properties, daemon
// state, project caches and compiled build scripts die with each new home.
async function moveModules(context,home,save) {
  await checkCache(context.cache)
  const parent=path.join(home,'gradle','caches')
  if(!save)await mkdir(parent,{recursive:true,mode:0o700})
  const saved=path.join(context.cache.dir,'modules-2')
  const working=path.join(parent,'modules-2')
  const [from,to]=save?[working,saved]:[saved,working]
  const s=await info(from)
  if(!s)return
  if(!s.isDirectory()||await realpath(from)!==from||await info(to))changed()
  await rename(from,to)
}

export function revokeFramework(plan) {
  const context=plans.get(plan)
  if(!context)return Promise.resolve()
  if(!context.closing){
    context.revoked=true
    context.control?.abort()
    context.closing=(async()=>{
      // Wait for the process tree and the per-run home to finish first.
      await context.operation?.catch(()=>{})
      if(context.cache&&await info(context.cache.dir)){
        await checkCache(context.cache)
        await rm(context.cache.dir,{recursive:true,force:true,maxRetries:3})
      }
    })().finally(()=>plans.delete(plan))
  }
  return context.closing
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
  const repository=await dependencies(context)
  if(kind==='maven'){
    env.MAVEN_USER_HOME=path.join(home,'.m2')
    const settings=path.join(home,'settings.xml')
    await writeFile(settings,'<settings/>',{flag:'wx',mode:0o600})
    return {file:java,env,args:[...launch,'-Dmaven.home='+tool.home,'-Dclassworlds.conf='+path.join(tool.home,'bin','m2.conf'),
      '-Dmaven.multiModuleProjectDirectory='+root,'org.codehaus.plexus.classworlds.launcher.Launcher',
      '--batch-mode','--no-transfer-progress','--settings',settings,'--global-settings',settings,
      '-Dmaven.repo.local='+repository,'-Daether.connector.connectTimeout=10000','-Daether.connector.requestTimeout=25000',
      '-Daether.connector.basic.threads=12','-Daether.connector.http.maxConnectionsPerRoute=12',
      '-Daether.dependencyCollector.bf.threads=8','-Daether.connector.http.retryHandler.count=1',
      '--file',path.join(root,'pom.xml'),'test']}
  }
  await moveModules(context,home,false)
  env.GRADLE_USER_HOME=path.join(home,'gradle')
  return {file:java,env,args:[...launch,'-Dorg.gradle.appname=gradle','-Dorg.gradle.internal.instrumentation.agent=false',
    'org.gradle.launcher.GradleMain','--no-daemon','--console=plain','--no-build-cache','--no-watch-fs','--rerun-tasks',
    '--project-cache-dir',path.join(home,'cache'),'--project-dir',root,'--max-workers=2',
    '-Dorg.gradle.java.installations.auto-download=false','-Dorg.gradle.jvmargs=','test']}
}

function execute({file,env,args},cwd,signal) {
  signal.throwIfAborted()
  return new Promise((resolve,reject)=>{
    const child=spawn(file,args,{cwd,env,stdio:'ignore',shell:false,windowsHide:true,detached:!windows})
    const stop=treeCancellation(child)
    signal.addEventListener('abort',stop,{once:true})
    child.once('error',()=>{signal.removeEventListener('abort',stop);reject(new FrameworkError('本机测试环境启动失败。'))})
    child.once('close',code=>{signal.removeEventListener('abort',stop);resolve(code)})
  })
}

async function validate(plan,{project,tool,hidden,testSources},guard) {
  guard()
  const current=await projectRoot(project.original)
  if(current.worktree!==plan.worktree||tool.java&&!await runtimeUnchanged(tool.java))changed()
  const stamps=await Promise.all([identity(plan.root,tool.file,true),...tool.deps.map(dep=>identity(plan.root,dep))])
  if(!isDeepStrictEqual(tool.stamps,stamps))changed()
  const next=await inspect(project,plan.kind,guard,plan.entry)
  if(next.entry!==plan.entry||!isDeepStrictEqual(plan.guarded,next.guarded)||!isDeepStrictEqual(next.hidden,hidden))changed()
  if(testSources&&next.state.complete){
    for(const file of testSources){
      if(!Object.hasOwn(next.state.files,file)){
        fail('检测到测试源码被移除或改名，旧编译结果可能仍会运行。请检查工程并在开发工具中重新构建后再授权。')
      }
    }
    for(const file of Object.keys(next.state.files))if(jvmTestSource(file))testSources.add(file)
  }
  return next.state
}

// Trust is attached to the opaque, live native grant. Do not serialize process
// arguments, cache paths, source bytes or a runnable command.
export async function frameworkEvidence(plan) {
  const ctx=plans.get(plan)
  const guard=()=>{if(!ctx||ctx.revoked)changed()}
  guard()
  const state=await validate(plan,ctx,guard)
  guard()
  if(!state.complete)changed()
  const {tool,hidden}=ctx
  const files=Object.keys(state.files).sort()
  const config=files.filter(name=>configs[plan.kind].test(name)||
    /(?:^|\/)(?:setup\.py|requirements[^/]*\.txt|poetry\.lock|uv\.lock|Pipfile\.lock)$|\.(?:sh|zsh|bash|ps1)$/i.test(name))
  const test=plan.kind==='pytest'?pythonTest:jvmTestSource
  return {
    state,java:tool.java&&{kind:'java',file:tool.java.file,stamp:tool.java.stamp,label:tool.java.label},
    home:tool.home,tools:[tool.file,...tool.deps],
    signature:digest(JSON.stringify([state.worktree,plan.kind,plan.reportPath,tool.stamps,hidden,
      config.map(name=>[name,state.files[name]])])),
    tests:files.filter(test).map(name=>digest(name))
  }
}

export function attachTrust(plan,onStart) {
  const ctx=plans.get(plan)
  if(!ctx||ctx.revoked||typeof onStart!=='function')changed()
  ctx.onStart=onStart
}

// The runner alone attaches verified application frames to this in-memory
// result. Never recover this privilege from persisted or supplied JUnit XML.
const errorProofs=new WeakMap(),classpaths=new WeakMap()

// Only consider jars actually present on this invocation's classpath and
// inside its private grant cache. Neither a user-supplied report nor a
// previous run can select files from the host or the user's Maven repository.
export async function isolatedEnvironment(plan,receipt){
 const ctx=plans.get(plan)
 if(!mac||plan.kind!=='maven'||!ctx?.cache||!isLiveReceipt(plan,receipt)||!receipt.confirmedVersion)changed()
 const value=classpaths.get(receipt)
 if(typeof value!=='string'||!value||value.length>65536)changed()
 const proof=await frameworkEvidence(plan)
 if(proof.state.snapshot!==receipt.snapshot||!proof.java?.file)changed()
 await checkCache(ctx.cache)
 const dependencies=[]
 for(const item of value.split(path.delimiter)){
  if(!item)continue
  if([path.join(plan.root,'target','classes'),path.join(plan.root,'target','test-classes')].includes(item))continue
  if(!item.endsWith('.jar')||!path.isAbsolute(item)||path.normalize(item)!==item||
     !inside(ctx.cache.dir,item)||await realpath(item)!==item||dependencies.length>=80)changed()
  const s=await lstat(item)
  if(!s.isFile()||s.nlink!==1)changed()
  if(!dependencies.includes(item))dependencies.push(item)
 }
 await checkCache(ctx.cache)
 if(!isLiveReceipt(plan,receipt))changed()
 return {project:ctx.project,java:proof.java.file,state:proof.state,dependencies}
}
export function verifiedExceptions(receipt){
 const item=errorProofs.get(receipt)
 if(!item||!isLiveReceipt(item.plan,receipt)||item.xml!==receipt.report?.xml)return new Set()
 return new Set(item.ids)
}

const receiptProof=r=>digest(JSON.stringify([r.ok,r.exitCode,r.worktree,r.complete,r.confirmedVersion,
  r.snapshot,r.startedAt,r.at,r.report?.path,r.report?.hash,r.report?.mtimeMs]))
export function isLiveReceipt(plan,receipt) {
  const ctx=plans.get(plan)
  return !!ctx&&!ctx.revoked&&!!receipt&&ctx.latest?.get(receipt)===receiptProof(receipt)
}

export async function runFramework(plan,{signal,timeoutMs=120000}={}) {
  const context=plans.get(plan)
  if(!context||context.revoked)changed()
  if(active.has(plan.worktree))fail('该项目已有测试正在运行。')
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>600000)fail('测试超时时间无效。')
  active.add(plan.worktree)
  try{
    context.latest=null
    context.operation=runOnce(plan,context,signal,timeoutMs)
    const receipt=await context.operation
    context.latest=new WeakMap([[receipt,receiptProof(receipt)]])
    return receipt
  }catch(err){
    await revokeFramework(plan)
    throw err
  }finally{
    active.delete(plan.worktree)
    context.operation=null
  }
}

async function runOnce(plan,context,signal,timeoutMs) {
  const {root,kind,worktree}=plan
  const {project}=context
  const control=new AbortController()
  context.control=control
  const abort=()=>control.abort()
  const guard=()=>{
    if(signal?.aborted||context.revoked)fail('已取消本次测试。')
    if(control.signal.aborted)fail('测试超时，已停止本次运行。')
  }
  const reportPath=kind==='pytest'?'验收助手-临时-'+randomUUID()+'.xml':undefined
  const options={reportPath,signal:control.signal}
  let home,raw
  const timer=setTimeout(abort,timeoutMs)
  signal?.addEventListener('abort',abort,{once:true})
  try{
    guard()
    const first=await validate(plan,context,guard)
    if(!first.complete)fail('运行前无法完整核对受测版本。')
    if(context.onStart)await context.onStart()
    guard()
    if(kind==='maven')await mavenTarget(project,true)
    const prior=await previous(project,plan,guard)
    guard()
    home=await realpath(await mkdtemp(path.join(tmpdir(),'intent-framework-')))
    const launch=await command(plan,context,home,reportPath)
    const before=await snapshotReports(root,kind,options)
    guard()
    if(reportPath)raw=path.join(root,reportPath)
    const started=Date.now()
    const exitCode=await execute(launch,root,control.signal)
    const endedAtMs=Date.now()
    guard()
    if(kind==='gradle')await moveModules(context,home,true)
    if(context.cache)await checkCache(context.cache)
    let classpath
    const onClasspath=value=>{
     if(classpath===undefined)classpath=value
     else if(value!==classpath)classpath=null
    }
    const collected=await collectReports(root,kind,started,{...options,before,exitCode,endedAtMs,sourceFiles:first.files,onClasspath})
    const after=await validate(plan,context,guard)
    guard()
    const report=collected?await publish(project,plan,prior,collected.xml,guard):null
    guard()
    const confirmedVersion=!!report&&after.complete&&after.snapshot===first.snapshot
    const error=!report?'未取得本次可核对的用例，请检查测试环境、依赖和报告。':
      !confirmedVersion?'测试期间工程有变化或读取不完整，请重新运行。':
      exitCode!==0?'测试未通过，请核对失败用例。':''
    const receipt={ok:!error,error,exitCode,report,worktree,confirmedVersion,complete:confirmedVersion,
      snapshot:first.snapshot,files:first.files,startedAt:new Date(started).toISOString(),at:new Date(endedAtMs).toISOString()}
    if(kind==='maven'&&confirmedVersion&&classpath)classpaths.set(receipt,classpath)
    if(confirmedVersion&&exitCode===1){
     const ids=verifiedErrors(collected)
     if(ids.size)errorProofs.set(receipt,{plan,ids,xml:report.xml})
    }
    return receipt
  }catch(err){
    guard()
    if(err instanceof FrameworkError)throw err
    fail('无法安全核对工程或本次测试报告，请检查文件和权限后重新授权。')
  }finally{
    clearTimeout(timer)
    signal?.removeEventListener('abort',abort)
    try{
      if(raw&&(await projectRoot(project.original)).worktree===worktree)await rm(raw,{force:true})
    }finally{
      context.control=null
      if(home)await rm(home,{recursive:true,force:true,maxRetries:3})
    }
  }
}
