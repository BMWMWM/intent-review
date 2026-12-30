import {lstat,opendir,realpath} from 'node:fs/promises'
import path from 'node:path'
import {SaxesParser} from 'saxes'
import {MiB,projectRoot,relativeName,reportFile} from '../tracker/project.mjs'
import {mask} from '../tracker/bridge.mjs'
import {sanitize} from '../code/engine.mjs'

const destinations={maven:['target','surefire-reports'],gradle:['build','test-results','test']}
const skip=/^(?:node_modules|vendor|dist|build|target|coverage|out|__pycache__|venv|cache|logs?|playwright-report|test-results|artifacts?|bower_components|DerivedData|Pods|tmp|temp)$/i
const snapshots=new WeakMap()
class ReportError extends Error {}
const fail=message=>{throw new ReportError(message)}
const invalid=()=>fail('测试报告不是可核对的 JUnit XML，请检查格式、用例状态和编码。')
const unsafe=()=>fail('报告路径不安全或已变化，请检查链接、嵌套项目及目录权限。')
const limit=()=>fail('报告超出限制。单份和汇总报告最多 2 MB，共 5000 个用例，原始文件合计最多 16 MB。')
const guard=signal=>{if(signal?.aborted)fail('本次报告核对已取消。')}
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')
const comparable=p=>process.platform==='win32'?p.toLowerCase():p

async function stat(file){
  try{return await lstat(file)}
  catch(e){if(e.code!=='ENOENT')throw e}
}

// Only list ordinary directories. The actual read also goes through reportFile,
// which validates each ancestor and the open descriptor before reading bytes.
async function discover(root,kind,{reportPath,signal}){
  guard(signal)
  if(typeof root!=='string'||!path.isAbsolute(root)||/^[/\\]{2}/.test(root))unsafe()
  const project=await projectRoot(root)
  const files=new Map()
  let visited=0
  async function directory(dir,required){
    const s=await stat(dir)
    if(!s)return false
    if(!s.isDirectory()||s.isSymbolicLink()||s.dev!==project.stat.dev||
       comparable(await realpath(dir))!==comparable(dir))unsafe()
    if(dir===project.root){if(!same(s,project.stat))unsafe()}
    else if(await stat(path.join(dir,'.git'))){
      if(required)unsafe()
      return false
    }
    return true
  }
  async function add(file){
    const name=relativeName(project,file)
    const s=await lstat(file)
    if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.dev!==project.stat.dev)unsafe()
    if(files.size>=1000||s.size>2*MiB)limit()
    files.set(name,s)
  }
  async function walk(dir,depth,output=false){
    guard(signal)
    if(depth>24)fail('项目目录层级过深，无法完整核对报告。')
    if(!await directory(dir,output))return
    const stream=await opendir(dir)
    for await(const item of stream){
      guard(signal)
      if(++visited>12000)fail('项目条目过多，请选择范围更小的模块。')
      const name=item.name
      if(output){
        if(/^TEST-.+\.xml$/.test(name))await add(path.join(dir,name))
        continue
      }
      const [build,...rest]=destinations[kind]
      if(name===build){
        let target=path.join(dir,build)
        for(const part of rest){
          if(!await directory(target,true)){target=null;break}
          target=path.join(target,part)
        }
        if(target)await walk(target,depth+1,true)
      }else if(item.isDirectory()&&!item.isSymbolicLink()&&!name.startsWith('.')&&!skip.test(name)){
        // Exclude the same sensitive path components as the project scanner.
        try{relativeName(project,path.join(dir,name))}catch{continue}
        await walk(path.join(dir,name),depth+1)
      }
    }
  }
  if(kind==='pytest'){
    if(typeof reportPath!=='string'||!/^[^/\\:]+\.xml$/.test(reportPath)||
      /^(?:pom|AndroidManifest)\.xml$/i.test(reportPath)||relativeName(project,reportPath)!==reportPath)unsafe()
    const file=path.join(project.root,reportPath)
    if(await stat(file))await add(file)
  }else if(Object.hasOwn(destinations,kind))await walk(project.root,0)
  else fail('不支持这个测试框架。')
  return {project,files}
}

