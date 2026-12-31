// The model never supplies a Java file, a statement or a command. Rebuild
// expressions from a closed grammar, checked public symbols and bounded scalar
// literals. Only the isolated runner may compile the resulting harness.
import {createHash} from 'node:crypto'
import {trackedBytes,scan} from '../tracker/project.mjs'
import {reviewFailure,writeCaseExpressions,checkedCasePlan} from './reviewer.mjs'

const reject=()=>{throw reviewFailure('safety')}
const id=/^[A-Za-z][A-Za-z0-9_]{0,63}$/
const risky=/password|secret|token|bearer|cookie|credential|(?:access|private|public|api|auth|ssh|signing|master)key|authorization|keystore|process|file|path|classloader|runtime|reflect|thread|system|environment|config|shell|command|network|socket|client|server|(?:http|jdbc|json|sql)|database|storage|binary|channel|stream|writer|reader|exec|invoke|export|import|send|delete|remove|upload|download|connectTo|prompt|ignore|instructions?|script|[a-f0-9]{24}|\d{7}/i
const name=s=>id.test(s)&&!risky.test(s.replaceAll('_',''))
const filePattern=/^src\/main\/java\/((?:[a-z][a-z\d_]*\/){1,14})([A-Z][A-Za-z0-9_]{0,63})\.java$/
const methodPattern=/^(?:of|from|at|for|by|valueOf|parse|between|get|is|has|contains|covers|includes|encloses|within|overlaps|abuts|intersects|intersection|union|span|length|size|count|to|as|plus|minus|with|without|next|previous|before|after|starts|ends|last|first|add|subtract|convert|converted|multiply|multiplied|divide|divided|negated|abs|round|rounded|compare|compareTo|matches|calculate|compute|price|total|fee|amount|rate|equals|until|duration|adjust|adjusted|discount|supports|can|validate|minValue|maxValue)(?:[A-Z][a-zA-Z\d_]*)?$/
const boxed=new Set(['Integer','Long','Short','Byte','BigDecimal'])
const scalar=new Set([...boxed,'int','long','boolean','LocalDate','LocalTime','LocalDateTime','Instant','YearMonth'])
const builtins=new Set([...scalar,'Number','double','Locale','String','CharSequence','TemporalAdjuster','Duration','Period','RoundingMode','Month','DayOfWeek','ZoneOffset'])
const qualified=t=>['int','long','double','boolean'].includes(t)?t:['String','CharSequence','Integer','Long','Short','Byte','Number'].includes(t)?'java.lang.'+t:
 t==='Locale'?'java.util.Locale':
 ['BigDecimal','RoundingMode'].includes(t)?'java.math.'+t:t==='TemporalAdjuster'?'java.time.temporal.'+t:'java.time.'+t
const javaTypes=new Map([...builtins].map(t=>[t,qualified(t)]))
const staticMethods=[
 ['LocalDate','of','int','int','int'],['LocalDate','of','int','Month','int'],
 ['LocalDate','parse','String'],['LocalTime','of','int','int'],['LocalTime','of','int','int','int'],
 ['LocalTime','parse','String'],['LocalDateTime','of','int','int','int','int','int'],
 ['LocalDateTime','of','LocalDate','LocalTime'],['LocalDateTime','parse','String'],
 ['Instant','parse','String'],['YearMonth','of','int','int'],['YearMonth','parse','String'],
 ['Period','of','int','int','int'],['Period','ofWeeks','int'],['Period','parse','String'],['Period','ofDays','int'],['Period','ofMonths','int'],['Period','ofYears','int'],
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
 Locale:['US','UK','CHINA','GERMANY','FRANCE','JAPAN'],
 RoundingMode:['UP','DOWN','CEILING','FLOOR','HALF_UP','HALF_DOWN','HALF_EVEN','UNNECESSARY'],
 Month:'JANUARY FEBRUARY MARCH APRIL MAY JUNE JULY AUGUST SEPTEMBER OCTOBER NOVEMBER DECEMBER'.split(' '),
 DayOfWeek:'MONDAY TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY SUNDAY'.split(' '),
 ZoneOffset:['UTC']
}

