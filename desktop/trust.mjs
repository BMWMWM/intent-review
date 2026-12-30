// Only the native approval flow may create a grant. The record is a signed
// description of that grant, never a shell command or an executable plan.
import fs from 'node:fs'
import {lstat,readdir,realpath,stat,open} from 'node:fs/promises'
import {createHash,createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto'
import path from 'node:path'
import {digest,MiB,projectRoot,reportFile} from '../tracker/project.mjs'
import {suiteOf} from './collaboration.mjs'
import {attachTrust,frameworkEvidence,isLiveReceipt,reopenFramework,revokeFramework} from './framework.mjs'

const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
const flags=fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK
const invalid=()=>{throw new Error('本机项目授权无法核对，请清除旧记录后重新授权。')}
const changed=()=>{throw new Error('项目身份、接入配置、构建文件或运行环境已变化，请重新授权。')}
const limited=(file,max)=>file.size>=0&&file.size<=max
const stamp=s=>[s.dev,s.ino,s.size,s.ctimeMs,s.mtimeMs,s.mode,s.nlink].join(':')
const info=file=>fs.lstatSync(file,{throwIfNoEntry:false})
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():
  a===b||process.platform==='darwin'&&/^\/(?:tmp|var)(?:\/|$)/.test(b)&&a==='/private'+b

function privatePath(s,folder,mask=0o077) {
  if(!s||(folder?!s.isDirectory():!s.isFile()||s.nlink!==1))invalid()
  if(process.getuid&&(s.uid!==process.getuid()||(s.mode&mask)))invalid()
}

function readFile(file,max) {
  const before=info(file)
  privatePath(before,false)
  if(!limited(before,max))invalid()
  const fd=fs.openSync(file,flags)
  try{
    const original=stamp(before)
    if(stamp(fs.fstatSync(fd))!==original)invalid()
    const data=Buffer.alloc(before.size)
    for(let pos=0;pos<data.length;){
      const n=fs.readSync(fd,data,pos,data.length-pos,pos)
      if(!n)invalid()
      pos+=n
    }
    if(stamp(fs.fstatSync(fd))!==original||stamp(info(file))!==original)invalid()
    return data
  }finally{fs.closeSync(fd)}
}

function storage(userData) {
  if(typeof userData!=='string'||!path.isAbsolute(userData))invalid()
  const base=path.resolve(userData)
  const dir=path.join(base,'framework-trust')
  const keyFile=path.join(dir,'local.key')
  function directory(create) {
    if(!info(base)){
      if(!create)return false
      const parent=path.dirname(base)
      if(!samePath(fs.realpathSync(parent),parent))invalid()
      fs.mkdirSync(base,{mode:0o700})
    }
    privatePath(info(base),true,0o022)
    if(!samePath(fs.realpathSync(base),base))invalid()
    if(!info(dir)){
      if(!create)return false
      fs.mkdirSync(dir,{mode:0o700})
    }
    privatePath(info(dir),true)
    if(!samePath(fs.realpathSync(dir),dir))invalid()
    return true
  }
  function target(tree){
    if(!hex(tree))invalid()
    return path.join(dir,tree+'.json')
  }
  function sign(data,create=false) {
    if(create&&!info(keyFile))fs.writeFileSync(keyFile,randomBytes(32),{flag:'wx',mode:0o600})
    const key=readFile(keyFile,32)
    if(key.length!==32)invalid()
    const identity=info(dir)
    return createHmac('sha256',key).update(JSON.stringify([dir,identity.dev,identity.ino,data])).digest('hex')
  }
  function get(tree) {
    const file=target(tree)
    if(!directory(false)||!info(file))return null
    const raw=readFile(file,2*MiB).toString('utf8')
    const {data,mac}=JSON.parse(raw)
    if(!hex(mac)||raw!==JSON.stringify({data,mac})||
      !timingSafeEqual(Buffer.from(mac,'hex'),Buffer.from(sign(data),'hex')))invalid()
    if(data.schema!==1||data.worktree!==tree||!hex(data.binding)||!hex(data.signature)||
      !['codex','claude'].includes(data.source)||typeof data.allowRepair!=='boolean'||
      !['pytest','gradle','maven'].includes(data.kind)||!Array.isArray(data.tests)||!data.tests.every(hex)||
      !Number.isSafeInteger(data.saved)||data.saved<=0||data.saved>Date.now())invalid()
    return data
  }
  function put(data){
    const file=target(data.worktree)
    directory(true)
    if(info(file))privatePath(info(file),false)
    const raw=JSON.stringify({data,mac:sign(data,true)})
    if(Buffer.byteLength(raw)>2*MiB)invalid()
    const tmp=path.join(dir,randomUUID()+'.tmp')
    fs.writeFileSync(tmp,raw,{flag:'wx',mode:0o600})
    try{
      directory(false)
      if(info(file))privatePath(info(file),false)
      fs.renameSync(tmp,file)
    }finally{if(info(tmp))fs.unlinkSync(tmp)}
  }
  function clear(tree) {
    const file=target(tree)
    if(directory(false)&&info(file)){
      privatePath(info(file),false,0)
      fs.unlinkSync(file)
    }
  }
  // File errors contain private paths. Only return a stable, local message.
  const safe=fn=>(...args)=>{try{return fn(...args)}catch{invalid()}}
  return {get:safe(get),put:safe(put),clear:safe(clear)}
}

async function maybe(file) {
  try{return await lstat(file)}catch(e){if(e.code!=='ENOENT')throw e}
}

// Bind actual executable bytes and resolved paths. Also include metadata for
// SDK libraries and installed test runners, without importing project code.
async function fingerprint(plan,proof) {
  const hash=createHash('sha256')
  const add=data=>hash.update(JSON.stringify(data)+'\n')
  add([proof.signature,plan.runtimePath,proof.java])
  let remaining=8192
  async function record(file,contents=false,binary=false){
    if(--remaining<0)invalid()
    const actual=await realpath(file)
    const s=await stat(actual)
    if(!s.isFile())invalid()
    add([file,actual,stamp(s)])
    if(!contents)return
    if(!limited(s,256*MiB))invalid()
    const handle=await open(actual,flags)
    try{
      if(stamp(await handle.stat())!==stamp(s))invalid()
      const bytes=Buffer.alloc(65536)
      if(binary){
        // A shell shim named "python3" must never become a durable grant.
        const {bytesRead}=await handle.read(bytes,0,4,0)
        const magic=bytes.subarray(0,4).toString('hex')
        if(bytesRead!==4||!/^(?:4d5a|7f454c46|cafebabe|cafebabf|cffaedfe|cefaedfe|feedfacf|feedface)/.test(magic))invalid()
      }
      for(let offset=0;offset<s.size;){
        const {bytesRead}=await handle.read(bytes,0,Math.min(bytes.length,s.size-offset),offset)
        if(!bytesRead)invalid()
        hash.update(bytes.subarray(0,bytesRead))
        offset+=bytesRead
      }
      if(stamp(await handle.stat())!==stamp(s)||await realpath(file)!==actual)invalid()
    }finally{await handle.close()}
  }
  async function folder(dir,pattern,depth=0){
    if(!await maybe(dir))return
    if(depth>12)invalid()
    const entries=await readdir(dir,{withFileTypes:true})
    entries.sort((a,b)=>a.name.localeCompare(b.name))
    for(const item of entries) {
      if(item.name==='__pycache__')continue
      const file=path.join(dir,item.name)
      if(item.isDirectory())await folder(file,pattern,depth+1)
      else if(pattern.test(item.name))await record(file)
    }
  }
  for(const file of proof.tools)await record(file,true,plan.kind==='pytest')
  if(proof.java){
    await record(proof.java.file,true,true)
    const bin=path.dirname(proof.java.file)
    await record(path.join(bin,process.platform==='win32'?'javac.exe':'javac'),true)
    for(const rel of ['release','lib/modules']){
      const file=path.resolve(bin,'..',rel)
      if(await maybe(file))await record(file)
    }
    await folder(path.join(proof.home,'lib'),/\.jar$/i)
    if(plan.kind==='gradle')await folder(path.join(proof.home,'init.d'),/\.gradle(?:\.kts)?$/i)
    for(const shell of plan.kind==='maven'?['mvnw','mvnw.cmd']:['gradlew','gradlew.bat']){
      const file=path.join(plan.root,shell),s=await maybe(file)
      if(s){
        if(!s.isFile()||s.nlink!==1)invalid()
        await record(file,true)
      }
    }
  }else if(/^(?:bin|Scripts)$/i.test(path.basename(path.dirname(plan.runtimePath)))){
    // Keep the selected venv path distinct from its interpreter symlink.
    const prefix=path.dirname(path.dirname(plan.runtimePath))
    const cfg=path.join(prefix,'pyvenv.cfg')
    if(await maybe(cfg))await record(cfg,true)
    const lib=path.join(prefix,process.platform==='win32'?'Lib':'lib')
    if(await maybe(lib)){
      const dirs=process.platform==='win32'?['']:(await readdir(lib)).filter(n=>/^python3\.\d+$/.test(n)).sort()
      for(const name of dirs){
        for(const sub of ['site-packages','dist-packages']){
          const site=path.join(lib,name,sub)
          if(!await maybe(site))continue
          for(const entry of (await readdir(site)).sort()){
            const file=path.join(site,entry)
            if(/^(?:pytest|_pytest|pluggy)$/.test(entry))await folder(file,/\.(?:py|pyd|so)$/i)
            else if(/\.pth$|^(?:sitecustomize|usercustomize|pytest|pluggy)\.py$/.test(entry))await record(file,true)
          }
        }
      }
    }
  }
  return hash.digest('hex')
}

function binding({source,revision,command}={}) {
  if(!['codex','claude'].includes(source)||typeof revision!=='string'||!revision.trim()||
     revision.length>512||typeof command!=='string'||!command.trim()||command.length>16384)changed()
  return digest(JSON.stringify([source,revision,command]))
}
function metadata({worktree,kind,source,allowRepair,entry,reportPath,runtimeLabel,saved}) {
  return {worktree,kind,source,allowRepair,entry,reportPath,runtimeLabel,saved}
}
async function inspect(plan,record) {
  try{
    const proof=await frameworkEvidence(plan)
    const signature=await fingerprint(plan,proof)
    if(record){
      if(signature!==record.signature||plan.worktree!==record.worktree||
         plan.entry!==record.entry||plan.reportPath!==record.reportPath)changed()
      const current=new Set(proof.tests)
      if(record.tests.some(test=>!current.has(test)))throw new Error('测试源码已移除或改名，请检查工程并重新构建后再授权。')
    }
    return {...proof,signature}
  }catch(err){
    if(err.message?.includes('测试源码'))throw err
    changed()
  }
}
function passing(result) {
  if(result?.ok!==true||result.exitCode!==0||result.complete!==true||result.confirmedVersion!==true)return false
  const {counts}=suiteOf(result)
  return !counts.failed&&!counts.errors&&counts.total>counts.skipped
}

export function trustStore(userData) {
  const disk=storage(userData)
  const live=new WeakMap()
  const versions=new Map()
  function current(plan,id=live.get(plan)){
    const record=disk.get(plan.worktree)
    if(!id||!record||record.id!==id)changed()
    return record
  }
  function attach(plan,record) {
    live.set(plan,record.id)
    attachTrust(plan,async()=>{
      // A new attempt supersedes any saved baseline, even if it subsequently
      // fails without producing a new report. Remember observed source paths.
      const before=current(plan)
      const {tests}=await inspect(plan,before)
      const latest=current(plan,before.id)
      if(latest.baseline||tests.length!==latest.tests.length)disk.put({...latest,tests,baseline:null})
    })
  }
  async function lookup(tree) {
    const record=disk.get(tree)
    return record?metadata(record):null
  }
  async function save(checked,options) {
    const key=binding(options),{source,allowRepair=false}=options
    if(typeof allowRepair!=='boolean')changed()
    const tree=checked?.worktree
    const version=versions.get(tree)
    const {signature,tests,java}=await inspect(checked)
    if(versions.get(tree)!==version)changed()
    const {worktree,kind,entry,reportPath,runtimePath,runtimeLabel}=checked
    const record={schema:1,id:randomUUID(),worktree,kind,entry,reportPath,runtimePath,runtimeLabel,java,
      source,allowRepair,binding:key,signature,tests,saved:Date.now(),baseline:null}
    disk.put(record)
    versions.set(tree,record.id)
    attach(checked,record)
    return metadata(record)
  }
  async function restore(root,tree,options) {
    const record=disk.get(tree)
    if(!record)return null
    if(record.binding!==binding(options))changed()
    let checked
    try{
      if((await projectRoot(root)).worktree!==tree)changed()
      checked=await reopenFramework(root,record)
      const {tests}=await inspect(checked,record)
      const latest=current(checked,record.id)
      if(tests.length!==latest.tests.length)disk.put({...latest,tests})
      attach(checked,record)
      return {...metadata(record),checked}
    }catch(err){
      if(checked)await revokeFramework(checked)
      if(err.message?.includes('测试源码'))throw err
      changed()
    }
  }
  async function remember(checked,receipt) {
    try{
      if(!isLiveReceipt(checked,receipt)||!passing(receipt))return false
      const record=current(checked)
      const {state,tests}=await inspect(checked,record)
      if(state.snapshot!==receipt.snapshot||receipt.worktree!==record.worktree)return false
      const report=await reportFile(await projectRoot(checked.root),record.reportPath)
      if(receipt.report.path!==report.path||receipt.report.hash!==report.hash||
          receipt.report.mtimeMs!==report.mtimeMs||receipt.report.xml!==report.xml||
          !isLiveReceipt(checked,receipt))return false
      const {snapshot,startedAt,at}=receipt
      const baseline={snapshot,startedAt,at,hash:report.hash,mtimeMs:report.mtimeMs}
      disk.put({...current(checked,record.id),tests,baseline})
      return true
    }catch{return false}
  }
  async function baseline(checked,state) {
    try{
      const record=current(checked)
      const saved=record.baseline
      if(!saved||state?.complete!==true||state.worktree!==record.worktree||state.snapshot!==saved.snapshot)return null
      const tracked=state.reports?.find(r=>r.path===record.reportPath)
      if(!tracked||tracked.hash!==saved.hash||tracked.mtimeMs!==saved.mtimeMs)return null
      const {state:fresh}=await inspect(checked,record)
      if(fresh.snapshot!==saved.snapshot||!state.files||
        Object.keys(fresh.files).length!==Object.keys(state.files).length||
        Object.entries(fresh.files).some(([file,hash])=>state.files[file]!==hash))return null
      const report=await reportFile(await projectRoot(checked.root),record.reportPath)
      if(report.hash!==saved.hash||report.mtimeMs!==saved.mtimeMs||
         tracked.xml!==undefined&&tracked.xml!==report.xml)return null
      const latest=current(checked,record.id)
      if(JSON.stringify(latest.baseline)!==JSON.stringify(saved))return null
      const result={worktree:record.worktree,snapshot:fresh.snapshot,files:fresh.files,report,
        ok:true,complete:true,confirmedVersion:true,exitCode:0,error:'',cached:true,startedAt:saved.startedAt,at:saved.at}
      return passing(result)?result:null
    }catch{return null}
  }
  async function clear(tree) {
    disk.clear(tree)
    versions.set(tree,randomUUID())
  }
  return {save,restore,lookup,clear,remember,baseline}
}
