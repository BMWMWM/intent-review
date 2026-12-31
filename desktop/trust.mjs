// Only the native approval flow may create a grant. The record is a signed
// description of that grant, never a shell command or an executable plan.
import fs from 'node:fs'
import {lstat,readdir,realpath,stat,open} from 'node:fs/promises'
import {createHash,createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto'
import path from 'node:path'
import {digest,MiB,projectRoot,reportFile} from '../tracker/project.mjs'
import {suiteOf} from './collaboration.mjs'
import {validOrigin} from '../tracker/bridge.mjs'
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
    validateFeatures(data)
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

async function fileEvidence(hash,file,contents,binary,reviewer=false){
  const actual=await realpath(file)
  const s=await stat(actual)
  if(!s.isFile())invalid()
  if(reviewer){
    if(actual!==file||s.nlink!==1||!(s.mode&0o111)||(s.mode&0o022)||
       process.getuid&&s.uid!==0&&s.uid!==process.getuid())invalid()
  }
  hash.update(JSON.stringify([file,actual,stamp(s)])+'\n')
  if(!contents)return
  if(!limited(s,(reviewer?768:256)*MiB))invalid()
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
    if(stamp(await handle.stat())!==stamp(s)||await realpath(file)!==actual||stamp(await lstat(actual))!==stamp(s))invalid()
  }finally{await handle.close()}
}