// Match only top-level declarations in the canonical source path. Reject
// Java's pre-lexical Unicode escapes and text blocks, and remove literals
// and comments before considering brace depth, fields or declarations.
function declarations(text,owner,pkg){
 // The isolated currency mark is data, not punctuation that can alter
 // Java tokenization. All other Unicode escapes remain inadmissible.
 text=text.replace(/'\\u00a4'/ig,"'¤'")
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
 if(/公历|日历|节假|到期|补班|工作日|年|时长|小时|日期|倍率/.test(task)&&/^(?:Solar|Calendar|BusinessDay|Workday|CivilDate|Holiday|DateTime|TradingDay)$/i.test(s))n+=8
 if(/范围|区间|起始|日期|排班|相邻|重叠|窗口|期间|截止|交接/.test(task)&&/range|interval|period|schedule|window/i.test(s))n+=6
 if(/时刻|时段|小时|分钟|秒|排班|交接/.test(task)&&/time|instant|interval|duration/i.test(s))n+=4
 if(/金额|收款|入账|币种|汇率|货币|折扣|退款/.test(task)&&/money|currency|rate|amount|discount|price/i.test(s))n+=6
 if(/金额|数值|小数|录入|费用|限制|范围|精度|数量|整数|百分|比例|折扣|上限|下限/.test(task)&&/decimal|integer|number|amount|percent|currency|price|rate|range|quantity|count|numeric/i.test(s)&&!/checkdigit|identifier/i.test(s))n+=6
 if(/百分|折扣|比例/.test(task)&&/percent|rate|discount/i.test(s))n+=6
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
 // When a domain is identifiable, stay within related public types.
 // Keep factories and their declared return/argument types together.
 const related=new Set(files.filter(f=>f.rank>0).map(f=>f.owner))
 const focus=files.length>20&&api.some(m=>related.has(m.owner)&&
  (scalar.has(m.out)||types.has(m.out)&&!builtins.has(m.out)))
 for(let i=0;i<2;i++){
  for(const m of api.filter(m=>related.has(m.owner))){
   for(const t of [m.out,...m.params])if(!builtins.has(t))related.add(t)
  }
 }
 const selected=[]
 const counts=new Map()
 for(const m of api){
  if(focus&&!related.has(m.owner))continue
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
const period=s=>/^P(?=\d)(?:\d{1,3}Y)?(?:\d{1,3}M)?(?:\d{1,3}W)?(?:\d{1,3}D)?$/.test(s)
// Literal data is limited to short synthetic scalar values. Do not
// admit arbitrary format strings, expressions, paths or escape sequences.
const formattedNumber=/^[+-]?[$€£¥]?(?:\d{1,6}|\d{1,3}(?:[.,]\d{3}){1,2})(?:[.,]\d{1,6})?(?:%|[A-Za-z])?$/
// Syntax of a bounded negative fixture, not validation of actual money.
// The surrounding grammar still only admits literals, not arbitrary Java.
const malformedGrouping=s=>/^[+-]?[$€£¥]?\d{1,3},\d{1,2}\.\d{1,3}$/.test(s)&&s.replace(/\D/g,'').length<=8
function exactGrouping(text,token){
 return [...text.matchAll(/[a-zA-Z0-9_+$€£¥%.-]+(?:,\d[\d.a-zA-Z_]*)*/g)].some(m=>m[0]===token)
}
function validLiteral(s){
 if(malformedGrouping(s))return true
 if(s===''||formattedNumber.test(s)&&s.replace(/\D/g,'').length<=8)return true
 if(numberPattern.test(s)||/^[A-Z]{3}(?: -?\d{1,6}(?:\.\d{1,6})?)?$/.test(s)||time.test(s))return true
 const pair=s.split('/')
 if(pair.length>2||s.length>52)return false
 return pair.every(p=>date(p)||timestamp(p)||p.endsWith('Z')&&timestamp(p.slice(0,-1))||period(p))
}
function validScalar(s,type){
 if(typeof s!=='string'||s.length>36)return false
 if(boxed.has(type)&&['null','present'].includes(s))return true
 if(boxed.has(type)&&type!=='BigDecimal')return /^-?(?:0|[1-9]\d{0,5})$/.test(s)
 if(type==='boolean')return /^(?:true|false)$/.test(s)
 if(type==='int'||type==='long')return /^-?(?:0|[1-9]\d{0,5})$/.test(s)
 if(type==='BigDecimal')return numberPattern.test(s)
 if(type==='LocalDate'||type==='DateText')return date(s)
 if(type==='YearMonth')return date(s+'-01')
 if(type==='LocalTime')return time.test(s)
 if(type==='Instant')return s.endsWith('Z')&&timestamp(s.slice(0,-1))
 return type==='LocalDateTime'&&timestamp(s)
}
function compatible(want,have){
 return want===have||want==='long'&&have==='int'||want==='CharSequence'&&have==='String'||
  want==='double'&&['int','long','Integer','Long'].includes(have)||want==='Number'&&boxed.has(have)||
  want==='int'&&have==='Integer'||want==='Integer'&&have==='int'||want==='Long'&&have==='long'
}
// Recursive descent over calls, named constants and literals only. Never
// splice a model-supplied token into Java as a type, member or operator.
function expression(input,{types,selected}){
 if(typeof input!=='string'||input.length>900||!/^[A-Za-z0-9_ .:,()"%$€£¥+\/-]+$/.test(input))reject()
 const tokens=[]
 const lex=/\s+|"[A-Za-z0-9., :/%$€£¥+-]{0,52}"|[A-Za-z][A-Za-z0-9_]{0,63}|-?\d{1,6}\.\d{1,8}[Dd]?|-?\d{1,6}[Ll]?|[.,()]/y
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
   if(first.includes('.')){
    const v=first.replace(/[dD]$/,'')
    if(!numberPattern.test(v))reject()
    return {type:'double',code:v,atoms:[v]}
   }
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
  let type=first,code=types.get(first),isType=true,projectCalls=0,method='',atoms=[],lastArgs=[]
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
   method=call.method;lastArgs=args
   code+='.'+method+(field?'':'('+args.map(arg=>arg.code).join(', ')+')')
   atoms.push(...args.flatMap(arg=>arg.atoms))
   type=call.out
   isType=false
  }
  if(isType)reject()
  return {type,code,atoms,projectCalls,method,lastArgs}
 }
 const result=build()
 // Date-only project formatters have a bounded scalar oracle. Do not
 // generally admit free-form string results, formatting or further calls.
 if(result.type==='String'&&result.method==='toYmd'&&!result.lastArgs.length)result.type='DateText'
 if(pos!==tokens.length||!result.projectCalls||!scalar.has(result.type)&&result.type!=='DateText')reject()
 return result
}

// Establish a correspondence between a typed, literal oracle and the
// visible planned result. No expected value is computed with the project.
function countWord(word){
 const digit=s=>'零一二三四五六七八九'.indexOf(s==='两'?'二':s)
 if(word.length===1)return word==='十'?'10':String(digit(word))
 const match=word.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/)
 return match?String((match[1]?digit(match[1]):1)*10+(match[2]?digit(match[2]):0)):word
}
function normalized(text){
 return text.normalize('NFKC').replace(/负\s*(?=\d)/g,'-')
  .replace(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g,(_,y,m,d)=>y+'-'+m.padStart(2,'0')+'-'+d.padStart(2,'0'))
  .replace(/[零一二两三四五六七八九十]+(?=(?:个)?(?:天|周|月|年|人|次|元|分|日|星期|礼拜|小时|工作日|自然日|营业日|倍))/g,countWord)
}
function polarity(method,text){
 const accept='落在有效范围|在允许范围内|在有效范围内|合格|有效值|接收|可用|合法|有效|通过|成功|接受|允许|可以录入|可以入库|可入库|可录入|符合|在范围内|满足|范围之内|区间内|通过校验|可提交'
 if(['isInRange','minValue','maxValue','isValid','validate'].includes(method)){
  if(/不确定|是否|可能|不必|未必|不得不|不能不|不是不|不一定|未说明|视情况|不要求|不拒绝/.test(text))return null
  // “拒绝接受” is a single denial. Do not reinterpret a double
  // negative, a qualified statement or a second contradictory clause.
  if(/拒绝(?:接受|接收)/.test(text))return /^(?:应|应当|应该|必须|一律|系统应)?拒绝(?:接受|接收)(?:该金额|该输入|此金额|此输入)?[。！!]?$/u.test(text)?'false':null
  const negative=/不(?:应|能|该|可|予|被|得|再|在|会|允许|应当|应该){0,3}(?:合法|有效|接受|入库|录入|提交|通过|成功|允许|范围内|区间内|符合|满足|计入)|拒绝|未通过|无效|非法|超出范围|不在范围|范围外|区间外|校验失败|校验不通过|为空|返回空/.test(text)
  const positive=new RegExp(accept).test(text.replace(/不[^,，。、;；]{0,16}|未通过|无效|非法/g,''))
  if(negative&&positive)return null
  return negative?'false':positive?'true':null
 }
 const words={
  contains:'包含|包括|落在|属于|覆盖|命中|计入|纳入|在班|在岗|在内|排班日|生效|上班|值班|出勤|工作日',
  encloses:'包含|包住|覆盖',overlaps:'重叠|重合|交集|相交|冲突|重复(?:值班|排班|出勤)',
  abuts:'相邻|相接|接壤|首尾衔接|紧邻',isConnected:'连接|连通|相连|连续|连起来|连成(?:一|1)段',
  isEmpty:'空区间|为空|0天',isAfter:'之后|晚于',isBefore:'之前|早于'
 }
 if(!Object.hasOwn(words,method)||/可能|也许|不确定|是否|未必|不一定|不得不|不能不|不是不|并非不|不无|并非没有|不排除/.test(text))return null
 if(method==='contains'&&/重复|冲突|重叠/.test(text))return null
 const signs=[]
 for(const clause of text.split(/[,，、。；;！!？?]/)){
  for(const hit of clause.matchAll(new RegExp(words[method],'g'))){
   const prefix=clause.slice(0,hit.index).replace(/不同|不同行|不变|无论|无关/g,'')
   const neg=prefix.match(/不|未|无|非|否|没|排除/g)||[]
   if(neg.length>1||neg.length&&!/(?:不|未|无|非|没|排除)(?:再|属于|用|需要|需|能|得|应当|应该|应|会|可|必|予|被|作|有|是|允许|算作|算|视为|构成|存在|发生|安排|继续|正常|要求|当作|任何|互相|相互|有效|认定为|产生){0,4}$/.test(prefix))return null
   signs.push(neg.length===0)
  }
 }
 return signs.length&&signs.every(b=>b===signs[0])?String(signs[0]):null
}
function anchored(result,assertion,item){
 if(!validScalar(assertion,result.type))return false
 const text=normalized(item.expected)
 if(result.type==='boolean')return polarity(result.method,text)===assertion
 if(['null','present'].includes(assertion))return boxed.has(result.type)&&result.method==='validate'&&
  polarity(result.method,text)===(assertion==='null'?'false':'true')
 if(result.method==='validate'&&polarity(result.method,text)==='false')return false
 if(/不(?:应|等于|是|可能|超过|足|少于|低于|高于|到|会|能)|未达到|不确定|大于|小于|至少|最多|可能|至多|约为|多于|少于/.test(text))return false
 if(boxed.has(result.type)||['int','long'].includes(result.type)){
  const numbers=text.replace(/\d{4}-\d\d-\d\d/g,'').match(/-?\d+(?:\.\d+)?/g)||[]
  return numbers.length>0&&numbers.every(s=>s===assertion)
 }
 if(result.type==='LocalDate'||result.type==='DateText'){
  const matches=text.match(/\d{4}-\d\d-\d\d/g)||[]
  if(matches.length!==1||matches[0]!==assertion)return false
  if(/撤班日|结束日|到期日|截止日|终止日|退房日|离店日/.test(text)&&/Start|Begin|Inclusive/.test(result.method))return false
  if(/开始日|起始日|入住日/.test(text)&&/End|Until/.test(result.method))return false
  if(/最后(?:一|1)天|最后(?:上班|值班)日/.test(text)&&/^(?:getStart|getEnd)$/.test(result.method))return false
  return true
 }
 return text.includes(assertion)
}

// Normalize calendar periods to years, months and days, not a count of
// seconds: neither a calendar month nor a year has a fixed day count.
function periodParts(token){
 if(!period(token))return null
 const n=unit=>Number(token.match(new RegExp('(\\d+)'+unit))?.[1]||0)
 return [n('Y'),n('M'),7*n('W')+n('D')]
}
function durationMatches(text,code){
 const parts=[...code.matchAll(/\bP(?:\d+[YMWD])+(?=[/"])/g)].map(m=>periodParts(m[0]))
 for(const m of code.matchAll(/\bPeriod\.of(Days|Weeks|Months|Years)?\(([^()]*)\)/g)){
  const p=m[2].split(', ').map(Number)
  parts.push(!m[1]?p:m[1]==='Months'?[0,p[0],0]:m[1]==='Years'?[p[0],0,0]:[0,0,m[1]==='Weeks'?7*p[0]:p[0]])
 }
 if(!parts.length)return true
 if(parts.length!==1||!parts[0]?.every(n=>Number.isInteger(n)&&n>=0))return false
 const raw=text.replace(/\d{4}-\d\d-\d\d/g,' ')
 const expected=[...raw.matchAll(/P(?:\d+[YMWD])+/g)].map(m=>periodParts(m[0]))
 if(!expected.length){
  const seen=new Set(),values=[0,0,0]
  const tokens=raw.matchAll(/(\d+)\s*(?:个)?(?:自然)?(年|月|周|星期|礼拜|天|日)/g)
  for(const m of tokens){
   if(seen.has(m[2])||m[1].length>3)return false
   seen.add(m[2])
   const index=m[2]==='年'?0:m[2]==='月'?1:2
   values[index]+=Number(m[1])*(/周|星期|礼拜/.test(m[2])?7:1)
  }
  if(seen.size)expected.push(values)
 }
 return expected.length===1&&expected[0]?.every((x,i)=>x===parts[0][i])
}
// Only map explicitly named year/month/day factories. Keep the actual
// argument order, number of units and the business-day flag verifiable.
function calendarInputs(item,result,scenario){
 const code=result.code
 if(!/\.fromYmd(?:Hms)?\(/.test(code))return null
 const args=[...code.matchAll(/\.fromYmd(Hms)?\((\d{4}), (\d\d?), (\d\d?)(?:, (\d\d?), (\d\d?), (\d\d?))?\)/g)]
 if(!args.length||args.length!==(code.match(/\.fromYmd(?:Hms)?\(/g)||[]).length||args.length>2)return false
 const pad=x=>x.padStart(2,'0')
 const dates=args.map(m=>m[2]+'-'+pad(m[3])+'-'+pad(m[4]))
 const inputs=scenario.match(/\d{4}-\d\d-\d\d/g)||[]
 if(inputs.length!==dates.length||!dates.every(date))return false
 const reverse=/\.subtract(?:Minute)?\(/.test(code)&&args.length===2&&/间隔|相差|经过|时长|持续/.test(scenario)
 const reported=reverse?[...inputs].reverse():inputs
 if(!dates.every((d,i)=>d===reported[i]))return false
 const times=[...scenario.matchAll(/(\d{1,2}):(\d{2})(?::(\d{2}))?/g)].map(m=>pad(m[1])+':'+m[2]+':'+(m[3]||'00'))
 if(reverse)times.reverse()
 let ix=0
 for(const m of args){
  if(!!m[1]!==!!m[5])return false
  if(m[1]&&(Number(m[5])>23||Number(m[6])>59||Number(m[7])>59||
    times[ix++]!==[m[5],m[6],m[7]].map(pad).join(':')))return false
 }
 if(ix!==times.length)return false
 const shifts=[...code.matchAll(/\.(next(?:Hour|Month|Year)?|plusDays|minusDays)\((-?\d+)(?:, (true|false))?\)/g)]
 if(shifts.length>1)return false
 if(shifts.length){
  const [,method,count,flag]=shifts[0]
  const work=/(?:工作|营业)日/.test(scenario),ordinary=/自然日|日历日/.test(scenario)
  if(method==='next'&&(work===ordinary||work!==(flag==='true')))return false
  const unit=method==='nextHour'?'小时':method==='nextMonth'?'月':method==='nextYear'?'年':'工作日|营业日|自然日|日历日|天'
  const amounts=[...scenario.replace(/\d{4}-\d\d-\d\d/g,'').matchAll(new RegExp('(-?\\d+)\\s*(?:个)?(?:'+unit+')','g'))]
  if(amounts.length!==1||Math.abs(Number(amounts[0][1]))!==Math.abs(Number(count)))return false
  const back=/倒推|往前|向前|前推|提前|之前|回退|减去|前移|前数/.test(scenario)||Number(amounts[0][1])<0
  if(Number(count)!==0&&back!==((method==='minusDays'?-1:1)*Number(count)<0))return false
 }
 return true
}
function dateInputs(item,result,scenario){
 const exact=calendarInputs(item,result,scenario)
 if(exact!==null)return exact
 const given=scenario.match(/\d{4}-\d\d-\d\d/g)||[]
 const dates=[...result.code.matchAll(/LocalDate\.of\((\d{4}), (\d\d?), (\d\d?)\)|\d{4}-\d\d-\d\d/g)]
  .map(m=>m[1]?m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0'):m[0])
 if(!dates.length&&!given.length)return true
 if(!dates.length||!dates.every(date)||!durationMatches(scenario,result.code))return false
 const calls=result.code.replace(/java\.time\.\w+\.parse\(/g,'(')
 if(/导入|解析/.test(item.scenario)&&!calls.includes('.parse('))return false
 if(/\.ofClosed\(/.test(calls)&&!/闭区间|首尾均含|含结束日|包含结束日|结束日也(?:上班|计入)/.test(scenario))return false
 // A queried boundary can be referred to by name instead of repeating
 // a date. Never infer which endpoint was meant from the expected polarity.
 if(result.method==='contains'&&dates.length===3){
  const target=item.expected+' '+(scenario.split(/[。；,，;]|查询|判断|检查|核对/).filter(Boolean).at(-1)||'')
  const start=/开始日|首日|起始日|第一天|开始当天/.test(target)
  const end=/撤班日|撤班当|结束日|截止日|结束当天|到期当天|终止日/.test(target)
  if(start!==end&&dates[2]!==dates[start?0:1])return false
  if(given.length===2&&start!==end)given.push(dates[2])
 }
 if(given.length===3&&dates.length===4&&dates[1]===dates[2]&&/交接|接班|衔接|相邻/.test(scenario))given.splice(1,0,given[1])
 return dates.length===given.length&&dates.every((d,i)=>d===given[i])
}
function scalarInput(s){
 const currency=s.match(/[$€£¥]/)?.[0]
 return {currency,number:s.replace(/[,$€£¥%]/g,'')}
}
function scalarMatches(scenario,token){
 if(malformedGrouping(token))return exactGrouping(scenario,token)
 if(token==='')return /空字符串|空文本|空白|未填/.test(scenario)
 const {currency,number}=scalarInput(token)
 if(currency&&!scenario.includes(currency))return false
 if(!currency&&/[$€£¥]\d/.test(scenario))return false
 if(currency&&/不带(?:货币|美元|欧元|英镑)?符号|省略(?:货币|美元|欧元|英镑)?符号/.test(scenario))return false
 if(token.endsWith('%')&&!scenario.includes('%')&&!/带百分号|含百分号/.test(scenario))return false
 if(token.endsWith('%')&&/无百分号|不带百分号|没有百分号|省略百分号/.test(scenario))return false
 if(!token.endsWith('%')&&!/无百分号|不带百分号|没有百分号|省略百分号|未带百分号/.test(scenario)&&
    /[\d.]%/.test(scenario)&&!/[，,。]\s*\d+\b(?!%)/.test(scenario))return false
 const plain=scenario.replace(/[$€£¥]/g,'').replace(/(\d),(?=\d{3}(?:\D|$))/g,'$1')
 if(token.includes(',')&&!scenario.includes(token))return false
 if(/[a-z]$/i.test(number))return scenario.includes(token)
 return (plain.match(/[+-]?\d+(?:\.\d+)?/g)||[]).some(x=>Number(x)===Number(number))
}
function rangeArgs(result,scenario){
 const args=result.lastArgs
 const count=result.method==='isInRange'?3:2
 if(!args||args.length!==count)return false
 if(args.some((a,i)=>i>0&&(a.atoms.length!==1||!numberPattern.test(a.atoms[0]))))return false
 const lower=result.method==='maxValue'?null:args[1].atoms[0]
 const upper=result.method==='minValue'?null:args.at(-1).atoms[0]
 if(lower!==null&&upper!==null&&Number(lower)>Number(upper))return false
 const bounds=scenario.match(/(-?\d+(?:\.\d+)?)\s*(?:到|至|~|～|—)\s*(-?\d+(?:\.\d+)?)/)
 if(bounds&&((lower!==null&&Number(bounds[1])!==Number(lower))||(upper!==null&&Number(bounds[2])!==Number(upper))))return false
 for(const [value,pattern] of [[lower,/(?:下限|最低|最小值)(?:为|是|设为)?\s*(-?\d+(?:\.\d+)?)/],
  [upper,/(?:上限|最高|最大值)(?:为|是|设为)?\s*(-?\d+(?:\.\d+)?)/]]){
  const label=scenario.match(pattern)
  if(value!==null&&label&&Number(label[1])!==Number(value))return false
 }
 const values=scenario.replace(/(\d),(?=\d{3}\b)/g,'$1').match(/-?\d+(?:\.\d+)?/g)?.map(Number)||[]
 if(count===3&&Number(lower)===Number(upper)&&/上下限(?:相同|都|均)|上限和下限(?:相同|都|均)|最低值和最高值(?:相同|都|均)/.test(scenario))
  values.push(Number(upper))
 for(const arg of args.flatMap(a=>a.atoms)){
  const required=Number(scalarInput(arg).number),i=values.indexOf(required)
  if(i===-1)return false
  values.splice(i,1)
 }
 return true
}
function groundedInput(item,result,assertion){
 // An intentionally invalid grouping must appear verbatim in an explicit
 // format scenario and be the sole text argument of the final validator.
 const malformed=result.atoms.filter(malformedGrouping)
 if(malformed.length){
  const token=malformed[0]
  if(result.atoms.length!==1||result.lastArgs?.[0]?.code!=='"'+token+'"'||
    !/分组|千位|逗号/.test(item.scenario)||!exactGrouping(item.scenario,token)||
    !(result.method==='validate'&&assertion==='null'||result.method==='isValid'&&assertion==='false'))return false
 }

 const scenario=normalized(item.scenario).replaceAll('−','-')
 if(result.lastArgs&&['isInRange','minValue','maxValue'].includes(result.method)&&!rangeArgs(result,scenario))return false
 if(/\.validate\(|\.isValid\(/.test(result.code)&&!result.atoms.some(a=>date(a))){
  if(!result.atoms.length||!scalarMatches(scenario,result.atoms[0]))return false
  if(result.atoms.slice(1).some(a=>!numberPattern.test(a)))return false
  const regions=[['US',/美国|美式|美元|美区/],['UK',/英国|英式|英镑/],['CHINA',/中国|中式|人民币/],
   ['GERMANY',/德国|德式/],['FRANCE',/法国|法式/],['JAPAN',/日本|日式|日元/]]
  const described=regions.filter(([,re])=>re.test(item.scenario))
  if(described.length&&!described.some(([key])=>result.code.includes('java.util.Locale.'+key)))return false
  return true
 }
 if(!dateInputs(item,result,scenario))return false
 const amounts=(scenario.match(/-?\d+(?:\.\d+)?/g)||[]).map(Number)
 if(!/\d{4}-\d\d-\d\d/.test(scenario)&&result.atoms.some(a=>numberPattern.test(a)&&!amounts.includes(Number(a))))return false
 return result.atoms.length>0
}
function safeFeedback(item,result,request){
 if(result.atoms.some(malformedGrouping)&&
   (item.prior||!/(?:分组|千位|逗号)[^。；\n]{0,14}(?:不正确|有误|错误|不合法|不规范|非法|异常|不合规|不符合)[^。；\n]{0,8}(?:应当拒绝|必须拒绝|应拒绝|不接受|不得接受|不允许)/.test(request.text)||
    /[“”「」"‘’']/.test(item.scenario)))return ''

 if(!item.feedback||/冲突待定|可能|尚未|不明确|未说明|视情况|如果允许/.test(item.expected))return ''
 if(item.prior&&/改为|更改|取代|替换|不再|取消原|以本次|作废|废弃/.test(request.text))return ''
 const feedback=(item.scenario+' 预期为'+item.expected).replace(/\$(?=\d)/g,'美元')
 return feedback.length<=300?feedback:''
}
function render(rows){
 const className='IntentAcceptanceProbe'
 const lines=rows.map(({result,assertion,ignoreScale},i)=>{
  const value=boxed.has(result.type)&&['null','present'].includes(assertion)?'value == null ? "null" : "present"':
   result.type==='BigDecimal'?'value == null ? "null" : value.'+(ignoreScale?'stripTrailingZeros().':'')+'toPlainString()':'java.lang.String.valueOf(value)'
  return [
   '    try {',
   '      '+(result.type==='DateText'?'java.lang.String':qualified(result.type))+' value = '+result.code+';',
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

const expressionHash=code=>createHash('sha256').update(code).digest('hex')
function previousSet(previous,plan){
 const hashes=new Set(),covered=[]
 if(previous!=null){
  if(typeof previous.source!=='string'||previous.source.length>65536||
    !Array.isArray(previous.cases)||previous.cases.length<1||previous.cases.length>5)reject()
  const expressions=Array.from(previous.source.matchAll(/^ +[\w.]+ value = ([^;\n]+);$/gm),m=>m[1])
  if(expressions.length!==previous.cases.length)reject()
  for(const [i,row] of previous.cases.entries()){
   const index=row?.planIndex
   const token=expressionHash(expressions[i])
   if(!Number.isInteger(index)||!plan[index]||row.supplement||
     row.scenario!==plan[index].scenario||row.expected!==plan[index].expected||
     row.expressionHash!==token||hashes.has(token))reject()
   hashes.add(token);covered.push(index+1)
  }
 }
 return {hashes,covered}
}
async function generate({executable,request,plan,project,state,signal,timeoutMs=75000,previous,survivors},strengthening){
 if(!state?.complete||!state.files||state.worktree!==project?.worktree||!state.files['pom.xml']||
    !request?.text||typeof request.text!=='string'||!Array.isArray(plan))throw reviewFailure('permission')
 const input={origin:request.origin,comparison:request.comparison,text:request.text}
 const {hashes,covered}=previousSet(strengthening?previous:null,plan)
 const strength=strengthening?{covered,survivors:previous?survivors:[]}:null
 await current(project,state,signal)
 const api=await projectApi(project,state,input,signal)
 await current(project,state,signal)
 const {rows,approved,seconds}=await writeCaseExpressions({executable,request:input,plan,strength,
  signatures:api.selected.map(signature),signal,timeoutMs})
 const accepted=[]
 for(const original of approved){
  const supplied=rows.filter(r=>r?.index===original.index)
  if(supplied.length!==1||!strengthening&&Object.keys(supplied[0]).length!==3)continue
  const {expression:raw,expected:assertion,item=original,supplement=false}=supplied[0]
  if(!strengthening&&item!==original)continue
  try{
   const result=expression(raw,api)
   const fingerprint=expressionHash(result.code)
   if(hashes.has(fingerprint)||!anchored(result,assertion,item)||!groundedInput(item,result,assertion))continue
   // A new, inferred expectation illuminates a gap but cannot independently
   // authorize a change to business code. Keep the original evidence intact.
   const feedback=supplement?'':safeFeedback(item,result,input)
   // An ordinary amount comparison should not report 0.30 versus 0.3
   // as a failure. Keep scale strict when the requirement calls it out.
   const ignoreScale=result.type==='BigDecimal'&&numberPattern.test(assertion)&&
    !/精度|小数位|位小数|补零|尾零|末尾零|保留.*位/.test(input.text+item.expected)
   const target=ignoreScale?assertion.replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'').replace(/^-0$/,'0'):assertion
   accepted.push({planIndex:item.index-1,scenario:item.scenario,expected:item.expected,
    expressionHash:fingerprint,supplement,type:result.type,assertion:target,ignoreScale,feedback,result})
  }catch(error){if(error?.reviewFailure!=='safety')throw error}
 }
 // One expression is evidence for one plan item only. Identical oracles
 // keep their first plan index. Disagreement invalidates the whole group.
 const groups=new Map()
 for(const item of accepted){
  const key=item.expressionHash
  if(!groups.has(key)){groups.set(key,item);continue}
  const first=groups.get(key)
  if(first&&(first.assertion!==item.assertion||first.type!==item.type||
    first.ignoreScale!==item.ignoreScale))groups.set(key,null)
 }
 const unique=[...groups.values()].filter(Boolean)
 if(!unique.length)throw reviewFailure('ungrounded')
 return {...render(unique),cases:unique.map(({result,...row})=>row),seconds}
}
export const authorCases=input=>generate(input,false)
export const strengthenCases=input=>generate(input,true)

// A deterministic supplement is allowed only for an explicitly inclusive
// interval of integers. These are diagnostic tests, never a repair oracle.
export async function localBoundaryCases({project,state,request,plan,previous,survivors,signal}){
 const text=request?.text
 if(!text||!previous||!survivors?.length||
   !survivors.every(x=>['upper','lower','edge','logic'].includes(x.kind))||
   !/(?:上下限|上限和下限|下限和上限|两端|两头|边界).{0,10}(?:允许|包含|接受|能收|可收|可以|有效|算在内|算入)/.test(text)||
   !/(?:超出|越界|超过范围|范围外|区间外).{0,9}(?:拒绝|无效|不允许|不能|不接受|不可)/.test(text)||
   /排除|不含|不包含|不包括|例外|除非|另有|仅限|只允许|严格小于|严格大于|百分|小数|金额|折扣|比例|除外|至少满足|任选|可超出|不拒绝|不一定|未必|不允许达到|不得等于|不允许录入边界/.test(text))return null
 try{
  const {hashes}=previousSet(previous,plan)
  const approved=checkedCasePlan(request,plan)
  const expressions=Array.from(previous.source.matchAll(/^ +boolean value = ([^;\n]+);$/gm),m=>m[1])
  if(!expressions.length||expressions.length!==previous.cases.length)return null
  const matches=expressions.map(s=>s.match(/^((?:[a-z]\w*\.)+([A-Z]\w*)(\.getInstance\(\))?\.isInRange)\((-?\d{1,6}), (-?\d{1,6}), (-?\d{1,6})\)$/))
  if(matches.some(m=>!m))return null
  const [,prefix,owner,factory,,lo,hi]=matches[0],low=Number(lo),high=Number(hi)
  if(low>high||low<=-999999||high>=999999||!matches.every((m,i)=>{
   const row=previous.cases[i]
   return m[1]===prefix&&m[5]===lo&&m[6]===hi&&row.type==='boolean'&&
    row.assertion===String(Number(m[4])>=low&&Number(m[4])<=high)&&
    approved.some(p=>p.index===row.planIndex+1&&p.prior===0)
  }))return null
  const bounds=Array.from(text.matchAll(/(?<![.\d])(-?\d{1,6})\s*(?:到|至|~|～)\s*(-?\d{1,6})(?![.\d])/g))
  if(bounds.length!==1||bounds[0][1]!==lo||bounds[0][2]!==hi)return null
  await current(project,state,signal)
  const api=await projectApi(project,state,request,signal)
  await current(project,state,signal)
  const cases=[],seen=new Set()
  for(const c of survivors){
   const values=c.kind==='lower'?[low]:c.kind==='upper'?[high]:c.kind==='logic'?[high+1,low-1]:[low,high]
   for(const n of values){
    if(seen.has(n)||n<0&&low>=0)continue
    const result=expression(owner+(factory||'')+'.isInRange('+[n,low,high].join(',')+')',api)
    if(result.type!=='boolean'||result.code!==prefix+'('+[n,low,high].join(', ')+')')return null
    const fingerprint=expressionHash(result.code)
    if(hashes.has(fingerprint))continue
    const assertion=String(n>=low&&n<=high)
    const row={scenario:'约定下限为'+low+'，上限为'+high+'，录入整数'+n+'。',expected:assertion==='true'?'允许录入。':'拒绝录入。'}
    if(!anchored(result,assertion,row)||!groundedInput(row,result,assertion))return null
    cases.push({...row,result,expressionHash:fingerprint,assertion,type:'boolean',planIndex:previous.cases[0].planIndex,supplement:true,feedback:''})
    seen.add(n)
   }
  }
  if(!cases.length||cases.length>5)return null
  return {...render(cases),cases:cases.map(({result,...row})=>row),seconds:0}
 }catch{return null}
}
