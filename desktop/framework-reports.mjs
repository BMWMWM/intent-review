import {lstat,opendir,realpath} from 'node:fs/promises'
import path from 'node:path'
import {SaxesParser} from 'saxes'
import {MiB,projectRoot,relativeName,reportFile,scan,trackedBytes,digest} from '../tracker/project.mjs'
import {mask} from '../tracker/bridge.mjs'
import {codeOnly} from './decision-source.mjs'
import {sanitize} from '../code/engine.mjs'

const destinations={maven:['target','surefire-reports'],gradle:['build','test-results','test']}
const skip=/^(?:node_modules|vendor|dist|build|target|coverage|out|__pycache__|venv|cache|logs?|playwright-report|test-results|artifacts?|bower_components|DerivedData|Pods|tmp|temp)$/i
const snapshots=new WeakMap()
const verified=new WeakMap()
// The only observable result is a fresh set of case identities. Neither a
// serialized report, a copy nor a modified report inherits this evidence.
export function verifiedErrors(report){
  const record=verified.get(report)
  return new Set(record&&typeof report.xml==='string'&&record.digest===digest(report.xml)?record.ids:[])
}
class ReportError extends Error {}
const fail=message=>{throw new ReportError(message)}
const invalid=()=>fail('测试报告不是可核对的 JUnit XML，请检查格式、用例状态和编码。')
const unsafe=()=>fail('报告路径不安全或已变化，请检查链接、嵌套项目及目录权限。')
const limit=()=>fail('报告超出限制。单份和汇总报告最多 2 MB，共 16000 个用例，原始文件合计最多 16 MB。')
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

// A narrowly recognised error can point to production code. A message alone
// never establishes a path. Do not follow arbitrary report-supplied filenames.
function errorFrames(raw,item){
  if(!raw||!/^[A-Za-z_]\w{0,95}(?:\(\))?$/.test(item.title))return
  const [head,...lines]=raw.trim().split(/\r?\n/)
  if(!/^java\.lang\.NullPointerException(?:: [^\r\n]*)?$/.test(head)||
     lines.some(line=>!/^\s+at\s+\S+\([^()\r\n]+\)\s*$/.test(line)))return
  const frames=[]
  for(const line of lines.slice(0,6)){
    const hit=/^\s+at ((?:[A-Za-z_]\w*\.){1,24})([A-Za-z_]\w*)\.([A-Za-z_]\w*|<init>)\(([A-Za-z_]\w*)\.java:([1-9]\d{0,5})\)\s*$/.exec(line)
    if(!hit||hit[2]!==hit[4])return
    const [,prefix,type,method,,number]=hit
    const group=prefix+type,test=group===item.group
    if(/^(?:java|javax|jdk|sun|com\.sun|org\.junit|org\.mockito|org\.assertj|org\.hamcrest)\./.test(group)||
       /(?:^|\.)(?:helpers?|fixtures?|mocks?|stubs?|testutils?|utils?|reflect)\./i.test(group))return
    if(test){
      if(!frames.length||method!==item.title.replace(/\(\)$/,''))return
    }else if(/(?:Tests?|TestCase|TestSupport|Utils?|Helper|Fixture|Mock|Stub|Assertions?)$/i.test(type))return
    frames.push({prefix,type,group,method,line:Number(number),test})
    // Framework and reflection frames are normal AFTER the actual JUnit
    // method. Any such frame before it fails our project-only check above.
    if(test)return frames
  }
}

// The frame has to land on code inside the named top-level method, not just
// somewhere in a similarly named class. Strip comments and literals first.
function matchingLine(code,frame,child){
  const {prefix,type,method,line,test}=frame
  const pkg=code.match(/^\s*package\s+([\w.]+)\s*;/)?.[1]
  if(!pkg||pkg+'.'!==prefix)return false
  const classes=[...code.matchAll(/\b(?:class|interface|record|enum)\s+([A-Za-z_]\w*)\b/g)]
  if(classes.length!==1||classes[0][1]!==type)return false
  const declaration=classes[0].index
  const lines=code.split('\n')
  if(!lines[line-1]?.trim())return false
  const left=lines.slice(0,line-1).reduce((sum,s)=>sum+s.length+1,0)
  const right=left+lines[line-1].length
  if(method==='<init>'&&left<declaration&&
     /^\s*@AllArgsConstructor(?:\s*\([^;{}]*\))?\s*$/.test(lines[line-1])){
    return /\bimport\s+lombok\.AllArgsConstructor\s*;/.test(code)&&
      /\bimport\s+lombok\.NonNull\s*;/.test(code)&&/@NonNull\b/.test(code.slice(declaration))&&
      !/[;{}]/.test(code.slice(left,declaration))
  }
  const target=method==='<init>'?type:method
  const signature=new RegExp('\\b'+target+'\\s*\\([^;{}()]*\\)\\s*(?:throws\\s+[\\w.,\\s]+)?$')
  let depth=0,start=0,begin=-1
  for(const {index:i,0:s} of code.matchAll(/[{};]/g)){
    if(s==='{'){
      if(depth===1){
        const header=code.slice(start,i).trim()
        if(header.length>2048)return false
        const ordinary=!test||/^@(?:org\.junit\.(?:jupiter\.api\.)?)?Test\s+(?:(?:public|final|protected)\s+)*void\s+\w+\s*\(\s*\)/.test(header)
        begin=ordinary&&!header.includes('=')&&signature.test(header)?i+1:-1
      }
      depth++
    }else if(s==='}')depth--
    if(depth<0)return false
    if(depth===1&&s==='}'&&begin>=0&&begin<right&&i>left){
      const a=Math.max(begin,left),b=Math.min(i,right)
      if(!/[\w.]/.test(code.slice(a,b)))return false
      if(!child)return true
      // A compiler may attribute a multi-line invocation to an argument.
      const before=Math.max(begin,code.lastIndexOf(';',a-1)+1)
      const end=code.indexOf(';',a)
      const statement=code.slice(before,end<0?i:Math.min(i,end))
      // Multiple statements on the same source line are ambiguous.
      if(end>=0&&end<b&&code.slice(end+1,b).trim())return false
      const call=child.method==='<init>'?'new\\s+'+child.type:child.method
      return statement.length<=4096&&new RegExp('\\b'+call+'\\s*\\(').test(statement)
    }
    if(depth<=1)start=i+1
  }
  return false
}

