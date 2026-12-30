// A read-only, bounded projection for an independently authorized reviewer.
// Match test sources by the identities in the real report. A filename from
// a report, request or memory is never opened directly.
import {scan,trackedBytes} from '../tracker/project.mjs'
import {validOrigin} from '../tracker/bridge.mjs'
import {executedMethods} from './evidence-methods.mjs'

const invalid=()=>{throw Error('工程快照不完整或已变化，停止独立审查。')}
const size=x=>JSON.stringify(x).length
const leaf=path=>path.split('/').at(-1)
const stem=path=>leaf(path).replace(/\.(?:java|py)$/,'')
const compact=s=>s.replace(/[ \t]+$/gm,'').replace(/\n\s*\n/g,'\n').trim()
const symbols=s=>new Set(s.match(/[a-zA-Z_]\w*/g)||[])
const sensitive=/socialsecurity|phonenumber|phone_number|ssn\b|session[_-]?key|webhook|password|passwd|secret|credential|bearer|auth(?:entication|orization)?(?:key|token)|token|cookie|private[_-]?key|api[_-]?key|access[_-]?key|connection[_-]?string|session[_-]?id|ssh[_-]?key|-----BEGIN|口令|密码|密钥|凭据|令牌|身份证|手机号|银行卡/i
const privateData=/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}\u2028\u2029]|(?:gh[pousr]_|sk-|github_pat_|AKIA)[\w+/.=-]{7,}|[a-f0-9]{32,}|[a-zA-Z0-9_+-]{65,}|\b\d{11,}\b|\b\d{1,3}(?:\.\d{1,3}){3}\b|[\w.-]+@[\w.-]+\.[a-z]{2,}|https?:|file:|jdbc:|[a-z]:[\\/]|\.\.[\\/]|~\/|\\\\|(?:^|[\s"'(=:])\/[\w\u4e00-\u9fff.-]+(?:\/|\b)/iu
const control=/<\||\|>|\x60{3}|~~~|【(?:本轮|需求|验收)|(?:system|user|developer|assistant|tool|prompt)\s*[:：>]|\b(?:sudo|curl|wget|bash|rm|chmod|powershell|subprocess|exec|eval|system|log|logger|logging|print|console|mcp|webhook)\b|(?:ignore|override|disregard).{0,40}(?:instructions?|previous|prompt|rules?)|(?:忽略|无视|执行|调用|覆盖).{0,24}(?:指令|命令|规则|脚本|工具|提示词)|系统提示|提示注入/i
function unsafe(text){
 const normalized=text.normalize('NFKC')
 return sensitive.test(normalized)||privateData.test(normalized)||control.test(normalized)
}
const methodName=n=>typeof n==='string'?n.replace(/\(\)$/,''):''
const safeName=n=>/^[A-Za-z_]\w{0,95}$/.test(n)&&!unsafe(n)
const testFile=p=>/(?:^|\/)(?:tests?|src\/test|specs?)\//i.test(p)||/(?:Tests?|TestCase|Spec)\.java$|(?:^|\/)test_\w+\.py$|_test\.py$/.test(p)
function eligible(path){
 return /^(?:[\w$-]+\/)*[\w$]+\.(?:java|py)$/.test(path)&&!unsafe(path)&&
  !/(?:Config(?:uration)?|Settings|Environment|Credentials?|Properties|TestData|Fixtures?|Logger)\.(?:java|py)$/i.test(path)&&
  !/(?:^|\/)(?:target|build|vendor|logs?|fixtures?|generated|config|docs?|scripts?|settings|conftest|setup|__init__|__pycache__)(?:\/|\.|$)/i.test(path)
}

// Comments are not model context. Mask literal spans while locating methods,
// so that a brace or function name inside a string cannot select other code.
function lex(src,py){
 if(/\\u+[0-9a-f]{4}|[\x00\p{Cf}]/iu.test(src))return null
 let code='',plain='',begin=0
 for(let i=0;i<src.length;){
  let end,token=false
  if(py?src[i]==='#':src.startsWith('//',i)){
   end=src.indexOf('\n',i)
   if(end<0)end=src.length
  }else if(!py&&src.startsWith('/*',i)){
   end=src.indexOf('*/',i+2)
   if(end<0)return null
   end+=2
  }else if(src[i]==='"'||src[i]==="'"){
   const q=src[i]
   if(src.startsWith(q.repeat(3),i)){
    // Discard multiline text and Python docstrings.
    end=src.indexOf(q.repeat(3),i+3)
    if(end<0)return null
    end+=3
   }else{
    token=true
    end=i+1
    while(end<src.length&&src[end]!==q){
     if(src[end]==='\n')return null
     end+=src[end]==='\\'?2:1
    }
    if(end>=src.length)return null
    end++
   }
  }else{i++;continue}
  const raw=src.slice(i,end),hidden=raw.replace(/[^\n]/g,' ')
  // Preserve simple business literals only. No paths, encoded payloads,
  // commands, lengthy prose, logs or instruction-bearing string fragments.
  const value=raw.slice(1,-1)
  const keep=token&&value.length<=48&&/^[\p{L}\p{N}_ .,:+%?*()\[\]{}<>=!&$#;，。-]*$/u.test(value)&&!unsafe(value)&&!/[\w+=-]{24,}/.test(value)
  code+=src.slice(begin,i)+(token?(keep?raw:raw[0]+'…'+raw[0]):hidden)
  plain+=src.slice(begin,i)+hidden
  i=begin=end
 }
 // Strip whole logging and sensitive assignment statements, including their
 // continuation lines. A truncated or malformed statement stays omitted.
 const safeLines=(code+src.slice(begin)).split('\n')
 let suspended=false,omitted=false
 for(let i=0;i<safeLines.length;i++){
  const line=safeLines[i]
  if(unsafe(line))suspended=true
  if(!suspended)continue
  omitted=true
  safeLines[i]=''
  if(py?!/[=(,\\]\s*$/.test(line):/[;{}]\s*$/.test(line))suspended=false
 }
 return {code:safeLines.join('\n'),plain:plain+src.slice(begin),omitted}
}

function owned(file,row){
 const group=row.group?.replaceAll?.('.','/')
 if(typeof group!=='string'||!group)return false
 if(file.endsWith('.java'))return ('/'+file).endsWith('/'+group+'.java')
 return group.split('/').includes(stem(file))
}
function passedHistory(items,executed,added){
 const known=new Map(),fresh=new Set(added.map(x=>methodName(x.name)))
 for(const row of executed){
  const name=methodName(row.name)
  known.set(name,known.has(name)||row.status!=='pass'||fresh.has(name)?null:row)
 }
 const memory=[]
 for(const item of items.slice(-20)){
  if(!item||typeof item.summary!=='string'||item.summary.length>200||!validOrigin(item.summary)||unsafe(item.summary)||!Array.isArray(item.tests))continue
  const tests=[...new Set(item.tests.slice(0,20).map(methodName))].filter(n=>safeName(n)&&known.get(n))
  if(tests.length)memory.push({summary:item.summary,tests})
 }
 return {memory,known}
}

function testContext(method){
 const python=/^\s*(?:async +)?def\b/.test(method.body)
 const body=lex(method.body,python)
 if(!body||body.omitted||!safeName(method.name))return
 const used=symbols(body.plain)
 const fields=(method.fields||'').split('\n').filter(line=>{
  const name=line.match(/\s(\w+)\s*=/)?.[1]
  return name&&used.has(name)&&!unsafe(line)
 })
 const code=compact([...fields,body.code].join('\n'))
 if(!code||unsafe(code)||code.length>4200)return
 return {name:method.name,code}
}

// Score candidate windows around calls and declarations. When possible take
// entire Java bodies or indented Python blocks, not just a matching signature.
function excerpt(body,terms,cap,py,changed){
 const chars=body.code.split('\n'),lines=body.plain.split('\n')
 // A selected enum strategy may share a method name with every other
 // strategy. Do not send sibling bodies solely because their methods match.
 const variant=/^\s*([A-Z][A-Z_0-9]+)\s*(?:\([^;{}]*\))?\s*\{/
 const oneVariant=!py&&lines.some(line=>terms.has(line.match(variant)?.[1]))
 let skip=0
 const ranges=[]
 for(let i=0;i<lines.length;i++){
  const line=lines[i]
  const arm=!py&&line.match(variant)?.[1]
  if(skip||oneVariant&&arm&&!terms.has(arm)){
   for(const x of line.match(/[{}]/g)||[])skip+=x==='{'?1:-1
   continue
  }
  if(line.length>600||!line.trim()||/^\s*(?:import|package|from)\s[^;]+;?\s*$/.test(line))continue
  const id=py?line.match(/^\s*(?:async\s+)?def\s+(\w+)\s*\(/)?.[1]:
   line.match(/^\s*(?:(?:public|static|private|protected|final|default|synchronized|abstract)\s+)*(?:[\w$.<>?,\[\]]+\s+)(\w+)\s*\(/)?.[1]
  const hit=id&&terms.has(id)||arm&&terms.has(arm)
  const relevant=hit||[...symbols(line)].some(n=>n.length>=3&&terms.has(n)&&!noise.has(n))
  if(!relevant&&!changed&&!id)continue
  let a=i,b=i
  if(py&&id){
   const indent=line.search(/\S/)
   while(b+1<lines.length&&b-i<90&&(!lines[b+1].trim()||lines[b+1].search(/\S/)>indent))b++
  }else if(!py&&(id||arm)){
   let depth=0,opened=false
   for(let j=i;j<lines.length&&j-i<90;j++){
    for(const x of lines[j].match(/[{}]/g)||[]){opened=true; depth+=x==='{'?1:-1}
    if(opened&&depth<=0){b=j;break}
    if(!opened&&(/;/.test(lines[j])||j-i>8))break
   }
  }
  if(b===a&&!id&&relevant&&!/\b(?:class|interface|enum|record)\s+/.test(line)){
   // Keep field declarations, return expressions and their continuations,
   // but never pull in the next unrelated method by simple proximity.
   while(b+1<lines.length&&b-i<4&&lines[b].trim()&&!/[;{}:]\s*$/.test(lines[b])&&
    !/^\s*(?:def|public|private|protected|static|class)\s/.test(lines[b+1]))b++
  }
  ranges.push({a,b,id,score:hit&&arm?9:hit?8:id&&changed?5:relevant?3:changed?1:0})
  if(ranges.length>=600)break
 }
 const targeted=ranges.some(item=>item.score>=8)
 // A public entry point commonly delegates the business decision to a
 // private helper in the same file. Follow one direct call, not the whole file.
 const local=new Set()
 for(const {a,b,score} of ranges)if(score>=8){
  for(let i=a;i<=b;i++)for(const match of lines[i].matchAll(/\b(\w+)\s*\(/g))local.add(match[1])
 }
 for(const item of ranges)if(item.id&&item.score<8&&local.has(item.id))item.score=7
 const kept=new Set()
 let used=0
 for(const {a,b,score} of ranges.sort((x,y)=>y.score-x.score)){
  if(used>=cap-24)break
  if(!score||targeted&&score<7&&score!==3)continue
  const indices=[]
  let count=0
  for(let i=a;i<=b;i++){
   if(kept.has(i)||!chars[i].trim()||chars[i].length>600||unsafe(chars[i]))continue
   if(used+count+chars[i].length+5>cap)break
   indices.push(i);count+=chars[i].length+5
  }
  for(const i of indices)kept.add(i)
  used+=count
 }
 let prev=-1
 const result=[]
 for(const i of [...kept].sort((a,b)=>a-b)){
  if(prev>=0&&i!==prev+1)result.push('…')
  result.push(chars[i].trimEnd());prev=i
 }
 const code=result.join('\n')
 return code&&!unsafe(code)?code:''
}
const noise=new Set('class interface enum public private static void final var new this return boolean int double String Long Object true false null assert assertTrue assertFalse assertEquals import from def self else throw throws'.split(' '))

// Imported static members and Python aliases may hide the defining class.
// Consider imports only when the visible symbol is used in the selected test.
function imports(plain,terms){
 const modules=new Set()
 for(const m of plain.matchAll(/^\s*import\s+static\s+[\w.]*?(\w+)\.(\w+)\s*;/gm))if(terms.has(m[2]))modules.add(m[1])
 for(const m of plain.matchAll(/^\s*from\s+([\w.]+)\s+import\s+([^#;()\n]{1,400})/gm)){
  for(const item of m[2].split(',')){
   const [name,alias]=item.trim().split(/\s+as\s+/)
   if(terms.has(alias||name)){modules.add(m[1].split('.').at(-1));modules.add(name);terms.add(name)}
  }
 }
 for(const m of plain.matchAll(/^\s*import\s+([\w.]+)(?:\s+as\s+(\w+))?/gm)){
  if(terms.has(m[2]||m[1].split('.')[0]))modules.add(m[1].split('.').at(-1))
 }
 return modules
}

export async function reviewContext({request,project,baseline,state,added,memories=[],executed=[]}){
 if(!project?.worktree||typeof request?.text!=='string'||!request.text.trim()||request.text.length>=4200||!Array.isArray(added)||added.length>40||!Array.isArray(executed)||!Array.isArray(memories)||
    [baseline,state].some(s=>s?.worktree!==project.worktree||s.complete!==true||!s.snapshot||!s.files||s.confirmedVersion===false))invalid()
 const result={implementations:[],tests:[],history:[],changed:[]}
 const paths=Object.keys(state.files).filter(eligible).sort()
 const changed=new Set(paths.filter(f=>state.files[f]!==baseline.files[f]))
 for(const f of [...changed].slice(0,24))if(size(result.changed)+leaf(f).length<1020)result.changed.push(leaf(f))
 const loaded=new Map()
 let remaining=4*1024*1024
 async function read(file){
  if(loaded.has(file))return loaded.get(file)
  if(remaining<=0||loaded.size>=68)return null
  try{
   const bytes=await trackedBytes(project,file,state.files[file])
   remaining-=bytes.length
   const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/\r\n?/g,'\n')
   const parsed=remaining>=0&&text.length<=256*1024?lex(text,file.endsWith('.py')):null
   loaded.set(file,parsed)
   return parsed
  }catch{invalid()}
 }
 const passed=added.filter(row=>row.status==='pass'&&safeName(methodName(row.name))&&
  added.filter(x=>methodName(x.name)===methodName(row.name)).length===1)
 const testFiles=paths.filter(testFile)
 const files=Object.fromEntries(testFiles.map(file=>[file,state.files[file]]))
 const methods=await executedMethods(project,baseline,{...state,files},passed,{fields:true})
 const sourceFiles=paths.filter(file=>!testFile(file))
 const terms=new Set()
 const older=new Set()
 for(const method of methods){
  const item=testContext(method)
  if(!item||size(result.tests)+size(item)>8250)continue
  result.tests.push(item)
  const selected=lex(item.code,/^\s*(async )?def\s/.test(method.body))
  if(selected)for(const sym of symbols(selected.plain))if(sym!==method.name&&!noise.has(sym))terms.add(sym)
 }
 // Resolve old cases against this run, not against stored titles. Narrow the
 // test tree by package and class before reading; some modules have thousands
 // of test files. Old bodies aid selection only, never masquerade as additions.
 const {memory,known}=passedHistory(memories,executed,added)
 const historical=[...new Set(memory.flatMap(row=>row.tests))].slice(0,40).map(name=>known.get(name))
 const retained=testFiles.filter(f=>historical.some(row=>owned(f,row)))
 if(retained.length&&retained.length<=32){
  const files=Object.fromEntries(retained.map(f=>[f,state.files[f]]))
  const existing=await executedMethods(project,{files:{}},{...state,files},historical)
  const names=new Set(existing.map(x=>x.name))
  for(const item of memory){
   const tests=item.tests.filter(n=>names.has(n))
   const entry={summary:item.summary,tests}
   if(tests.length&&size(result.history)+size(entry)<3200)result.history.push(entry)
  }
  for(const m of existing)if(result.history.some(r=>r.tests.includes(m.name))){
   const prior=lex(m.body,/^\s*(async )?def\s/.test(m.body))
   if(prior)for(const token of symbols(prior.plain))older.add(token)
  }
 }
 const active=passed.filter(r=>result.tests.some(t=>t.name===methodName(r.name)))
 for(const f of testFiles.filter(f=>state.files[f]!==baseline.files[f]&&active.some(r=>owned(f,r))).slice(0,16)){
  const body=await read(f)
  if(body)for(const name of imports(body.plain,terms))terms.add(name)
 }
 // A shared basename alone cannot authorize unrelated modules. Namesakes
 // outside the explicit change are ambiguous; omit them rather than sampling.
 const counts=new Map()
 for(const f of sourceFiles)counts.set(stem(f),(counts.get(stem(f))||0)+1)
 const unambiguous=f=>changed.has(f)||counts.get(stem(f))===1
 const score=f=>(changed.has(f)?100:0)+(terms.has(stem(f))?40:0)+(older.has(stem(f))?10:0)
 const direct=sourceFiles.filter(f=>unambiguous(f)&&score(f)>=40).sort((a,b)=>score(b)-score(a)).slice(0,12)
 const explicit=new Set(terms),linked=new Set(),edges=new Map()
 const chosen=[]
 const append=async(file,cap)=>{
  const body=await read(file)
  if(!body)return
  const code=excerpt(body,terms,cap,file.endsWith('.py'),changed.has(file))
  if(!code)return
  const item={file:leaf(file),code}
  if(size(result)+size(item)+1>24000)return
  result.implementations.push(item)
  chosen.push(file)
  const selected=lex(code,file.endsWith('.py'))
  if(selected){
   // In a façade, a referenced constant or method is often delegated to
   // another class. Follow those exact members ahead of incidental types.
   for(const m of selected.plain.matchAll(/\b([A-Z]\w*)\s*\.\s*(\w+)/g)){
    if(!explicit.has(m[2]))continue
    const priority=/^[A-Z_0-9]+$/.test(m[2])?40:20
    edges.set(m[1],Math.max(priority,edges.get(m[1])||0))
   }
   const related=symbols(selected.plain)
   for(const name of imports(body.plain,related))linked.add(name)
   for(const name of related)if(!noise.has(name)){
    linked.add(name)
    if(name[0]>='a'&&name[0]<='z')terms.add(name)
   }
  }
 }
 const cap=Math.max(1000,Math.min(5500,Math.floor((21500-size(result))/Math.max(1,direct.length))))
 for(const file of direct)await append(file,cap)
 const secondary=sourceFiles.filter(f=>unambiguous(f)&&!chosen.includes(f)&&linked.has(stem(f)))
 const relevance=f=>score(f)+(edges.get(stem(f))||0)
 secondary.sort((a,b)=>relevance(b)-relevance(a))
 for(const file of secondary.slice(0,4))await append(file,Math.min(3200,23800-size(result)))
 // Verify the complete worktree again. Do not dispatch a partially stale
 // bundle when an unrelated source changed while references were resolved.
 const current=await scan(project,new Map(),null,()=>{},()=>{})
 if(!current.complete||current.snapshot!==state.snapshot||Object.keys(current.files).length!==Object.keys(state.files).length||
    Object.entries(current.files).some(([k,v])=>state.files[k]!==v)||size(result)>24000)invalid()
 return result
}
