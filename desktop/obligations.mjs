// Compare explicit examples against individual assertions in executed methods.
// No source evaluation, fuzzy title matching or reliance on model summaries.
import {mask} from '../tracker/bridge.mjs'

const quoted=/「([^」\n]*)」|“([^”\n]*)”|‘([^’\n]*)’|"([^"\n]*)"|'([^'\n]*)'|\x60([^\x60\n]*)\x60/g
const mark=/\x01(\d+)\x02/g
const identity=/原样|原封不动|保持不变|维持不变|不变|保留原文|不做转换|不做替换|不作处理|不转换|不替换|unchanged/i
const relation=/(?:=>|->|→|显示|展示|输出|得到|变成|变为|替换|转换|改成|改为|渲染|还原|恢复|解码|编码|转成|转为|返回|结果|解析|解出|应该是|应为|必须是|只剩|等于|对应|成为|写成|导出|收取|应收|实收|实付|支付|优惠|减免|减|打折|\b(?:becomes?|shows?|returns?|outputs?|yields?|to)\b)/i
const negative=/不能|不得|不应|不要|不许|不可|禁止|不等于|不可以|不允许|不(?:再)?(?:输出|显示|变成|转成|返回|替换为)|别把|must not|should not/i
const decimal=/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/
const num=x=>'n:'+x.replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'')
const missingText='未找到同时核对该输入和预期的直接断言。辅助方法或动态数据需要另行核对。'