async function read(project,name,entry,signal){
  const report=await reportFile(project,name,()=>guard(signal))
  if(stamp(entry)!==stamp(await lstat(path.join(project.root,name))))unsafe()
  return report
}

// Keep only metadata and digests in memory, never the old XML or build logs.
export async function snapshotReports(root,kind,options={}){
  const {signal,reportPath}=options
  try{
    const {project,files}=await discover(root,kind,options)
    if(kind==='pytest'&&files.size)fail('本次报告路径已存在，请改用新的临时报告名。')
    const stamps=new Map(),hashes=new Set()
    let bytes=0
    for(const [name,entry] of files){
      guard(signal)
      if((bytes+=entry.size)>16*MiB)fail('已有报告过多，请缩小项目范围后再试。')
      // A stale malformed file must not stop a later run from replacing it.
      let hash=''
      try{hash=(await read(project,name,entry,signal)).hash}
      catch(e){
        guard(signal)
        if(e instanceof ReportError||e.code&&e.code!=='ERR_ENCODING_INVALID_ENCODED_DATA')throw e
      }
      if(hash)hashes.add(hash)
      stamps.set(name,stamp(entry))
    }
    const token=Object.freeze({})
    snapshots.set(token,{worktree:project.worktree,kind,reportPath,stamps,hashes})
    return token
  }catch(e){
    if(e instanceof ReportError)throw e
    unsafe()
  }
}

const clean=(value,size)=>sanitize(mask(value),size).replace(/\p{Cs}/gu,'�')
const escape=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const totals=()=>({tests:0,failures:0,errors:0,skipped:0})
const isSuite=name=>name==='testsuites'||name==='testsuite'
const attr=(tag,name)=>tag.attributes[name]?.value??''
const marks={failure:'failures',error:'errors',skipped:'skipped'}
function mark(item,type,message=''){
  if(item.mark&&item.mark!==type)invalid()
  item.mark=type
  if(message)item.message=clean(message,180)
}
function status(tag,item){
  for(const name of ['status','result','state']){
    const v=attr(tag,name).trim().toLowerCase()
    if(!v||/^(?:pass|passed|success|run|completed|done)$/.test(v))continue
    if(/^(?:fail|failed|failure)$/.test(v))mark(item,'failure')
    else if(v==='error')mark(item,'error')
    else if(/^(?:skipped|skip|ignored|disabled|not[ _-]?run|pending)$/.test(v))mark(item,'skipped')
    else invalid()
  }
  for(const key of ['disabled','ignored','skipped','executed']){
    if(!Object.hasOwn(tag.attributes,key))continue
    const v=attr(tag,key).trim().toLowerCase()
    if(!/^(?:true|false|yes|no|1|0)$/.test(v))invalid()
    if((key==='executed')!==/^(?:true|yes|1)$/.test(v))mark(item,'skipped')
  }
}