async function localErrors(project,kind,out,report,{sourceFiles,signal}){
  if(!destinations[kind]||!out.counts.errors||out.counts.errors>40)return
  const candidates=out.cases.filter(x=>x.trace&&report.names.includes(x.title))
  if(!candidates.length)return
  if(!sourceFiles){
    const state=await scan(project,new Map(),null,()=>guard(signal),()=>{})
    if(!state.complete)return
    sourceFiles=state.files
  }
  // Index only tracked, ordinary Java files. Identical qualified class names
  // in another module (or test/main shadowing) cannot prove ownership.
  const paths=new Map()
  for(const file of Object.keys(sourceFiles)){
    const hit=/(?:^|\/)src\/(?:main|test)\/java\/([\w/]+)\.java$/.exec(file)
    if(hit)paths.set(hit[1],paths.has(hit[1])?null:file)
  }
  const cache=new Map(),ids=new Set()
  let remaining=2*MiB
  for(const item of candidates){
    const tail=destinations[kind].join('/')+'/TEST-'+item.group+'.xml'
    if(item.file!==tail&&!item.file.endsWith('/'+tail))continue
    const base=item.file.slice(0,-tail.length)
    let child
    for(const frame of item.trace){
      guard(signal)
      const stem=frame.group.replaceAll('.','/')
      const file=base+'src/'+(frame.test?'test':'main')+'/java/'+stem+'.java'
      if(paths.get(stem)!==file)break
      if(!cache.has(file)){
        let code=''
        try{
          const bytes=await trackedBytes(project,file,sourceFiles[file],Math.min(remaining,192*1024))
          remaining-=bytes.length
          code=codeOnly(new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/\r\n?/g,'\n'))
        }catch{ /* no evidence for this file */ }
        cache.set(file,code)
      }
      if(!matchingLine(cache.get(file),frame,child))break
      child=frame
      if(frame.test)ids.add(JSON.stringify([item.group,item.title]))
    }
  }
  if(ids.size)verified.set(report,{ids,digest:digest(report.xml)})
}

// Parse each complete document separately. Forward a small canonical subset;
// never concatenate prologs, test output, system properties or stack traces.
function parse(xml,out,file){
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
      if(attr(tag,'classname')===frame.group&&attr(parent.tag,'name')===frame.group)frame.file=file
      status(tag,frame)
    }else if(Object.hasOwn(marks,name)){
      if(parent?.name!=='testcase')invalid()
      if(name==='error'&&parent.file){
        if(parent.sawError)parent.trace=null
        else if(attr(tag,'type')==='java.lang.NullPointerException'&&!/[\r\n]/.test(attr(tag,'message')))frame.raw=''
        parent.sawError=true
      }
      mark(parent,name,attr(tag,'message'))
    }else if(name==='property'&&parent?.name==='properties'&&attr(tag,'name')==='surefire.test.class.path'&&out.onClasspath){
      // A private in-process observer only. Do not expose paths in report XML.
      out.onClasspath(attr(tag,'value'))
    }else if(['properties','system-err','system-out'].includes(name)){
      if(!parent||!(parent.name==='testcase'||isSuite(parent.name)))invalid()
    }else if(name!=='property'||parent?.name!=='properties')invalid()
    stack.push(frame)
  })
  function text(value){
    const frame=stack.at(-1),tag=frame?.name
    if(frame?.raw!==undefined)frame.raw=frame.raw.length+value.length<=32768?frame.raw+value:undefined
    if((isSuite(tag)||tag==='testcase'||tag==='properties')&&value.trim())invalid()
  }
  parser.on('text',text)
  parser.on('cdata',text)
  parser.on('closetag',()=>{
    const f=stack.pop(),parent=stack.at(-1)
    if(f.name==='error'&&f.raw)parent.trace=errorFrames(f.raw,parent)
    if(f.name==='testcase'){
      if(out.cases.length>=16000)limit()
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
    const out={counts:totals(),nodes:0,cases:[],onClasspath:kind==='maven'?options.onClasspath:null},included=[]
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
      parse(report.xml,out,name)
      if(out.cases.length>priorCount)included.push(name)
    }
    guard(signal)
    const report=aggregate(out,included,exitCode)
    if(report&&exitCode===1){
      try{await localErrors(project,kind,out,report,options)}
      catch{ /* A failed source check must never turn an error into proof. */ }
      guard(signal)
    }
    return report
  }catch(e){
    if(e instanceof ReportError)throw e
    invalid()
  }
}
