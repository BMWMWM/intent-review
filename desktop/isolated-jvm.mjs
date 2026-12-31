// Main process only. The caller checks the isolated-test grant and supplies
// the JDK and ordered dependency paths from this project's Maven execution.
// Never execute the Maven project or its test classes in this second runner.
import {spawn} from 'node:child_process'
import {constants} from 'node:fs'
import {lstat,mkdir,mkdtemp,open,realpath,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {digest,MiB,projectRoot,scan,trackedBytes} from '../tracker/project.mjs'
import {mutationFor,coverageSite,recordCoverage} from './mutation.mjs'
import {coverageRequest} from './java-coverage.mjs'
import {treeCancellation} from './process-tree.mjs'

const sandbox='/usr/bin/sandbox-exec'
const outputLimit=16*1024
const bad=()=>{throw Error('独立运行环境无法核对。')}
const stamp=s=>[s.dev,s.ino,s.ctimeMs,s.mtimeMs,s.size,s.nlink,s.mode].join(':')
const identity=s=>[s.dev,s.ino,s.birthtimeMs].join(':')
const within=(base,file)=>file===base||file.startsWith(base+path.sep)
const validPath=file=>typeof file==='string'&&path.isAbsolute(file)&&!/[\x00-\x1f\x7f:]/.test(file)
const create={flag:'wx',mode:0o600}
async function plainFile(file){
 if(!validPath(file)||await realpath(file)!==file)bad()
 const s=await lstat(file)
 if(!s.isFile()||s.nlink!==1||s.mode&0o002)bad()
 return s
}
// Read back the private staged source and its actual compiler output.
// Treat missing, linked, changed or uncompiled variants as unavailable.
async function observed(file,limit){
 const shape=await plainFile(file)
 if(shape.size<1||shape.size>limit)bad()
 const f=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{
  if(stamp(await f.stat())!==stamp(shape))bad()
  const bytes=Buffer.alloc(shape.size)
  if((await f.read(bytes,0,bytes.length,0)).bytesRead!==bytes.length||
    stamp(await f.stat())!==stamp(shape)||stamp(await plainFile(file))!==stamp(shape))bad()
  return digest(bytes)
 }finally{await f.close()}
}
async function copyDependency(file,output,remaining){
 if(typeof file!=='string'||!file.endsWith('.jar'))bad()
 const before=await plainFile(file)
 if(before.size<4||before.size>remaining)bad()
 const f=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
 try{
  const unchanged=async()=>{
   if(stamp(await f.stat())!==stamp(before)||stamp(await plainFile(file))!==stamp(before))bad()
  }
  await unchanged()
  const bytes=Buffer.alloc(before.size)
  if((await f.read(bytes,0,bytes.length,0)).bytesRead!==bytes.length||
    bytes.readUInt32BE(0)!==0x504b0304)bad()
  await unchanged()
  await writeFile(output,bytes,create)
  return {size:bytes.length,hash:digest(bytes)}
 }finally{await f.close()}
}

// The profile is fixed code. Paths are sandbox parameters, not interpolated
// into the policy. Java resolves its installation and class path one ancestor
// at a time. Only those ancestors need metadata access, not arbitrary files.
function policy(java,jdk,stage,root,compile){
 const params={JAVA:java,JDK:jdk,STAGE:stage,PROJECT:root,OUTPUT:path.join(stage,'classes')}
 const parents=new Set()
 for(const file of [stage,jdk]){
  for(let p=path.dirname(file);p!=='/';p=path.dirname(p))parents.add(p)
 }
 const literals=[]
 for(const p of parents){
  const key='ANCESTOR'+literals.length
  params[key]=p
  literals.push('(literal (param "'+key+'"))')
 }
 const body=[
  '(version 1)',
  '(deny default)',
  '(allow process-exec (literal (param "JAVA")))',
  '(allow sysctl-read)',
  '(allow file-read-metadata '+literals.join(' ')+')',
  '(allow file-read* (literal "/") (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share")',
  ' (subpath "/private/var/db/timezone") (literal "/private/etc/localtime")',
  ' (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom")',
  ' (subpath (param "JDK")) (subpath (param "STAGE")))',
  '(allow file-write* (literal "/dev/null"))',
  compile?'(allow file-write* (subpath (param "OUTPUT")))':'',
  '(deny file-read* file-write* (subpath (param "PROJECT")))',
 ].join('\n')
 return [...Object.entries(params).flatMap(([key,value])=>['-D',key+'='+value]),'-p',body,java]
}

async function launch({java,jdk,stage,root,signal},args,compile){
 if(signal.aborted)bad()
 const params=policy(java,jdk,stage,root,compile)
 const options=['-Xmx256m','-Xss512k','-XX:MaxMetaspaceSize=128m','-XX:MaxDirectMemorySize=32m',
  '-XX:+UseSerialGC','-XX:ActiveProcessorCount=2','-XX:-UsePerfData','-XX:+DisableAttachMechanism',
  '-XX:ErrorFile=/dev/null','-Djava.awt.headless=true','-Dfile.encoding=UTF-8',
  '-Duser.timezone=UTC','-Duser.home='+stage,'-Djava.io.tmpdir='+stage]
 return new Promise((resolve,reject)=>{
  const child=spawn(sandbox,[...params,...options,...args],{shell:false,cwd:stage,detached:true,
   env:{HOME:stage,TMPDIR:stage,LANG:'en_US.UTF-8'},stdio:['ignore','pipe','pipe']})
  const stop=treeCancellation(child)
  let size=0,errors=0,overflow=false,failed=false
  const chunks=[]
  child.stdout.on('data',part=>{
   size+=part.length
   if(size>outputLimit){overflow=true;stop()}
   else if(!compile)chunks.push(part)
  })
  child.stderr.on('data',part=>{
   errors+=part.length
   if(errors>64*1024){overflow=true;stop()}
  })
  const streamFailed=()=>{failed=true;stop()}
  child.stdout.once('error',streamFailed)
  child.stderr.once('error',streamFailed)
  child.once('error',()=>{failed=true})
  child.once('close',code=>{
   signal.removeEventListener('abort',stop)
   if(failed||signal.aborted)return reject(Error())
   resolve(!overflow&&code===0?Buffer.concat(chunks):null)
  })
  signal.addEventListener('abort',stop,{once:true})
  if(signal.aborted)stop()
 })
}

async function execute({root,worktree,state,java,jdk,dependencies,source,className,mutationId,coverage,signal,stage,id},guard){
 const change=mutationId===undefined?null:mutationFor(mutationId,state)
 const capture=coverage&&coverageRequest({...coverage,source,className,
  sites:coverage.ids.map(id=>coverageSite(id,state,source))})
 let staged,outputClass,mutationHash,mutationClassHash
 const files={...state.files}
 const project=await projectRoot(root)
 if(project.worktree!==worktree||!files['pom.xml']||
  Object.keys(files).some(f=>f.endsWith('/pom.xml')))bad()
 const javaStamp=stamp(await plainFile(java))
 const sandboxStamp=stamp(await plainFile(sandbox))
 const verify=async()=>{
  guard()
  change?.guard()
  capture?.guard()
  if(identity(await lstat(stage))!==id||await realpath(stage)!==stage)bad()
  const now=await scan(project,new Map(),null,guard,()=>{})
  if(!now.complete||now.snapshot!==state.snapshot||Object.keys(now.files).length!==Object.keys(files).length||
   Object.keys(files).some(f=>files[f]!==now.files[f])||stamp(await plainFile(java))!==javaStamp||
   stamp(await plainFile(sandbox))!==sandboxStamp)bad()
 }
 await verify()
 const classes=path.join(stage,'classes'),inputs=path.join(stage,'input'),resources=path.join(stage,'resources')
 for(const d of [classes,inputs,resources])await mkdir(d,{mode:0o700})
 const cp=[classes,resources],deps=[]
 let remaining=96*MiB
 for(const file of dependencies){
  guard()
  if(typeof file!=='string'||within(root,file))bad()
  const dest=path.join(stage,'lib'+deps.length+'.jar')
  const jar=await copyDependency(file,dest,remaining)
  remaining-=jar.size;deps.push(jar.hash);cp.push(dest)
 }
 const dependenciesHash=digest(JSON.stringify(deps))
 change?.bind(dependenciesHash,java,javaStamp)
 capture?.bind(dependenciesHash,java,javaStamp)
 const sources=[]
 for(const name of Object.keys(files).sort()){
  const prod=name.startsWith('src/main/java/')&&name.endsWith('.java')
  const resource=name.startsWith('src/main/resources/')&&/\.(properties|txt|json|xml)$/.test(name)
  if(!prod&&!resource||name==='src/main/java/module-info.java')continue
  if(prod&&(!/^src\/main\/java\/(?:[\w$]+\/)*(?:[\w$]+|package-info)\.java$/.test(name)||
    name==='src/main/java/'+className+'.java'))bad()
  guard()
  const bytes=await trackedBytes(project,name,files[name])
  const dest=prod?path.join(inputs,name):path.join(resources,name.slice('src/main/resources/'.length))
  if(!within(prod?inputs:resources,dest))bad()
  await mkdir(path.dirname(dest),{mode:0o700,recursive:true})
  if(change&&change.file===name){
   if(staged||!prod)bad()
   const variant=change.apply(bytes)
   mutationHash=digest(variant)
   staged=dest
   outputClass=path.join(classes,name.slice('src/main/java/'.length,-5)+'.class')
   if(!within(classes,outputClass))bad()
   await writeFile(dest,variant,create)
  }else if(!capture||!await capture.collect(name,bytes,dest,stage))await writeFile(dest,bytes,create)
  if(prod)sources.push(dest)
 }
 if(!sources.length||sources.length>1500||sources.join(' ').length>160*1024)bad()
 const driver=path.join(stage,className+'.java')
 await writeFile(driver,capture?.driverSource||source,create)
 const tools={java,jdk,stage,root,signal}
 let stamps=[]
 if(capture){
  await verify()
  const mapping=await capture.build(stage,args=>launch(tools,args,false))
  stamps=mapping.stamped
  sources.push(mapping.support)
 }
 const verifySources=async()=>{
  for(const entry of stamps)if(await observed(entry.file,2*MiB)!==entry.hash)bad()
 }
 await verifySources()
 const classPath=cp.join(path.delimiter)
 await verify()
 if(change&&(!staged||await observed(staged,MiB)!==mutationHash))bad()
 // Invoke the compiler in the verified JVM, not an executable found on PATH.
 const built=await launch(tools,['-m','jdk.compiler/com.sun.tools.javac.Main','-proc:none','-implicit:none',
  '-encoding','UTF-8','-d',classes,'-classpath',classPath,...sources,driver],true)
 if(!built)return {status:'compile'}
 await plainFile(path.join(classes,className+'.class'))
 await verifySources()
 await verify()
 if(change){
  if(await observed(staged,MiB)!==mutationHash)bad()
  mutationClassHash=await observed(outputClass,4*MiB)
 }
 const output=await launch(tools,['-classpath',classPath,className],false)
 if(!output)return {status:'runtime'}
 await verifySources()
 await verify()
 if(change){
  if(await observed(staged,MiB)!==mutationHash||await observed(outputClass,4*MiB)!==mutationClassHash)bad()
  change.guard()
 }
 const stdout=new TextDecoder('utf-8',{fatal:true}).decode(output)
 return {status:'ok',...(capture?capture.read(stdout):{stdout}),dependenciesHash,
  ...(change?{mutationId,mutationApplied:true,mutationHash,mutationClassHash}:{})}
}

export async function runIsolatedJvm({project,state,java,dependencies=[],source,className,mutationId,coverageIds,baselineStdout,caseCount,signal,timeoutMs=45000}){
 const start=performance.now(),controller=new AbortController()
 const finish=(status,extra={})=>({status,stdout:'',...extra,seconds:Math.ceil((performance.now()-start)/1000)})
 if(process.platform!=='darwin'||!validPath(project?.root)||!project.worktree||!state?.complete||
  state.worktree!==project.worktree||typeof state.snapshot!=='string'||!state.files||
  !validPath(java)||!/^(?:\/opt\/homebrew|\/usr\/local|\/Library\/Java\/JavaVirtualMachines)\/.+\/Contents\/Home\/bin\/java$/.test(java)||
  !Array.isArray(dependencies)||dependencies.length>80||typeof source!=='string'||!source.trim()||
  Buffer.byteLength(source)>64*1024||typeof className!=='string'||!/^[A-Za-z_][A-Za-z0-9_]{0,95}$/.test(className)||
  mutationId!==undefined&&(typeof mutationId!=='string'||!/^[a-f0-9-]{36}$/.test(mutationId))||
  !Number.isFinite(timeoutMs)||timeoutMs<=0||signal?.aborted)return finish('unavailable')
 let coverage
 if(coverageIds!==undefined){
  if(mutationId!==undefined||!Array.isArray(coverageIds)||!coverageIds.length||coverageIds.length>24||
     coverageIds.some(id=>typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))||
     new Set(coverageIds).size!==coverageIds.length)return finish('unavailable')
  coverage={ids:[...coverageIds],caseCount,baselineStdout}
 }else if(caseCount!==undefined||baselineStdout!==undefined)return finish('unavailable')
 const root=project.root,jdk=path.dirname(path.dirname(java))
 if(within(root,jdk)||within(jdk,root))return finish('unavailable')
 let stage,id,expired=false,result,input
 const cancel=()=>controller.abort()
 const guard=()=>{if(controller.signal.aborted)bad()}
 signal?.addEventListener('abort',cancel,{once:true})
 const timer=setTimeout(()=>{expired=true;cancel()},Math.min(45000,timeoutMs))
 try{
  input={root,worktree:project.worktree,state:{...state,files:{...state.files}},java,jdk,coverage,
    dependencies:[...dependencies],source,className,mutationId,signal:controller.signal}
  const base=await realpath(tmpdir())
  if(!validPath(base)||within(root,base))bad()
  stage=await mkdtemp(path.join(base,'intent-isolated-'))
  const s=await lstat(stage)
  if(!s.isDirectory()||s.mode&0o077||s.uid!==process.getuid()||await realpath(stage)!==stage)bad()
  id=identity(s)
  result=await execute({...input,stage,id},guard)
 }catch{result={status:'unavailable'}}
 finally{
  clearTimeout(timer)
  signal?.removeEventListener('abort',cancel)
  if(id){
   try{
    const s=await lstat(stage)
    if(!s.isDirectory()||identity(s)!==id||await realpath(stage)!==stage)bad()
    await rm(stage,{recursive:true,force:true,maxRetries:2})
   }catch{result={status:'unavailable'}}
  }
 }
 if(expired)return finish('timeout')
 if(signal?.aborted||!result)return finish('unavailable')
 if(coverage&&result.status==='ok'){
  try{result.coverage=recordCoverage(coverage.ids,input.state,source,result.coverage)}
  catch{return finish('unavailable')}
 }
 return finish(result.status,result)
}
