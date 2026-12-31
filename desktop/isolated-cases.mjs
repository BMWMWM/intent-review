// The model never supplies a Java file, a statement or a command. Rebuild
// expressions from a closed grammar, checked public symbols and bounded scalar
// literals. Only the isolated runner may compile the resulting harness.
import {trackedBytes,scan} from '../tracker/project.mjs'
import {reviewFailure,writeCaseExpressions} from './reviewer.mjs'

const reject=()=>{throw reviewFailure('safety')}
const id=/^[A-Za-z][A-Za-z0-9_]{0,63}$/
const risky=/password|secret|token|bearer|cookie|credential|(?:access|private|public|api|auth|ssh|signing|master)key|authorization|keystore|process|file|path|classloader|runtime|reflect|thread|system|environment|config|shell|command|network|socket|client|server|(?:http|jdbc|json|sql)|database|storage|binary|channel|stream|writer|reader|exec|invoke|export|import|send|delete|remove|upload|download|connectTo|prompt|ignore|instructions?|script|[a-f0-9]{24}|\d{7}/i
const name=s=>id.test(s)&&!risky.test(s.replaceAll('_',''))
const filePattern=/^src\/main\/java\/((?:[a-z][a-z\d_]*\/){1,14})([A-Z][A-Za-z0-9_]{0,63})\.java$/
const methodPattern=/^(?:of|from|at|for|by|valueOf|parse|between|get|is|has|contains|covers|includes|encloses|within|overlaps|abuts|intersects|intersection|union|span|length|size|count|to|as|plus|minus|with|without|next|previous|before|after|starts|ends|last|first|add|subtract|convert|converted|multiply|multiplied|divide|divided|negated|abs|round|rounded|compare|compareTo|matches|calculate|compute|price|total|fee|amount|rate|equals|until|duration|adjust|adjusted|discount|supports|can|validate)(?:[A-Z][a-zA-Z\d_]*)?$/
const scalar=new Set(['int','long','boolean','BigDecimal','LocalDate','LocalTime','LocalDateTime','Instant','YearMonth'])
const builtins=new Set([...scalar,'String','CharSequence','TemporalAdjuster','Duration','Period','RoundingMode','Month','DayOfWeek','ZoneOffset'])
const qualified=t=>['int','long','boolean'].includes(t)?t:['String','CharSequence'].includes(t)?'java.lang.'+t:
 ['BigDecimal','RoundingMode'].includes(t)?'java.math.'+t:t==='TemporalAdjuster'?'java.time.temporal.'+t:'java.time.'+t
const javaTypes=new Map([...builtins].map(t=>[t,qualified(t)]))
const staticMethods=[
 ['LocalDate','of','int','int','int'],['LocalDate','of','int','Month','int'],
 ['LocalDate','parse','String'],['LocalTime','of','int','int'],['LocalTime','of','int','int','int'],
 ['LocalTime','parse','String'],['LocalDateTime','of','int','int','int','int','int'],
 ['LocalDateTime','of','LocalDate','LocalTime'],['LocalDateTime','parse','String'],
 ['Instant','parse','String'],['YearMonth','of','int','int'],['YearMonth','parse','String'],
 ['Period','of','int','int','int'],['Period','ofDays','int'],['Period','ofMonths','int'],['Period','ofYears','int'],
 ['Duration','ofDays','long'],['Duration','ofHours','long'],['Duration','ofMinutes','long'],
 ['Duration','ofSeconds','long'],['BigDecimal','valueOf','long']
]
const values=[
 ...staticMethods.map(([owner,method,...params])=>({owner,method,params,out:owner,static:true})),
 ...['toDays','toHours','toMinutes','toSeconds','getSeconds'].map(method=>({owner:'Duration',method,params:[],out:'long'})),
 {owner:'LocalDate',method:'with',params:['TemporalAdjuster'],out:'LocalDate'},
 {owner:'LocalDateTime',method:'toInstant',params:['ZoneOffset'],out:'Instant'}
]
const constants={
 RoundingMode:['UP','DOWN','CEILING','FLOOR','HALF_UP','HALF_DOWN','HALF_EVEN','UNNECESSARY'],
 Month:'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(' '),
 DayOfWeek:'MONDAY TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY SUNDAY'.split(' '),
 ZoneOffset:['UTC']
}

