// A read-only, bounded projection for an independently authorized reviewer.
// Match test sources by the identities in the real report. A filename from
// a report, request or memory is never opened directly.
import {scan,trackedBytes} from '../tracker/project.mjs'
import {validOrigin} from '../tracker/bridge.mjs'
import {executedMethods,javaInsertions} from './evidence-methods.mjs'

const invalid=()=>{throw Error('工程快照不完整或已变化，停止独立审查。')}
const size=x=>JSON.stringify(x).length
const leaf=path=>path.split('/').at(-1)
const stem=path=>leaf(path).replace(/\.(?:java|py)$/,'')
const compact=s=>s.replace(/[ \t]+$/gm,'').replace(/\n\s*\n/g,'\n').trim()
const symbols=s=>new Set(s.match(/[a-zA-Z_]\w*/g)||[])
const sensitive=/socialsecurity|phonenumber|phone_number|ssn\b|session[_-]?key|webhook|password|passwd|secret|credential|bearer|auth(?:entication|orization)?(?:key|token)|token|cookie|private[_-]?key|api[_-]?key|access[_-]?key|connection[_-]?string|session[_-]?id|ssh[_-]?key|-----BEGIN|口令|密码|密钥|凭据|令牌|身份证|手机号|银行卡/i
const privateData=/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}\u2028\u2029]|(?:gh[pousr]_|sk-|github_pat_|AKIA)[\w+/.=-]{7,}|[a-f0-9]{32,}|[a-zA-Z0-9_+-]{65,}|\b\d{11,}\b|\b\d{1,3}(?:\.\d{1,3}){3}\b|[\w.-]+@[\w.-]+\.[a-z]{2,}|https?:|file:|jdbc:|[a-z]:[\\/]|\.\.[\\/]|~\/|\\\\|(?:^|[\s"'(=:])\/[\w\u4e00-\u9fff.-]+(?:\/|\b)/iu
const control=/<\||\|>|\x60{3}|~~~|【(?:本轮|需求|验收)|(?:system|user|developer|assistant|tool|prompt)\s*[:：>]|\b(?:sudo|curl|wget|bash|rm|chmod|powershell|subprocess|exec|eval|system|log|logger|logging|print|console|mcp|webhook)\b|(?:ignore|override|disregard).{0,40}(?:instructions?|previous|prompt|rules?)|(?:忽略|无视|执行|调用|覆盖).{0,24}(?:指令|命令|规则|脚本|工具|提示词)|系统提示|提示注入/i
function unsafe(text,source=false){
 const normalized=text.normalize('NFKC')
 // A programming identifier can describe the type of input. Its value, and
 // any free-form text in a rule, still go through the private-data filter.
 const identifiers=source?normalized.replace(/\b[A-Za-z_]\w*/g,s=>s.replace(/phone_?number/ig,'field')):normalized
 return sensitive.test(identifiers)||privateData.test(normalized)||control.test(normalized)||
  /(?:\p{Nd}[ ()+.-]*){7}/u.test(normalized)
}
const methodName=n=>typeof n==='string'?n.replace(/\(\)$/,''):''
const safeName=n=>/^[A-Za-z_]\w{0,95}$/.test(n)&&!unsafe(n,true)
const testFile=p=>/(?:^|\/)(?:tests?|src\/test|specs?)\//i.test(p)||/(?:Tests?|TestCase|Spec)\.java$|(?:^|\/)test_\w+\.py$|_test\.py$/.test(p)
function eligible(path){
 return /^(?:[\w$-]+\/)*[\w$]+\.(?:java|py)$/.test(path)&&!unsafe(path,true)&&
  !/(?:Config(?:uration)?|Settings|Environment|Credentials?|Properties|TestData|Fixtures?|Logger)\.(?:java|py)$/i.test(path)&&
  !/(?:^|\/)(?:target|build|vendor|logs?|fixtures?|generated|config|docs?|scripts?|settings|conftest|setup|__init__|__pycache__)(?:\/|\.|$)/i.test(path)
}

function masks(){
 // Local equivalence only. Never send a stable hash or raw digits. Keep
 // lengths, separators and extension markers so different formats compare.
 const ids=new Map()
 return value=>{
  const digits=value.match(/\p{Nd}/gu)
  if(!digits||digits.length<7)return value
  if(!/^[\p{Nd}\s_()+.#*-]*(?:(?:ext\.?|x|;ext=)\s*\p{Nd}+)?$/iu.test(value))return '…'
  const key=digits.join('')
  if(!ids.has(key))ids.set(key,ids.size+1)
  return value.replace(/\p{Nd}/gu,'#')+'〈数字组'+ids.get(key)+'〉'
 }
}
// Comments are not model context. Mask literal spans while locating methods,
// so that a brace or function name inside a string cannot select other code.
function lex(src,py,mask=masks()){
 // Java translates escapes before tokenization. Reject structural ASCII
 // escapes anywhere. Other escapes are only safe inside discarded spans.
 if(/\\u+00[0-7][0-9a-f]|[\x00\p{Cf}]/iu.test(src))return null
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
  const value=token?mask(raw.slice(1,-1)):''
  const keep=token&&value.length<=48&&/^[\p{L}\p{N}_ .,:+%?*()\[\]{}<>=!&$#;，。〈〉-]*$/u.test(value)&&!unsafe(value)&&!/[\w+=-]{24,}/.test(value)
  code+=src.slice(begin,i)+(token?raw[0]+(keep?value:'…')+raw[0]:hidden)
  plain+=src.slice(begin,i)+hidden
  i=begin=end
 }
 // Strip whole logging and sensitive assignment statements, including their
 // continuation lines. A truncated or malformed statement stays omitted.
 plain+=src.slice(begin)
 if(/\\u+[0-9a-f]{4}/i.test(plain))return null
 const safeLines=(code+src.slice(begin)).replace(/\b\d(?:_?\d){6,}/g,mask).split('\n')
 let suspended=false,omitted=false
 for(let i=0;i<safeLines.length;i++){
  const line=safeLines[i]
  if(unsafe(line,true))suspended=true
  if(!suspended)continue
  omitted=true
  safeLines[i]=''
  if(py?!/[=(,\\]\s*$/.test(line):/[;{}]\s*$/.test(line))suspended=false
 }
 return {code:safeLines.join('\n'),plain,omitted}
}

function owned(file,row){
 const group=row.group?.replaceAll?.('.','/')
 if(typeof group!=='string'||!group)return false
 if(file.endsWith('.java'))return ('/'+file).endsWith('/'+group+'.java')
 return group.split('/').includes(stem(file))
}
function uniquePassed(rows){
 const known=new Map()
 for(const row of rows){
  const name=methodName(row?.name)
  if(!safeName(name))continue
  const valid=!known.has(name)&&row.status==='pass'&&typeof row.group==='string'&&row.group.length>0&&
   (!row.id||row.id===JSON.stringify([row.group,row.name]))
  known.set(name,valid?row:null)
 }
 return known
}
// Before development there is no diff. Rank signed business rules by
// phrases in the user's task, without consulting implementation or tests.
export function planningHistory(request,rules,rows){
 const passed=uniquePassed(rows)
 const text=request.text.normalize('NFKC').toLowerCase()
 const grams=s=>new Set(Array.from(s.matchAll(/[a-z]+|\d+|(?=(\p{Script=Han}{2}))/giu),m=>m[1]||m[0]))
 const tokens=grams(text)
 const filtered=[]
 for(const rule of rules){
  if(!rule||rule.enabled===false||rule.evidenced===false||typeof rule.summary!=='string'||!Array.isArray(rule.tests)||
   rule.summary.length>200||!validOrigin(rule.summary)||unsafe(rule.summary))continue
  const tests=[...new Set(rule.tests.slice(0,20).map(methodName))].filter(n=>passed.get(n))
  if(!tests.length)continue
  const rank=overlap(tokens,grams(rule.summary.normalize('NFKC').toLowerCase()))
  filtered.push({summary:rule.summary,tests,rank})
 }
 return filtered.sort((a,b)=>b.rank-a.rank).slice(0,20).map(({summary,tests})=>({summary,tests}))
}
// Retain a complete, straight-line prefix of a long Java case when it
// already exercises the entry point. Never cut a statement or branch in half.
function oldPrefix(body,current){
 const lines=body.plain.split('\n'),code=body.code.split('\n')
 if(!/\{\s*$/.test(lines[0])||!/^\s*}\s*$/.test(lines.at(-1)))return
 let length=0,end=0
 for(let i=0;i<lines.length-1;i++){
  if(i&&/[{}]/.test(lines[i]))return
  length+=code[i].trimEnd().length+1
  if(length>1800)break
  if(/;\s*$/.test(lines[i]))end=i
 }
 const chosen=lines.slice(0,end+1).join('\n')
 if(!end||!/\bassert\w*\s*\(/.test(chosen)||!overlap(signals(chosen).calls,current.calls))return
 return code.slice(0,end+1).join('\n')+'\n…\n}'
}
function testContext(method,mask,current){
 const python=/^\s*(?:async +)?def\b/.test(method.body)
 const body=lex(method.body,python,mask)
 if(!body||body.omitted||!safeName(method.name))return
 const used=symbols(body.plain)
 const fields=(lex(method.fields||'',python,mask)?.code||'').split('\n').filter(line=>{
  const name=line.match(/\s(\w+)\s*=/)?.[1]
  return name&&used.has(name)&&!unsafe(line,true)
 })
 let code=compact([...fields,body.code].join('\n'))
 if(current&&!python&&code.length>2600)code=compact(oldPrefix(body,current)||code)
 if(!code||unsafe(code,true)||code.length>4200)return
 return {name:method.name,code}
}

// Score candidate windows around calls and declarations. When possible take
// entire Java bodies or indented Python blocks, not just a matching signature.
function excerpt(body,terms,cap,py,changed,coverage,asserted){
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
  const id=py?line.match(/^\s*(?:async\s+)?def\s+(\w+)\s*\(/)?.[1]:/^\s*(?:return|throw|new|case)\b/.test(line)?undefined:
   line.match(/^\s*(?:(?:public|static|private|protected|final|default|synchronized|abstract)\s+)*(?:[\w$.<>?,\[\]]+\s+)(\w+)\s*\(/)?.[1]
  const hit=id&&terms.has(id)||arm&&terms.has(arm)
  // Large classes can have thousands of ordinary changed lines before
  // the first exercised declaration. Reserve selection for exact hits.
  if(!hit&&ranges.length>=600){coverage.truncated=true;continue}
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
  ranges.push({a,b,id,score:hit&&asserted.has(id)?10:hit&&arm?9:hit?8:id&&changed?5:relevant?3:changed?1:0})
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
  if(!score||targeted&&score<7&&score!==3)continue
  if(used>=cap-24){coverage.truncated=true;break}
  const indices=[]
  let count=0
  for(let i=a;i<=b;i++){
   if(kept.has(i)||!chars[i].trim()||chars[i].length>600||unsafe(chars[i],true))continue
   if(used+count+chars[i].length+5>cap){coverage.truncated=true;break}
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
 return code&&!unsafe(code,true)?code:''
}
const noise=new Set('class interface enum public private static void final var new this return boolean int double String Long Object true false null assert assertTrue assertFalse assertEquals import from def self else throw throws'.split(' '))

// Imported static members and Python aliases may hide the defining class.
// Consider imports only when the visible symbol is used in the selected test.
function imports(plain,terms){
 const modules=new Set()
 // Resolve the type behind an instance call even when the shared fixture
 // initializer cannot itself be included. Never copy the initializer here.
 for(const m of plain.matchAll(/^\s*(?:(?:private|public|protected|static|final)\s+)+([A-Z]\w*)\s+(\w+)\s*[=;]/gm)){
  if(terms.has(m[2]))modules.add(m[1])
 }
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

// Legacy JUnit 3 has no @Test. Only use its conventional public test methods
// as counterevidence in an unchanged, uniquely identified TestCase subclass.
// This never authorizes an addition or a repair.
function legacyCases(file,{plain,src},names){
 const type=stem(file)
 const header=plain.match(/^\s*(?:package\s+([\w.]+)\s*;\s*)?(?:import\s+(?:static\s+)?[\w.*]+\s*;\s*)*(?:public\s+)?(?:final\s+)?class\s+(\w+)\s+extends\s+([\w.]*TestCase)\s*\{/)
 if(!header||header[2]!==type)return []
 const group=header[1]?header[1]+'.'+type:type
 if(!owned(file,{group}))return []
 const found=new Map()
 let depth=1,start=header[0].length,pending
 for(let i=start;i<plain.length;i++){
  if(plain[i]==='{'){
   if(depth===1){
    const text=plain.slice(start,i)
    const name=text.match(/^\s*public\s+void\s+(test\w+)\s*\(\s*\)\s*(?:throws\s+[\w.,\s]+)?$/)?.[1]
    if(names.get(name)===group)pending={name,start:start+text.search(/\S/)}
   }
   depth++
  }else if(plain[i]==='}'){
   if(--depth===0)return plain.slice(i+1).trim()?[]:[...found.values()].filter(Boolean)
   if(depth===1&&pending){
    const {name,start:at}=pending
    found.set(name,found.has(name)||i-at>24*1024?null:{name,body:src.slice(at,i+1)})
    pending=null
   }
   if(depth===1)start=i+1
  }else if(plain[i]===';'&&depth===1)start=i+1
 }
 return []
}

// Common assertion and builder vocabulary carries little business meaning.
// Require an actual call or constant from the selected test, not just an
// overlapping class, variable, or a match in a comment or string literal.
const generic=/^(?:assert\w*|expect\w*|verify\w*|get|set|of|valueOf|equals|size|length|add|put|contains|build|create|copy|toString|isEqualTo|isTrue|isFalse|newBuilder|getInstance|test\w*)$/
function signals(plain){
 const direct=new Set(),calls=new Set(),constants=new Set(),asserted=new Set(),properties=new Set()
 for(const m of plain.matchAll(/\b(?:(\w+)\s*\.\s*)?([a-z_]\w*)\s*\(/g)){
  if(noise.has(m[2])||generic.test(m[2]))continue
  calls.add(m[2])
  const property=m[2].match(/^(?:get|set|has|clear|is)([A-Z]\w+)$/)?.[1]
  if(property)properties.add(property)
  if(m[1])direct.add(m[1]+'.'+m[2])
 }
 for(const m of plain.matchAll(/\b(\w+)\s*\.\s*([A-Z][A-Z_0-9]+)\b/g))constants.add(m[1]+'.'+m[2])
 for(const statement of plain.matchAll(/\b(?:assert\w*|expect|verify)\b[^;{}]{0,1400}/g)){
  for(const m of statement[0].matchAll(/\b(\w+)\s*\(/g))if(calls.has(m[1]))asserted.add(m[1])
 }
 return {direct,calls,constants,asserted,properties}
}
const overlap=(a,b)=>[...a].filter(n=>b.has(n)).length
async function counterevidence({project,baseline,state,added,original,executed,rules,testFiles,terms,read,mask,result,current}){
 const {coverage}=result
 if(!result.tests.length||!original.length||!executed.length)return
 const initial=uniquePassed(original),latest=uniquePassed(executed),fresh=new Set(added.map(x=>methodName(x.name)))
 const known=new Map()
 for(const [n,row] of latest){
  const previous=initial.get(n)
  if(!row||!previous||fresh.has(n)||row.group!==previous.group||row.name!==previous.name)continue
  known.set(n,row)
 }
 const memory=[]
 for(const rule of rules){
  if(!rule||rule.enabled===false||rule.evidenced===false||typeof rule.summary!=='string'||!Array.isArray(rule.tests)||
   rule.summary.length>200||!validOrigin(rule.summary)||unsafe(rule.summary))continue
  const tests=[...new Set(rule.tests.slice(0,20).map(methodName))].filter(n=>known.has(n))
  if(tests.length)memory.push({summary:rule.summary,tests})
 }
 const bound=new Set(memory.flatMap(r=>r.tests))
 const files=new Map(),owners=new Map(),byStem=new Map()
 for(const file of testFiles){
  const name=stem(file)
  if(!byStem.has(name))byStem.set(name,[])
  byStem.get(name).push(file)
 }
 for(const [name,row] of known){
  if(!owners.has(row.group)){
   const choices=row.group.split('.').slice(-2).flatMap(key=>byStem.get(key)||[])
   owners.set(row.group,[...new Set(choices)].filter(f=>owned(f,row)))
  }
  const matches=owners.get(row.group)
  if(matches.length!==1||!Object.hasOwn(baseline.files,matches[0]))continue
  const file=matches[0]
  const subject=stem(file).replace(/^test_|_test$|(?:Tests?|TestCase|Spec)$/g,'')
  const related=terms.has(subject)||added.some(r=>r.group===row.group)
  const priority=(bound.has(name)?8:0)+(related?4:0)+([...current.calls].some(call=>name.toLowerCase().includes(call.toLowerCase()))?2:0)
  if(!files.has(file))files.set(file,{file,related,rows:[],priority})
  const item=files.get(file)
  item.rows.push({name,row,priority})
  item.priority=Math.max(priority,item.priority)
 }
 const candidates=[]
 let budget=200
 if(files.size>20)coverage.truncated=true
 for(const {file,rows,related} of [...files.values()].sort((a,b)=>b.priority-a.priority).slice(0,20)){
  const body=await read(file)
  if(!body){coverage.truncated=true;continue}
  const unchanged=baseline.files[file]===state.files[file]
  const py=file.endsWith('.py'),before=baseline.originalTests?.get(file)
  let eligible=rows
  if(!unchanged){
   // An unchanged name is insufficient. Verify an insertion-only delta
   // against the cached original text and reject every new declaration.
   if(!before)continue
   if(py){
    if(!body.src.startsWith(before+'\n')||!/^\n+(?:def test_|class Test|async def test_)/.test(body.src.slice(before.length)))continue
   }else{
    const inserted=javaInsertions(before,body.src.trimEnd())
    if(!inserted)continue
    eligible=rows.filter(({name})=>!inserted.some(m=>m.name===name))
   }
  }
  const names=new Map(eligible.map(x=>[x.name,x.row.group]))
  const cases=unchanged&&!py?legacyCases(file,body,names):[]
  if(!cases.length){
   eligible.sort((a,b)=>b.priority-a.priority)
   const count=Math.min(eligible.length,budget,80)
   if(eligible.length>count)coverage.truncated=true
   for(let i=0;i<count;i+=40){
    const tests=eligible.slice(i,Math.min(i+40,count)).map(x=>x.row)
    cases.push(...await executedMethods(project,{files:{}},{...state,files:{[file]:state.files[file]}},tests,{fields:true}))
   }
   budget-=count
  }
  for(const method of cases){
   if(!unchanged&&py&&!before.includes(method.body))continue
   const plain=lex(method.body,py)?.plain
   if(!plain||!/\b(?:assert\w*|expect|verify)\b/.test(plain))continue
   const prior=signals(plain)
   const shared=related||[...symbols(plain)].some(n=>/^[A-Z][a-z]/.test(n)&&terms.has(n)&&!['Test','Exception','Assertions','Assert'].includes(n))
   const targeted=overlap(prior.calls,current.asserted)
   const constant=overlap(prior.constants,current.constants)
   // Sharing the setup of an object is not enough to include a test of
   // another feature. Keep cross-entry evidence for a linked business rule.
   if(current.asserted.size&&!bound.has(method.name)&&!targeted&&!constant)continue
   const score=overlap(prior.direct,current.direct)*10+constant*5+
    (shared?overlap(prior.calls,current.calls)*4+overlap(prior.properties,current.properties)*5:0)
   if(!score)continue
   const item=testContext(method,mask,current)
   if(!item){coverage.truncated=true;continue}
   if(item.code.includes('\n…\n'))coverage.truncated=true
   candidates.push({item,score:score+(targeted?40:0)+(bound.has(item.name)?40:0)})
  }
 }
 candidates.sort((a,b)=>b.score-a.score||a.item.code.length-b.item.code.length)
 coverage.existingEligible=candidates.length
 const rank=new Map(candidates.map(({item,score})=>[item.name,score]))
 for(const {item} of candidates){
  if(result.existing.length>=10||size(result.existing)+size(item)+1>4300)continue
  result.existing.push(item)
 }
 const history=memory.map(r=>({...r,tests:r.tests.filter(n=>rank.has(n))})).filter(r=>r.tests.length)
 const priority=r=>Math.max(...r.tests.map(n=>rank.get(n)))
 coverage.historyEligible=history.length
 for(const entry of history.sort((a,b)=>priority(b)-priority(a))){
  if(result.history.length<20&&size(result.history)+size(entry)+1<2600)result.history.push(entry)
 }
 coverage.existingIncluded=result.existing.length
 coverage.historyIncluded=result.history.length
 if(coverage.existingEligible>coverage.existingIncluded||coverage.historyEligible>coverage.historyIncluded)coverage.truncated=true
}

export async function reviewContext({request,project,baseline,state,added,memories=[],rules=memories,executed=[],original}){
 if(!project?.worktree||typeof request?.text!=='string'||!request.text.trim()||request.text.length>=4200||!Array.isArray(added)||added.length>40||!Array.isArray(executed)||!Array.isArray(memories)||
    [baseline,state].some(s=>s?.worktree!==project.worktree||s.complete!==true||!s.snapshot||!s.files||s.confirmedVersion===false))invalid()
 if(original===undefined)original=baseline.report?.xml?(await import('./collaboration.mjs')).suiteOf(baseline).rows:[]
 if(!Array.isArray(original)||!Array.isArray(rules))invalid()
 const coverage={addedTotal:added.length,addedIncluded:0,existingEligible:0,existingIncluded:0,historyEligible:0,historyIncluded:0,truncated:false}
 const result={implementations:[],tests:[],existing:[],history:[],changed:[],coverage}
 const mask=masks()
 const paths=Object.keys(state.files).filter(eligible).sort()
 const changed=new Set(paths.filter(f=>state.files[f]!==baseline.files[f]))
 for(const f of [...changed].slice(0,24))if(size(result.changed)+leaf(f).length<1020)result.changed.push(leaf(f))
 if(result.changed.length<changed.size)coverage.truncated=true
 const loaded=new Map()
 let remaining=4*1024*1024
 async function read(file){
  if(loaded.has(file))return loaded.get(file)
  if(remaining<=0||loaded.size>=68)return null
  try{
   const bytes=await trackedBytes(project,file,state.files[file])
   remaining-=bytes.length
   const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/\r\n?/g,'\n')
   const parsed=remaining>=0&&text.length<=256*1024?lex(text,file.endsWith('.py'),mask):null
   if(parsed)parsed.src=text
   loaded.set(file,parsed)
   return parsed
  }catch{invalid()}
 }
 const latest=uniquePassed(executed)
 const passed=[...uniquePassed(added)].filter(([name,row])=>row&&(!executed.length||
  latest.get(name)?.group===row.group&&latest.get(name)?.name===row.name)).map(([,row])=>row)
 const testFiles=paths.filter(testFile)
 const files=Object.fromEntries(testFiles.map(file=>[file,state.files[file]]))
 const methods=await executedMethods(project,baseline,{...state,files},passed,{fields:true})
 const sourceFiles=paths.filter(file=>!testFile(file))
 const terms=new Set(),assertions=[]
 for(const method of methods){
  const item=testContext(method,mask)
  if(!item||size(result.tests)+size(item)>8250)continue
  result.tests.push(item)
  const py=/^\s*(async )?def\s/.test(method.body)
  const selected=lex(item.code,py)
  if(!selected)continue
  // A checked exception in the declaration does not by itself make the
  // exception class business logic exercised by the assertions.
  const plain=py?selected.plain:selected.plain.replace(/\bthrows\s+[\w.]+(?:\s*,\s*[\w.]+)*\s*(?=\{)/g,'')
  assertions.push(plain)
  for(const sym of symbols(plain))if(sym!==method.name&&!noise.has(sym))terms.add(sym)
 }
 coverage.addedIncluded=result.tests.length
 if(coverage.addedIncluded<added.length)coverage.truncated=true
 const active=passed.filter(r=>result.tests.some(t=>t.name===methodName(r.name)))
 for(const f of testFiles.filter(f=>state.files[f]!==baseline.files[f]&&active.some(r=>owned(f,r))).slice(0,16)){
  const body=await read(f)
  if(body)for(const name of imports(body.plain,terms))terms.add(name)
 }
 const currentCalls=signals(assertions.join('\n'))
 await counterevidence({project,baseline,state,added,original,executed,rules,testFiles,terms,read,mask,result,current:currentCalls})
 // A shared basename alone cannot authorize unrelated modules. Namesakes
 // outside the explicit change are ambiguous; omit them rather than sampling.
 const counts=new Map()
 for(const f of sourceFiles)counts.set(stem(f),(counts.get(stem(f))||0)+1)
 const unambiguous=f=>changed.has(f)||counts.get(stem(f))===1
 const score=f=>(changed.has(f)?100:0)+(terms.has(stem(f))?40:0)
 const targets=sourceFiles.filter(f=>unambiguous(f)&&score(f)>=40).sort((a,b)=>score(b)-score(a))
 const direct=targets.slice(0,12)
 if(direct.length<targets.length)coverage.truncated=true
 const explicit=new Set(terms),linked=new Set(),edges=new Map()
 const chosen=[]
 const append=async(file,cap)=>{
  const body=await read(file)
  if(!body){coverage.truncated=true;return}
  const code=excerpt(body,terms,cap,file.endsWith('.py'),changed.has(file),coverage,currentCalls.asserted)
  if(!code){coverage.truncated=true;return}
  const item={file:leaf(file),code}
  if(size(result)+size(item)+1>24000){coverage.truncated=true;return}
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
 const secondary=sourceFiles.filter(f=>unambiguous(f)&&!chosen.includes(f)&&linked.has(stem(f))&&
  (explicit.has(stem(f))||changed.has(f)||!/(?:Exception|Error)$/.test(stem(f))))
 const relevance=f=>score(f)+(edges.get(stem(f))||0)
 secondary.sort((a,b)=>relevance(b)-relevance(a))
 if(secondary.length>4)coverage.truncated=true
 for(const file of secondary.slice(0,4))await append(file,Math.min(3200,23800-size(result)))
 // Verify the complete worktree again. Do not dispatch a partially stale
 // bundle when an unrelated source changed while references were resolved.
 const current=await scan(project,new Map(),null,()=>{},()=>{})
 if(!current.complete||current.snapshot!==state.snapshot||Object.keys(current.files).length!==Object.keys(state.files).length||
    Object.entries(current.files).some(([k,v])=>state.files[k]!==v)||size(result)>24000)invalid()
 return result
}