// Parse each complete document separately. Forward a small canonical subset;
// never concatenate prologs, test output, system properties or stack traces.
function parse(xml,out){
  const parser=new SaxesParser({xmlns:true}),stack=[]
  let attributes=0
  parser.on('error',invalid)
  parser.on('doctype',invalid)
  parser.on('processinginstruction',invalid)
  parser.on('xmldecl',decl=>{
    if(decl.version!=='1.0'||decl.encoding&&!/^utf-?8$/i.test(decl.encoding))invalid()
  })
  parser.on('opentagstart',()=>{attributes=0})
  parser.on('attribute',()=>{if(++attributes>80)invalid()})
  parser.on('opentag',tag=>{
    const name=tag.local,parent=stack.at(-1)
    const frame={name}
    if(++out.nodes>50000||stack.length>=32)invalid()
    if(isSuite(name)){
      if(parent&&!isSuite(parent.name))invalid()
      if(!/^(?:0|false)?$/i.test(attr(tag,'disabled'))||!/^(?:true|yes|1)?$/i.test(attr(tag,'executed')))invalid()
      for(const key of ['status','result','state']){
        const v=attr(tag,key)
        if(/^(?:fail|failure|failed|error)$/i.test(v))frame.failed=true
        else if(!/^(?:completed|done|passed|pass|run|success)?$/i.test(v))invalid()
      }
      frame.counts=totals()
      frame.tag=tag
    }else if(name==='testcase'){
      if(parent?.name!=='testsuite')invalid()
      const raw=attr(tag,'name'),title=clean(raw,512)
      frame.title=raw===title?title:''
      frame.group=clean(attr(tag,'classname')||attr(parent.tag,'name'),180)
      status(tag,frame)
    }else if(Object.hasOwn(marks,name)){
      if(parent?.name!=='testcase')invalid()
      mark(parent,name,attr(tag,'message'))
    }else if(['properties','system-err','system-out'].includes(name)){
      if(!parent||!(parent.name==='testcase'||isSuite(parent.name)))invalid()
    }else if(name!=='property'||parent?.name!=='properties')invalid()
    stack.push(frame)
  })
  function text(value){
    const tag=stack.at(-1)?.name
    if((isSuite(tag)||tag==='testcase'||tag==='properties')&&value.trim())invalid()
  }
  parser.on('text',text)
  parser.on('cdata',text)
  parser.on('closetag',()=>{
    const f=stack.pop(),parent=stack.at(-1)
    if(f.name==='testcase'){
      if(out.cases.length>=5000)limit()
      parent.counts.tests++
      if(f.mark)parent.counts[marks[f.mark]]++
      out.cases.push(f)
    }else if(f.counts){
      if(f.failed&&!(f.counts.failures+f.counts.errors))invalid()
      for(const [key,value] of Object.entries(f.counts)){
        const declared=f.tag.attributes[key]?.value
        if(declared!==undefined&&(!/^\d+$/.test(declared)||Number(declared)!==value))fail('报告汇总与用例明细不一致。')
        const counts=parent?.counts??out.counts
        counts[key]+=value
      }
    }
  })
  parser.write(xml).close()
}

function aggregate(out,files,exitCode){
  const {tests,failures,errors,skipped}=out.counts
  if(!tests||tests===skipped||exitCode!==0&&!(exitCode===1&&failures+errors>0))return null
  const occurrences=new Map()
  const body=out.cases.map(({title,group,mark,message})=>{
    occurrences.set(title,(occurrences.get(title)||0)+1)
    const detail=mark?'<'+mark+' message="'+escape(message||'')+'"/>':''
    return '<testcase name="'+escape(title)+'" classname="'+escape(group)+'">'+detail+'</testcase>'
  }).join('')
  const attrs=Object.entries(out.counts).map(([k,v])=>k+'="'+v+'"').join(' ')
  const xml='<testsuite '+attrs+'>'+body+'</testsuite>'
  if(Buffer.byteLength(xml)>2*MiB)limit()
  const names=out.cases.filter(c=>c.title&&c.mark!=='skipped'&&occurrences.get(c.title)===1).map(c=>c.title)
  return {xml,files,names}
}

export async function collectReports(root,kind,startedAtMs,options={}){
  const {signal,reportPath,before,exitCode,endedAtMs=Date.now()}=options
  const previous=snapshots.get(before)
  if(!previous||previous.kind!==kind||previous.reportPath!==reportPath||
    !Number.isSafeInteger(startedAtMs)||!Number.isSafeInteger(endedAtMs)||endedAtMs<startedAtMs)fail('本次测试缺少可核对的运行范围或时间。')
  try{
    const {project,files}=await discover(root,kind,options)
    if(project.worktree!==previous.worktree)unsafe()
    const out={counts:totals(),nodes:0,cases:[]},included=[]
    let bytes=0
    for(const name of [...files.keys()].sort()){
      guard(signal)
      const current=files.get(name)
      if(previous.stamps.get(name)===stamp(current)||current.mtimeMs<startedAtMs-1||
        current.mtimeMs>endedAtMs+1||current.ctimeMs>endedAtMs+1)continue
      if((bytes+=current.size)>16*MiB)limit()
      const report=await read(project,name,current,signal)
      if(previous.hashes.has(report.hash))continue
      const priorCount=out.cases.length
      parse(report.xml,out)
      if(out.cases.length>priorCount)included.push(name)
    }
    guard(signal)
    return aggregate(out,included,exitCode)
  }catch(e){
    if(e instanceof ReportError)throw e
    invalid()
  }
}