// Match only top-level declarations in the canonical source path. Reject
// Java's pre-lexical Unicode escapes and text blocks, and remove literals
// and comments before considering brace depth, fields or declarations.
function declarations(text,owner,pkg){
 if(/\\u+[0-9a-f]{4}|"""|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cf}]/iu.test(text))return []
 const code=text.replace(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'/g,' ')
 if(/["']|\/\*/.test(code)||code.match(/^\s*package\s+([\w.]+)\s*;/)?.[1]!==pkg)return []
 let depth=0,start=0,inClass=false,count=0
 const api=[]
 for(const {0:mark,index} of code.matchAll(/[;{}]/g)){
  if(depth<2&&mark!=='}'){
   const header=code.slice(start,index).trim().replace(/@[A-Za-z][\w.]*(?:\([^()]{0,160}\))?\s*/g,'')
   if(!depth&&mark==='{'){
    const declared=header.match(/^public\s+(?:final\s+)?(?:class|enum)\s+(\w+)\b/)?.[1]
    inClass=declared===owner
    if(inClass)count++
   }else if(depth===1&&inClass&&header.length<640){
    if(mark===';'){
     const field=header.match(/^public\s+static\s+final\s+(\w+)\s+([A-Z][A-Z0-9_]*)\s*=/)
     if(field&&field[1]===owner&&name(field[2]))api.push({owner,method:field[2],out:owner,static:true,field:true,params:[]})
    }else{
     const m=header.match(/^public\s+(static\s+)?(?:final\s+)?(\w+)\s+(\w+)\s*\(([^()]{0,400})\)(?:\s+throws\s+[\w.,\s]+)?$/)
     if(m&&name(m[3])&&methodPattern.test(m[3])&&!/^(?:getClass|toString|hashCode|equals)$/.test(m[3])){
      const args=m[4].trim()?m[4].split(',').map(s=>s.trim().match(/^(?:final\s+)?(\w+)\s+(\w+)$/)):[]
      if(args.length<=6&&args.every(p=>p&&name(p[1])&&name(p[2])))api.push({
       owner,method:m[3],static:!!m[1],out:m[2],params:args.map(a=>a[1]),labels:args.map(a=>a[2])
      })
     }
    }
   }
  }
  if(mark==='{')depth++
  if(mark==='}'&&--depth<0)return []
  if(depth<=1)start=index+1
 }
 return !depth&&count===1?api:[]
}
const rank=(s,task)=>{
 let n=0
 if(task.includes(s))n+=8
 if(/日|周|月|年|日期|排班|门店|假期|工作日|期间|交接/.test(task)&&/date|day|week|month|year|temporal/i.test(s))n+=2
 if(/范围|区间|起始|日期|排班|相邻|重叠|窗口|期间|截止|交接/.test(task)&&/range|interval|period|schedule|window/i.test(s))n+=6
 if(/时刻|时段|小时|分钟|秒|排班|交接/.test(task)&&/time|instant|interval|duration/i.test(s))n+=4
 if(/金额|收款|入账|币种|汇率|货币|折扣|退款/.test(task)&&/money|currency|rate|amount|discount|price/i.test(s))n+=6
 return n
}
function signature(m){
 return (m.static?'static ':'')+m.out+' '+m.owner+'.'+m.method+
  (m.field?'':'('+m.params.map((t,i)=>t+' '+m.labels[i]).join(', ')+')')
}
async function projectApi(project,state,request,signal){
 if(!state?.complete||state.worktree!==project?.worktree||!state.snapshot||!state.files)reject()
 const files=Object.keys(state.files).flatMap(file=>{
  const match=file.match(filePattern)
  if(!match||!match[1].split('/').slice(0,-1).every(name)||!name(match[2])||builtins.has(match[2])||
     /^(?:java|javax|com\/sun|sun|jdk|org\/junit|org\/testng)\//.test(match[1]))return []
  return [{file,owner:match[2],pkg:match[1].slice(0,-1).replaceAll('/','.'),rank:rank(match[2],request.text)}]
 }).sort((a,b)=>b.rank-a.rank||a.file.length-b.file.length||a.file.localeCompare(b.file))
 const paths=new Map()
 for(const {owner,pkg} of files)paths.set(owner,paths.has(owner)?null:pkg)
 const types=new Map(javaTypes)
 const api=[]
 let remaining=4*1024*1024,used=0
 for(const {file,owner,pkg} of files.slice(0,80)){
  if(!paths.get(owner))continue
  if(signal?.aborted)throw reviewFailure('timeout')
  const raw=await trackedBytes(project,file,state.files[file],256*1024).catch(()=>null)
  if(!raw)continue
  if((remaining-=raw.length)<0)break
  const list=declarations(new TextDecoder('utf-8',{fatal:true}).decode(raw),owner,pkg)
  if(list.length)types.set(owner,pkg+'.'+owner)
  api.push(...list)
 }
 const selected=[]
 const counts=new Map()
 for(const m of api){
  if(!types.has(m.out)||!m.params.every(t=>types.has(t))||(counts.get(m.owner)||0)>=46)continue
  const header=signature(m)
  if(header.length>220||used+header.length+4>14400||selected.length>=214)continue
  counts.set(m.owner,(counts.get(m.owner)||0)+1)
  selected.push(m)
  used+=header.length+4
 }
 if(!selected.length)throw reviewFailure('ungrounded')
 return {types,selected}
}

const datePattern=/^\d{4}-\d{2}-\d{2}$/
const numberPattern=/^-?(?:0|[1-9]\d{0,5})(?:\.\d{1,8})?$/
function date(s){
 if(!datePattern.test(s))return false
 const d=new Date(s+'T00:00:00Z')
 return Number.isFinite(+d)&&d.toISOString().slice(0,10)===s
}
const time=/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/
const timestamp=s=>date(s.slice(0,10))&&s[10]==='T'&&time.test(s.slice(11))
const period=s=>/^P(?=\d)(?:\d{1,3}Y)?(?:\d{1,3}M)?(?:\d{1,3}D)?$/.test(s)
function validLiteral(s){
 if(numberPattern.test(s)||/^[A-Z]{3}(?: -?\d{1,6}(?:\.\d{1,6})?)?$/.test(s)||time.test(s))return true
 const pair=s.split('/')
 if(pair.length>2||s.length>52)return false
 return pair.every(p=>date(p)||timestamp(p)||p.endsWith('Z')&&timestamp(p.slice(0,-1))||period(p))
}
function validScalar(s,type){
 if(typeof s!=='string'||s.length>36)return false
 if(type==='boolean')return /^(?:true|false)$/.test(s)
 if(type==='int'||type==='long')return /^-?(?:0|[1-9]\d{0,5})$/.test(s)
 if(type==='BigDecimal')return numberPattern.test(s)
 if(type==='LocalDate')return date(s)
 if(type==='YearMonth')return date(s+'-01')
 if(type==='LocalTime')return time.test(s)
 if(type==='Instant')return s.endsWith('Z')&&timestamp(s.slice(0,-1))
 return type==='LocalDateTime'&&timestamp(s)
}
function compatible(want,have){
 return want===have||want==='long'&&have==='int'||want==='CharSequence'&&have==='String'
}
// Recursive descent over calls, named constants and literals only. Never
// splice a model-supplied token into Java as a type, member or operator.
function expression(input,{types,selected}){
 if(typeof input!=='string'||input.length>900||!/^[A-Za-z0-9_ .:,()"+\/-]+$/.test(input))reject()
 const tokens=[]
 const lex=/\s+|"[A-Za-z0-9. :/+-]{1,52}"|[A-Za-z][A-Za-z0-9_]{0,63}|-?\d{1,6}[Ll]?|[.,()]/y
 for(let i=0;i<input.length;){
  lex.lastIndex=i
  const found=lex.exec(input)
  if(!found||tokens.length>=160)reject()
  if(found[0].trim())tokens.push(found[0])
  i=lex.lastIndex
 }
 let pos=0,nodes=0
 const consume=s=>{if(tokens[pos++]!==s)reject()}
 const candidates=[...selected,...values]
 const build=(depth=0)=>{
  if(depth>8||++nodes>48)reject()
  const first=tokens[pos++]
  if(!first)reject()
  if(first[0]==='"'){
   if(!validLiteral(first.slice(1,-1)))reject()
   return {type:'String',code:first,atoms:[first.slice(1,-1)]}
  }
  if(/^-?\d/.test(first)){
   const v=first.replace(/[lL]$/,'')
   if(!/^-?(?:0|[1-9]\d{0,5})$/.test(v))reject()
   return {type:v===first?'int':'long',code:v+(v===first?'':'L'),atoms:[v]}
  }
  if(['true','false'].includes(first))return {type:'boolean',code:first,atoms:[]}
  if(first==='new'){
   consume('BigDecimal');consume('(')
   const arg=build(depth+1)
   if(arg.type!=='String'||!numberPattern.test(arg.atoms[0]))reject()
   consume(')')
   return {type:'BigDecimal',code:'new java.math.BigDecimal('+arg.code+')',atoms:arg.atoms}
  }
  if(!types.has(first)||['int','long','boolean','String','CharSequence'].includes(first))reject()
  let type=first,code=types.get(first),isType=true,projectCalls=0,method='',atoms=[]
  for(let length=0;tokens[pos]==='.';length++){
   if(length>=10)reject()
   pos++
   const key=tokens[pos++]
   if(!key||!name(key))reject()
   if(isType&&Object.hasOwn(constants,type)&&constants[type].includes(key)){
    code+='.'+key
    isType=false
    continue
   }
   const field=tokens[pos]!=='(',args=[]
   if(!field){
    consume('(')
    if(tokens[pos]!==')'){
     args.push(build(depth+1))
     while(tokens[pos]===','){pos++;args.push(build(depth+1));if(args.length>6)reject()}
    }
    consume(')')
   }
   const options=candidates.filter(m=>m.owner===type&&m.method===key&&!!m.static===isType&&!!m.field===field&&
     m.params.length===args.length&&m.params.every((want,i)=>compatible(want,args[i].type)))
   const exact=options.filter(m=>m.params.every((want,i)=>want===args[i].type))
   const choices=exact.length?exact:options
   if(choices.length!==1)reject()
   const call=choices[0]
   if(selected.includes(call)&&!field)projectCalls++
   projectCalls+=args.reduce((n,arg)=>n+(arg.projectCalls||0),0)
   method=call.method
   code+='.'+method+(field?'':'('+args.map(arg=>arg.code).join(', ')+')')
   atoms.push(...args.flatMap(arg=>arg.atoms))
   type=call.out
   isType=false
  }
  if(isType)reject()
  return {type,code,atoms,projectCalls,method}
 }
 const result=build()
 if(pos!==tokens.length||!result.projectCalls||!scalar.has(result.type))reject()
 return result
}

// Establish a correspondence between a typed, literal oracle and the
// visible planned result. No expected value is computed with the project.
function normalized(text){
 return text.normalize('NFKC').replace(/负\s*(?=\d)/g,'-')
  .replace(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})[日号]/g,(_,y,m,d)=>y+'-'+m.padStart(2,'0')+'-'+d.padStart(2,'0'))
  .replace(/([零一二两三四五六七八九十])(?=天|日|周|月|人|个|元|分|次)/g,s=>s==='两'?'2':String('零一二三四五六七八九十'.indexOf(s)))
}
function polarity(method,text){
 const words={
  contains:'包含|包括|落在|属于|覆盖|命中|计入|纳入|在班|在岗|在内|排班日|生效',
  encloses:'包含|包住|覆盖',overlaps:'重叠|重合|交集|相交|冲突',
  abuts:'相邻|相接|接壤|首尾衔接',isConnected:'连接|连通|相连|连续',
  isEmpty:'空区间|为空|零天',isAfter:'之后|晚于',isBefore:'之前|早于'
 }
 if(!Object.hasOwn(words,method))return null
 const predicate=words[method]
 const neg=/不|无|未|非|否|没|排除/
 const matches=[...text.matchAll(new RegExp('(?:'+predicate+')','g'))]
 if(!matches.length)return null
 const signs=matches.map(m=>!neg.test(text.slice(Math.max(0,m.index-7),m.index).split(/[，、。；]/).at(-1)))
 return signs.every(b=>b===signs[0])?String(signs[0]):null
}
function anchored(result,assertion,item){
 if(!validScalar(assertion,result.type))return false
 const text=normalized(item.expected)
 if(result.type==='boolean')return polarity(result.method,text)===assertion
 if(['int','long','BigDecimal'].includes(result.type)){
  const numbers=text.replace(/\d{4}-\d\d-\d\d/g,'').match(/-?\d+(?:\.\d+)?/g)||[]
  return numbers.length>0&&numbers.every(s=>s===assertion)
 }
 return text.includes(assertion)
}
function groundedInput(item,result){
 const scenario=normalized(item.scenario)
 const actualDays=[...result.code.matchAll(/LocalDate\.of\((\d{4}), (\d\d?), (\d\d?)\)/g)].map(m=>m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0'))
 actualDays.push(...result.atoms.flatMap(s=>s.match(/\d{4}-\d\d-\d\d/g)||[]))
 if(actualDays.length&&!actualDays.every(day=>scenario.includes(day)))return false
 if(/导入|解析/.test(item.scenario)&&!result.code.includes('.parse(')&&actualDays.length)return false
 const nums=scenario.replace(/一个/g,'1').replace(/([二两三四五六七八九])个/g,(_,s)=>s==='两'?'2':String('零一二三四五六七八九'.indexOf(s)))
 const amounts=(nums.match(/-?\d+(?:\.\d+)?/g)||[]).map(Number)
 if(!actualDays.length&&result.atoms.some(a=>numberPattern.test(a)&&!amounts.includes(Number(a))))return false
 // Avoid evaluating a case containing an input period the plan never
 // mentioned. Unexpected periods must not trigger
 // an automatic repair against a different business rule.
 if(/(?:Period\.|P\d+[YMD])/.test(result.code)&&!/[年月天周]|P\d+[YMD]|持续/.test(scenario))return false
 return result.atoms.length>0
}
function safeFeedback(item,result,request){
 if(!item.feedback||/冲突待定|可能|尚未|不明确|未说明|不确定|视情况|如果允许/.test(item.expected))return ''
 const scenario=normalized(item.scenario)
 const dates=[...scenario.matchAll(/\d{4}-\d\d-\d\d/g)].map(x=>x[0])
 // Only relay date calculations when every dated argument is present in
 // the input. Formatting differences do not change the date.
 const args=[...result.code.matchAll(/LocalDate\.of\((\d{4}), (\d\d?), (\d\d?)\)/g)].map(m=>m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0'))
 args.push(...result.atoms.flatMap(s=>s.match(/\d{4}-\d\d-\d\d/g)||[]))
 if(args.some(d=>!dates.includes(d))||dates.some(d=>!args.includes(d)))return ''
 if(!result.atoms.length)return ''
 // Avoid asking the coding agent to resolve an apparent conflict between
 // an older hypothesis and a newly stated change in policy.
 if(item.prior&&/改为|更改|取代|替换|不再|取消原|以本次|作废|废弃/.test(request.text))return ''
 const feedback=item.scenario+' 预期为'+item.expected
 return feedback.length<=300?feedback:''
}

function render(rows){
 const className='IntentAcceptanceProbe'
 const lines=rows.map(({result,assertion},i)=>{
  const value=result.type==='BigDecimal'?'value.toPlainString()':'java.lang.String.valueOf(value)'
  return [
   '    try {',
   '      '+qualified(result.type)+' value = '+result.code+';',
   '      String actual = '+value+';',
   '      boolean pass = "'+assertion+'".equals(actual);',
   '      System.out.println("IR1 '+i+' " + (pass ? "PASS " : "FAIL ") + actual);',
   '    } catch (Exception ex) { System.out.println("IR1 '+i+' ERROR"); }'
  ].join('\n')
 })
 return {className,source:['public final class '+className+' {','  public static void main(String[] args) {',...lines,'  }','}',''].join('\n')}
}
export function parseIsolatedOutput(stdout,cases){
 if(!Array.isArray(cases)||!cases.length||cases.length>5)return []
 const invalid=()=>cases.map(()=>({status:'error'}))
 if(typeof stdout!=='string'||stdout.length>2048)return invalid()
 const lines=stdout.replace(/\r\n/g,'\n').replace(/\n$/,'').split('\n')
 if(lines.length!==cases.length)return invalid()
 const results=[]
 for(const [i,line] of lines.entries()){
  if(line==='IR1 '+i+' ERROR'){results.push({status:'error'});continue}
  const hit=line.match(/^IR1 ([0-4]) (PASS|FAIL) (\S+)$/)
  if(!hit||Number(hit[1])!==i)return invalid()
  const {type,assertion}=cases[i],actual=hit[3]
  if(!validScalar(actual,type)||!validScalar(assertion,type)||(hit[2]==='PASS')!==(actual===assertion))return invalid()
  results.push({status:actual===assertion?'pass':'fail',actual})
 }
 return results
}

async function current(project,state,signal){
 const guard=()=>{if(signal?.aborted)throw reviewFailure('timeout')}
 guard()
 const fresh=await scan(project,new Map(),null,guard,()=>{})
 guard()
 if(!fresh.complete||fresh.snapshot!==state.snapshot||Object.keys(fresh.files).length!==Object.keys(state.files).length||
  Object.entries(fresh.files).some(([file,digest])=>state.files[file]!==digest))throw reviewFailure('permission')
}

export async function authorCases({executable,request,plan,project,state,signal,timeoutMs=75000}){
 if(!state?.complete||!state.files||state.worktree!==project?.worktree||!state.files['pom.xml']||
    !request?.text||typeof request.text!=='string')throw reviewFailure('permission')
 const input={origin:request.origin,comparison:request.comparison,text:request.text}
 await current(project,state,signal)
 const api=await projectApi(project,state,input,signal)
 await current(project,state,signal)
 const {rows,approved,seconds}=await writeCaseExpressions({executable,request:input,plan,
  signatures:api.selected.map(signature),signal,timeoutMs})
 const accepted=[]
 for(const item of approved){
  const supplied=rows.filter(r=>r?.index===item.index)
  if(supplied.length!==1||Object.keys(supplied[0]).length!==3)continue
  const {expression:raw,expected:assertion}=supplied[0]
  try{
   const result=expression(raw,api)
   if(!anchored(result,assertion,item)||!groundedInput(item,result))continue
   accepted.push({planIndex:item.index-1,scenario:item.scenario,expected:item.expected,
    type:result.type,assertion,feedback:safeFeedback(item,result,input),result})
  }catch(error){if(error?.reviewFailure!=='safety')throw error}
 }
 // Do not accept duplicate probes with conflicting or duplicated oracles.
 const unique=accepted.filter(item=>accepted.filter(v=>v.result.code===item.result.code).length===1)
 if(!unique.length)throw reviewFailure('ungrounded')
 return {...render(unique),cases:unique.map(({result,...row})=>row),seconds}
}