// Protect punctuation inside literal values, including embedded semicolons,
// commas and periods. Keep exact whitespace inside quoted samples.
function scenarios(text){
 const values=[]
 const encoded=text.replace(quoted,(_,a,b,c,d,e,f)=>{
  values.push(a??b??c??d??e??f)
  return '\x01'+(values.length-1)+'\x02'
 })
 const rows=[]
 function emit(part){
  const title=part.replace(mark,(_,n)=>'「'+values[n]+'」').trim()
  if(!title)return
  const spec=sample(part.trim(),values)
  rows.push({title,spec})
 }
 for(const line of encoded.split(/[。！？!?；;\r\n]+|\.(?=\s|$)/)){
  let pending=''
  for(const chunk of line.split(/(?<=[，,])/)){
   const before=pending.replace(/[，,]$/,'')
   if(sample(before,values)&&/\x01|\d/.test(chunk)){
    emit(before)
    pending=''
   }
   pending+=chunk
  }
  emit(pending)
 }
 return rows
}
const sequence=items=>'list:'+JSON.stringify(items)
function sample(part,values){
 if(!part||part.length>360||/［已遮盖］|暂时|可能|是否|例如可以考虑|还是说|[「」“”"\x60]/.test(part))return
 const matches=[...part.matchAll(mark)]
 if(matches.length>17)return
 const strings=matches.map(m=>'s:'+values[m[1]])
 if(strings.some(x=>x.length>258))return
 const op=negative.test(part)?'!=':'=='
 if(matches.length>=2){
  const split=part.slice(matches[0].index+matches[0][0].length,matches[1].index)
  if(/^(?:\s|，|,|应该?|必须|需要|要|都)*(?:拆成|拆为|拆分成|拆分为|分成|分为|分割成|分割为|分词为|切分成|切分为)(?:\s|：|:)*$/.test(split)){
   const tail=part.slice(matches[1].index)
   if(op!=='=='||!/^\x01\d+\x02(?:\s*(?:、\s*)?\x01\d+\x02)*$/.test(tail))return
   return [strings[0],op,sequence(strings.slice(1))]
  }
  if(matches.length>2)return
  const after=part.slice(matches[1].index+matches[1][0].length).trim()
  const between=part.slice(matches[0].index+matches[0][0].length,matches[1].index)
  if(!relation.test(between)||/或|任选|之一|二选一/.test(between+after))return
  if(after&&!/^(?:即可|就行|才对|这样的格式|元|[，,])$/.test(after))return
  return [strings[0],op,strings[1]]
 }
 if(matches.length===1){
  const after=part.slice(matches[0].index+matches[0][0].length)
  if(identity.test(part)&&op==='=='&&!/不再|不能|不得|不应|不必|不需要|不要|不保留|非原样|不原样|不保持/.test(part))return [strings[0],op,strings[0]]
  if(/(?:为空字符串|空串|空字符串|空文本)$/.test(after)&&relation.test(after))return [strings[0],op,'s:']
  const amount=after.match(/(?:为|是|等于|返回|输出|得到)\s*(-?\d+(?:\.\d+)?)\s*(?:元|个|条)?$/)
  if(amount&&decimal.test(amount[1]))return [strings[0],op,num(amount[1])]
  return
 }
 // Never infer a threshold's converse or equate "above" with "at".
 if(/超过|高于|低于|大于|小于|不足|以内|以上|以下|之前|之后|[<>]|不满|不到|不超过|不低于|最多|至少|至多|不多于|不少于|%/.test(part))return
 const numbers=[...part.matchAll(/-?\d+(?:\.\d+)?/g)]
 if(numbers.length!==2||!numbers.every(m=>decimal.test(m[0])))return
 const [left,right]=numbers
 if(!relation.test(part.slice(left.index+left[0].length,right.index)))return
 if(!/^(?:\s*(?:元|件|条|个|分|次|天|份|公里|小时))?\s*$/.test(part.slice(right.index+right[0].length)))return
 return [num(left[0]),op,num(right[0])]
}

// A deliberately small lexer. Ignore comments, but keep quoted strings as
// indivisible tokens so assertion-looking text cannot become executable code.
const token=/[ \t\f]+|\r\n?|\n|\/\/[^\n\r]*|\/\*[\s\S]*?\*\/|#[^\n\r]*|"(?:[^"\\\n\r]|\\.)*"|'(?:[^'\\\n\r]|\\.)*'|[A-Za-z_$][\w$]*|\d+(?:\.\d+)?[LlFfDd]?|==|!=|=>|->|./y
const isId=x=>typeof x==='string'&&/^[A-Za-z_$][\w$]*$/.test(x)
function statements(body){
 if(typeof body!=='string'||body.length>32768||/"""|'''|\\u+[\da-fA-F]{4}/.test(body))return []
 const python=/^\s*(?:async +)?def\s/.test(body)
 let depth=0,part=[],start=0
 const rows=[]
 const continuation=/[ \t\f]*\./y
 function finish(){
  if(part.length)rows.push(part)
  part=[]
 }
 while(start<body.length){
  token.lastIndex=start
  const match=token.exec(body)
  if(!match)return []
  const t=match[0]
  start=token.lastIndex
  if(t==='"'||t==="'"||t==='/'&&body[start]==='*'||python&&t.startsWith('//'))return []
  if(/^(?:[ \t\f]|\/\/|\/\*|#)/.test(t))continue
  if(t==='('||t==='[')depth++
  if(t===')'||t===']')depth--
  if(depth<0||depth>30)return []
  if(t==='\n'||t.startsWith('\r')||t===';'||t==='{'||t==='}'){
   continuation.lastIndex=start
   if(!depth&&!python&&(t==='\n'||t.startsWith('\r'))&&(part.at(-1)==='.'||continuation.test(body)))continue
   if(!depth)finish()
   else if(t==='{'||t==='}')part.push(t)
   continue
  }
  if(t==='->'&&part[0]==='def')continue
  if(['if','else','for','while','try','catch','except','return','throw','switch','lambda','->','=>','?'].includes(t))return []
  part.push(t)
 }
 finish()
 return depth?[]:rows
}
function literal(parts,locals){
 let raw
 if(parts.length===1)raw=parts[0]
 else if(parts.length===2&&parts[0]==='-')raw='-'+parts[1]
 else return
 if(raw.length>520)return
 if(isId(raw))return locals?.get(raw)
 if(decimal.test(raw.replace(/[LlFfDd]$/,'')))return {value:num(raw.replace(/[LlFfDd]$/,''))}
 if(/^["']/.test(raw)){
  const escapes={n:'\n',r:'\r',t:'\t',f:'\f',b:'\b','"':'"',"'":"'",'\\':'\\'}
  const content=raw.slice(1,-1)
  if(/\\[^nrtfb"'\\]/.test(content))return
  return {value:'s:'+content.replace(/\\(.)/g,(_,c)=>escapes[c])}
 }
}
function scalar(parts,locals){
 // Concatenating known short strings is sufficient for repeated text samples.
 // Neither arithmetic nor arbitrary method calls are constant folded.
 if(parts.length<3||parts.length>31||parts.length%2===0)return literal(parts,locals)
 let text=''
 for(let i=0;i<parts.length;i+=2){
  if(i&&parts[i-1]!=='+')return
  const value=literal([parts[i]],locals)?.value
  if(!value?.startsWith('s:'))return
  text+=value.slice(2)
  if(text.length>256)return
 }
 return {value:'s:'+text}
}
function argumentsOf(tokens){
 if(tokens.at(-1)!==')')return
 const args=[]
 let end=tokens.length-1,depth=0
 for(let i=end-1;i>=0;i--){
  const t=tokens[i]
  if(t===')'||t==='}'||t===']')depth++
  if(t==='('&&!depth){
   args.unshift(tokens.slice(i+1,end))
   return {head:tokens.slice(0,i),args}
  }
  if(t==='('||t==='{'||t==='[')depth--
  if(depth<0)return
  if(t===','&&!depth){
   if(args.length>=16)return
   args.unshift(tokens.slice(i+1,end));end=i
  }
 }
}
function resolve(parts,locals){
 const simple=scalar(parts,locals)
 if(simple)return simple
 const call=argumentsOf(parts)
 if(!call)return
 const {head,args}=call
 const method=head.at(-1)
 if(!isId(method)||/^(?:assert\w*|identity|valueOf|toString|requireNonNull|of|asList|singletonList|list|format|String|str|int|float|bool|echo)$/i.test(method))return
 // Restrict to a direct call on a name or qualified name. An argument
 // anywhere in a chained expression cannot establish the input on its own.
 if(!head.every((t,i)=>i%2?t==='.':isId(t)))return
 if(head.length>1&&locals.get(head[0]))return
 const input=scalar(args[0],locals)?.value
 if(input!==undefined)return {input}
}
// A list is a single ordered expected value. Do not join columns from
// separate assertions and do not treat the separator as the source input.
function columns(parts,kind,locals){
 let values
 if(kind==='array'&&parts.slice(0,5).join(' ')==='new String [ ] {'&&parts.at(-1)==='}')values=parts.slice(5,-1)
 if(kind==='python'&&parts[0]==='['&&parts.at(-1)===']')values=parts.slice(1,-1)
 if(kind==='list'){
  const factory=argumentsOf(parts)
  if(factory&&/^(?:java\.util\.)?(?:List\.of|Arrays\.asList)$/.test(factory.head.join(''))){
   values=parts.slice(factory.head.length+1,-1)
  }
 }
 if(!values||!values.length||values.length>32)return
 const result=[]
 for(let i=0;i<values.length;i+=2){
  if(i&&values[i-1]!==',')return
  const entry=literal([values[i]],locals)?.value
  if(!entry?.startsWith('s:'))return
  result.push(entry)
 }
 return sequence(result)
}
// Only strip explicitly recognized configuration calls. A reset, a setter
// changing the input or an arbitrary transformation breaks the evidence link.
const boolOption=/^set(?:IgnoreEmptyTokens|EmptyTokenAsNull|KeepEmpty|IgnoreEmpty|PreserveEmptyTokens|TrimTokens|Trim)$/
const charOption=/^set(?:QuoteChar|DelimiterChar|EscapeChar)$/
function constantOption(call){
 if(call.head.at(-2)!=='.'||call.args.length!==1||call.args[0].length!==1)return false
 const key=call.head.at(-1),arg=call.args[0][0]
 if(boolOption.test(key))return arg==='true'||arg==='false'
 if(!/^["']/.test(arg))return false
 const value=literal([arg])?.value
 if(charOption.test(key))return arg.startsWith("'")&&value?.length===3
 return key==='setDelimiterString'&&arg.startsWith('"')&&value?.length>2
}
function configured(parts,locals){
 // Follow one constructor or its local binding through at most six options.
 let options=0
 while(parts.length>1){
  const call=argumentsOf(parts)
  if(!call)return
  if(constantOption(call)){
   if(++options>6)return
   parts=call.head.slice(0,-2)
   continue
  }
  const type=call.head.slice(1)
  if(call.head[0]!=='new'||!isId(type.at(-1))||!type.every((t,i)=>i%2?t==='.':isId(t)))return
  if(!call.args.slice(1).every(a=>scalar(a,locals)?.value!==undefined))return
  const source=scalar(call.args[0],locals)?.value
  if(source?.startsWith('s:'))return {source,options}
  return
 }
 const obj=locals.get(parts[0])
 if(obj?.source&&options+obj.options<=6)return {source:obj.source,options:options+obj.options}
}
function listInput(parts,locals){
 const get=argumentsOf(parts)
 if(get?.args.length===1&&!get.args[0].length&&get.head.at(-2)==='.'){
  if(!/^get(?:TokenList|TokenArray|Tokens|List|Result|Fields|Columns)$/.test(get.head.at(-1)))return
  return configured(get.head.slice(0,-2),locals)?.source
 }
 return resolve(parts,locals)?.input
}
function examples(body){
 const locals=new Map(),found=new Set()
 // A mutable parser passed to another function or aliased by a new binding
 // can change its input without another assignment to the original variable.
 function invalidate(tokens){
  for(const t of tokens)if(locals.get(t)?.source)locals.delete(t)
 }
 for(const row of statements(body)){
  if(row[0]==='.'){locals.clear();continue}
  const eq=row.indexOf('=')
  if(eq>0){
   invalidate(row.slice(eq+1))
   const name=row[eq-1]
   if(isId(name)&&row.slice(0,eq).every(isId)){
    const parts=row.slice(eq+1)
    locals.set(name,configured(parts,locals)??resolve(parts,locals))
   }
   else locals.clear()
   continue
  }
  if(row.some((x,i)=>(x==='+'||x==='-')&&row[i+1]===x))locals.clear()
  if(locals.get(row[0])?.source){
   locals.set(row[0],configured(row,locals))
   continue
  }
  let a,b,op,kind
  if(row[0]==='assert'){
   const cmp=row.findIndex(t=>t==='=='||t==='!=')
   if(cmp<1)continue
   kind='python';op=row[cmp];a=row.slice(1,cmp);b=row.slice(cmp+1)
  }else{
   const call=argumentsOf(row)
   if(!call||call.args.length!==2){invalidate(row);continue}
   const head=call.head.join('')
   if(!/^(?:(?:org\.junit\.(?:jupiter\.api\.)?)?Assertions?\.|self\.)?assert(?:Not|Array)?Equals?$/.test(head)){invalidate(row);continue}
   kind=head.includes('ArrayEqual')?'array':'list'
   op=head.includes('NotEqual')?'!=':'=='
   ;[a,b]=call.args
  }
  const left=columns(a,kind,locals)
  const right=kind==='python'?columns(b,kind,locals):undefined
  if(left||right){
   const source=listInput(left?b:a,locals)
   if(source&&op==='==')found.add(JSON.stringify([source,op,left??right]))
   continue
  }
  if(kind==='array')continue
  const x=resolve(a,locals),y=resolve(b,locals)
  if(!x||!y)continue
  const input=x.input??y.input,output=x.value??y.value
  if(input!==undefined&&output!==undefined)found.add(JSON.stringify([input,op,output]))
 }
 return found
}

export function auditObligations(text,methods=[]){
 if(typeof text!=='string'||!text.trim())return []
 const clean=mask(text)
 if(text.length>4200||/[\x01\x02]/.test(clean))return [{title:'本轮需求',state:'unknown',names:[],reason:'原文过长或格式无法安全拆分，请人工核对。'}]
 const all=scenarios(clean)
 // Contradictory literals and differently scoped mappings sharing an
 // input cannot be disambiguated from literal values alone.
 const rows=all.slice(0,12)
 const conflict=([source,op,target])=>all.some(({spec})=>spec&&spec[0]===source&&
  (op===spec[1]?op==='=='&&target!==spec[2]:target===spec[2]))
 if(all.length>12)rows[11]={title:'其余 '+(all.length-11)+' 条要求'}
 const index=new Map()
 if(Array.isArray(methods))for(const m of methods.slice(0,40)){
  if(typeof m?.name!=='string'||!/^[A-Za-z_][A-Za-z0-9_]{0,95}(?:\(\))?$/.test(m.name))continue
  for(const key of examples(m.body)){
   if(!index.has(key))index.set(key,new Set())
   index.get(key).add(m.name)
  }
 }
 return rows.map(({title,spec})=>{
  if(spec&&conflict(spec))return {title,state:'unknown',names:[],reason:'同一输入存在不同预期，请核对适用条件。'}
  if(!spec)return {title,state:'unknown',names:[],reason:'缺少可直接核对的单一输入和预期，仍需人工判断。'}
  const names=[...(index.get(JSON.stringify(spec))??[])]
  return {title,state:names.length?'evidence':'missing',names,reason:names.length?'同一断言包含输入调用和对应预期，仅代表该示例。':missingText}
 })
}