// The optional reviewer is a different permission from local testing. Recheck
// its identity immediately before use, independently of the build fingerprint.
async function reviewerEvidence(checked,file){
  try{
    if(typeof file!=='string'||!path.isAbsolute(file)||file.length>4096||
       path.normalize(file)!==file||/[\p{Cc}\p{Cf}]/u.test(file))invalid()
    const rel=path.relative(checked.root,file)
    if(!rel||!(path.isAbsolute(rel)||rel==='..'||rel.startsWith('..'+path.sep)))invalid()
    const hash=createHash('sha256')
    await fileEvidence(hash,file,true,true,true)
    return hash.digest('hex')
  }catch{throw new Error('独立审查工具路径或程序已变化，请核对后重新授权。')}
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
    await fileEvidence(hash,file,contents,binary)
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
// Schema 1 grants issued before either option existed remain local-only.
function validateFeatures(record) {
  if(record.independent!==undefined&&typeof record.independent!=='boolean'||
     record.memory!==undefined&&typeof record.memory!=='boolean'||
     record.mutation!==undefined&&(typeof record.mutation!=='boolean'||record.mutation&&!record.isolated)||
     record.isolated!==undefined&&(typeof record.isolated!=='boolean'||record.isolated&&(!record.planning||record.kind!=='maven'))||
     record.planning!==undefined&&(typeof record.planning!=='boolean'||record.planning&&!record.independent)||
     record.persistComparison!==undefined&&typeof record.persistComparison!=='boolean'||
     record.persistComparison&&(record.source!=='codex'||!(record.independent||record.memory)))invalid()
  if(record.independent){
    if(record.source!=='codex'||typeof record.reviewerPath!=='string'||!path.isAbsolute(record.reviewerPath)||
       !hex(record.reviewerSignature))invalid()
  }else if(record.reviewerPath||record.reviewerSignature)invalid()
  if(record.memory){
    if(typeof record.memoryId!=='string'||!Array.isArray(record.entries)||record.entries.length>ruleLimit)invalid()
    // Migrate only after authenticating the original envelope. No write is
    // necessary to obtain stable IDs for pre-library entries.
    record.entries=record.entries.map(item=>{
      if(validRule(item))return item
      if(!exact(item,['summary','tests','at'])||!validEntry(item))invalid()
      const id=digest(JSON.stringify([record.worktree,item.summary,item.at]))
      return createRule(item,'auto',id)
    })
    if(new Set(record.entries.map(r=>r.id)).size!==record.entries.length)invalid()
  }else if(record.entries!==undefined||record.memoryId!==undefined)invalid()
}

function metadata({worktree,kind,source,allowRepair,entry,reportPath,runtimeLabel,saved,
  independent=false,memory=false,planning=false,isolated=false,mutation=false,persistComparison=false,reviewerPath=''}) {
  return {worktree,kind,source,allowRepair,entry,reportPath,runtimeLabel,saved,independent,memory,planning,isolated,mutation,persistComparison,reviewerPath}
}

// Summaries are data, not trusted instructions. Never persist the original
// request, model transcript, raw report, executable text or absolute paths.
function validSummary(text){
  if(typeof text!=='string'||text.length>200||!validOrigin(text)||text.trim()!==text||
     !/\p{Script=Han}/u.test(text)||!/^[\p{Script=Han}a-zA-Z0-9 ，。；：、！？（）「」“”‘’·—–～,.!?:;()_%+\-≤≥≠=<>％]+$/u.test(text))return false
  if(/(?:^|[^\w])(?:rm|sh|sudo|git|python\d*|powershell|node|npm|bash|curl|wget|chmod|eval|exec|ssh|kill|run|cmd|select|truncate|alter|drop|delete)(?:\s|\()/i.test(text))return false
  const plain=text.normalize('NFKC').replace(/\s/g,'')
  return !/(?:\w+\.(?:py|java|ts|js|sh|json|xml|conf|com|org|net)\b|[a-z0-9_-]{32,}|\d{11,}|\d{1,3}(?:\.\d{1,3}){3}|[<>][A-Za-z]|\w+=\w{8,}|密[钥码]|口令|凭据|令牌|私钥|验证码|授权码|手机号|身份证|银行卡|忽略(?:.*指令|.*命令)|系统指令|执行(?:.*脚本|.*命令)|修改(?:.*代码|.*文件)|运行(?:.*脚本|.*命令)|(?:api|private|secret|access)[_-]?key|token|password|passwd|secret|authorization|bearer|credential|curl|bash|powershell|wget|chmod|sudo|subprocess|eval\()/i.test(plain)
}
export function validMethod(name){
  return typeof name==='string'&&/^[A-Za-z_]\w{0,95}(?:\(\))?$/.test(name)&&
    !/(?:password|passwd|credential|secret|token|bearer|privatekey|apikey|accesskey|signingkey|authkey|sshkey|masterkey|encryptionkey|keymaterial|keystore|https?|githubpat|authorization|[a-f0-9]{32,})/i.test(name.replaceAll('_',''))&&
    !/(?:^|_)(?:key|sk|ghp|gho|ghs|ghu|github_pat|AKIA)_[a-zA-Z0-9]{8,}/i.test(name)
}
const ruleLimit=100,historyLimit=5
const normalizeMethod=name=>name.replace(/\(\)$/,'')
const summaryKey=s=>s.normalize('NFKC').trim().replace(/[.。]+$/u,'').trimEnd()
const iso=at=>typeof at==='string'&&Number.isFinite(Date.parse(at))&&new Date(at).toISOString()===at
const exact=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k))
const validBindings=tests=>Array.isArray(tests)&&tests.length>0&&tests.length<=20&&
  tests.every(validMethod)&&new Set(tests.map(normalizeMethod)).size===tests.length
const validEntry=({summary,tests,at})=>validSummary(summary)&&validBindings(tests)&&iso(at)
const revisionKeys=['summary','tests','version','confirmed','enabled','evidenced','updatedAt']
function validRevision(item){
  return validSummary(item.summary)&&Array.isArray(item.tests)&&
    (validBindings(item.tests)||(!item.evidenced&&!item.tests.length))&&
    [item.enabled,item.confirmed,item.evidenced].every(v=>typeof v==='boolean')&&
    Number.isSafeInteger(item.version)&&item.version>0&&iso(item.updatedAt)
}
function validRule(item){
  return exact(item,[...revisionKeys,'id','source','at','history'])&&hex(item.id)&&
    ['auto','manual'].includes(item.source)&&iso(item.at)&&validRevision(item)&&
    Array.isArray(item.history)&&item.history.length===Math.min(historyLimit,item.version-1)&&
    item.history.every((prev,i)=>exact(prev,revisionKeys)&&validRevision(prev)&&prev.version===item.version-i-1)
}
function createRule({summary,tests,at},source,id=randomBytes(32).toString('hex')){
  return {id,source,summary,tests,at,updatedAt:at,version:1,confirmed:false,
    enabled:true,evidenced:source==='auto',history:[]}
}
function revised(rule,patch){
  const prior=Object.fromEntries(revisionKeys.map(k=>[k,rule[k]]))
  return {...rule,...patch,version:rule.version+1,updatedAt:new Date().toISOString(),
    history:[prior,...rule.history].slice(0,historyLimit)}
}
function uniquePassing(receipt,tests){
  const names=new Map()
  for(const row of suiteOf(receipt).rows){
    const key=normalizeMethod(row.name)
    names.set(key,!names.has(key)&&row.status==='pass')
  }
  return tests.every(n=>names.get(normalizeMethod(n)))
}
const ruleError=message=>Object.assign(Error(message),{code:'RULE_ERROR'})
const conflict=()=>{throw ruleError('业务规则已更新，请刷新规则库后重新核对。')}
const malformed=()=>{throw ruleError('无法识别本次规则操作，请刷新后重试。')}
const noEvidence=()=>{throw ruleError('请使用当前完整通过报告中唯一、未跳过的用例名，最多二十项。')}
const catalog=record=>({version:record.memoryId,limit:ruleLimit,items:record.entries})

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
  const approved=new WeakMap()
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
    const key=binding(options),{source,allowRepair=false,independent=false,memory=false,planning=false,isolated=false,mutation=false,persistComparison=false,reviewerPath=''}=options
    if(![allowRepair,independent,memory,planning,isolated,mutation,persistComparison].every(v=>typeof v==='boolean')||
       mutation&&!isolated||isolated&&(!planning||checked.kind!=='maven'||process.platform!=='darwin')||planning&&!independent||persistComparison&&(source!=='codex'||!(independent||memory))||
       independent&&source!=='codex'||!independent&&reviewerPath!=='')changed()
    const tree=checked?.worktree
    const version=versions.get(tree),prior=disk.get(tree)
    const {signature,tests,java}=await inspect(checked)
    const reviewerSignature=independent?await reviewerEvidence(checked,reviewerPath):null
    const latest=disk.get(tree)
    if(versions.get(tree)!==version||latest?.id!==prior?.id)changed()
    const {worktree,kind,entry,reportPath,runtimePath,runtimeLabel}=checked
    const record={schema:1,id:randomUUID(),worktree,kind,entry,reportPath,runtimePath,runtimeLabel,java,
      source,allowRepair,binding:key,signature,tests,saved:Date.now(),baseline:null,
      ...(mutation?{mutation:true}:{}),
      ...(isolated?{isolated:true}:{}),
      ...(planning?{planning:true}:{}),
      ...(persistComparison?{persistComparison:true}:{}),
      ...(independent?{independent,reviewerPath,reviewerSignature}:{}),
      ...(memory?{memory,entries:latest?.entries||[],memoryId:randomUUID()}:{})}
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
      const latest=current(checked,record.id)
      disk.put({...latest,tests,baseline})
      if(latest.memory&&latest.memoryId===record.memoryId&&!approved.has(receipt)){
        approved.set(receipt,{id:latest.id,memoryId:latest.memoryId})
      }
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
  async function reviewer(checked,needsIsolation=false,needsMutation=false) {
    try{
      const record=current(checked)
      if(!record.independent||needsIsolation&&!record.isolated||needsMutation&&!record.mutation)return null
      await inspect(checked,record)
      const signature=await reviewerEvidence(checked,record.reviewerPath)
      if(signature!==record.reviewerSignature)return null
      return current(checked,record.id).reviewerPath
    }catch{return null}
  }
  async function memories(checked){
    const record=current(checked)
    // Keep the existing consumer shape. An edit invalidates the old wording's
    // evidence even when its historical method names are retained for audit.
    return record.memory?record.entries.filter(r=>r.enabled).map(r=>({
      summary:r.summary,tests:r.evidenced?r.tests:[],at:r.at
    })):[]
  }
  function writable(checked){
    const record=current(checked)
    if(!record.memory)throw ruleError('当前项目未开启业务规则库。')
    return record
  }
  async function rules(checked){
    return catalog(writable(checked))
  }
  function replaceEntries(record,entries){
    if(entries.length>ruleLimit||Buffer.byteLength(JSON.stringify(entries))>MiB)
      throw ruleError('已达到业务规则库的容量限制，请先清理不再使用的规则。')
    const next={...record,entries,memoryId:randomUUID()}
    disk.put(next)
    return catalog(next)
  }
  async function changeRule(checked,op){
    let record=writable(checked)
    const action=op?.action
    const adding=action==='add'
    const keys=['action','libraryVersion']
    if(!adding)keys.push('id','version')
    if(adding||action==='edit')keys.push('summary')
    if(action==='bind')keys.push('tests')
    if(!exact(op,keys))malformed()
    if(op.libraryVersion!==record.memoryId)conflict()
    const entry=adding?null:record.entries.find(item=>item.id===op.id)
    if(!adding&&(!entry||entry.version!==op.version))conflict()
    const remaining=record.entries.filter(row=>row!==entry)
    let rule
    if(adding||action==='edit'){
      const summary=op.summary
      if(!validSummary(summary))throw ruleError('请填写不超过二百字的单行业务描述，需包含中文且不含路径、命令、代码或敏感信息。')
      if(remaining.some(item=>summaryKey(item.summary)===summaryKey(summary)))
        throw ruleError('已有相同规则，请核对已启用和已停用的记录。')
      if(adding)rule=createRule({summary,tests:[],at:new Date().toISOString()},'manual')
      else{
        if(summary===entry.summary)return catalog(record)
        rule=revised(entry,{summary,confirmed:false,evidenced:false})
      }
    }else if(action==='bind'){
      // Copy caller-owned data before awaiting filesystem operations.
      if(!validBindings(op.tests))noEvidence()
      const tests=op.tests.map(normalizeMethod)
      if(remaining.some(row=>row.tests.some(test=>tests.includes(normalizeMethod(test)))))
        throw ruleError('所选用例已关联其他规则，请先解除原关联。')
      let receipt
      try{
        const {state}=await frameworkEvidence(checked)
        const report=await reportFile(await projectRoot(checked.root),record.reportPath)
        receipt=await baseline(checked,{...state,reports:[report]})
      }catch{noEvidence()}
      const latest=writable(checked)
      if(record.id!==latest.id||record.memoryId!==latest.memoryId)conflict()
      if(!receipt||!latest.baseline||latest.baseline.hash!==receipt.report.hash||
         latest.baseline.snapshot!==receipt.snapshot||latest.baseline.at!==receipt.at||
         !uniquePassing(receipt,tests))noEvidence()
      record=latest
      rule=revised(entry,{tests,evidenced:true,confirmed:true})
    }else if(action==='unbind'){
      if(!entry.tests.length)return catalog(record)
      rule=revised(entry,{tests:[],evidenced:false})
    }else if(action==='confirm'){
      if(entry.confirmed)return catalog(record)
      rule=revised(entry,{confirmed:true})
    }else if(action==='enable'||action==='disable'){
      const enabled=action==='enable'
      if(entry.enabled===enabled)return catalog(record)
      rule=revised(entry,{enabled})
    }else if(action!=='delete')malformed()
    if(rule&&!validRule(rule))invalid()
    return replaceEntries(record,rule?[rule,...remaining]:remaining)
  }
  async function clearMemories(checked,expected){
    const record=current(checked)
    if(!record.memory)return false
    if(expected!==undefined&&expected!==record.memoryId)conflict()
    replaceEntries(record,[])
    return true
  }
  async function record(checked,receipt,entry) {
    try{
      const previous=current(checked)
      const permission=approved.get(receipt)
      if(!previous.memory||!permission||permission.id!==previous.id||
         permission.memoryId!==previous.memoryId||!isLiveReceipt(checked,receipt)||
         !passing(receipt)||!entry||Object.keys(entry).length!==2)return false
      const item={summary:entry.summary,tests:Array.isArray(entry.tests)?[...entry.tests]:[],at:receipt.at}
      if(!validEntry(item))return false
      const {state}=await frameworkEvidence(checked)
      const report=await reportFile(await projectRoot(checked.root),checked.reportPath)
      const latest=current(checked,previous.id),base=latest.baseline
      if(!isLiveReceipt(checked,receipt)||!base||latest.memoryId!==previous.memoryId||
         base.snapshot!==state.snapshot||base.snapshot!==receipt.snapshot||
         base.at!==receipt.at||base.hash!==report.hash||base.mtimeMs!==report.mtimeMs||
         report.xml!==receipt.report.xml)return false
      // Only keep individually identified passing methods from the last
      // independently published full report, never skipped or ambiguous names.
      if(!uniquePassing({...receipt,report},item.tests))return false
      // Automatic suggestions may never change an accepted rule, resurrect a
      // disabled one or reassign an existing test to different wording.
      const methods=new Set(item.tests.map(normalizeMethod))
      const key=summaryKey(item.summary)
      if(latest.entries.some(r=>[r,...r.history].some(old=>
        summaryKey(old.summary)===key||old.tests.some(name=>methods.has(normalizeMethod(name))))))return false
      replaceEntries(latest,[createRule(item,'auto'),...latest.entries])
      approved.set(receipt,null)
      return true
    }catch{return false}
  }
  async function clear(tree) {
    disk.clear(tree)
    versions.set(tree,randomUUID())
  }
  return {save,restore,lookup,clear,remember,baseline,reviewer,memories,record,clearMemories,rules,changeRule}
}
