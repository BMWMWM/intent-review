// A default in a template is conditional on field presence. The input alone
// cannot distinguish the empty and populated branches of the same template.
import {mask} from '../tracker/bridge.mjs'

function rule(text){
 if(typeof text!=='string'||text.length>=4200||mask(text).includes('［已遮盖］'))return
 const templates=[...text.matchAll(/\$\{([a-zA-Z_]\w{0,63}):-([\p{L}\p{N}_-]{1,48})\}/gu)]
 if(templates.length!==1||text.split('${').length!==2)return
 const [[template,key,fallback]]=templates
 const parts=text.split(/[，,。；;\n]/).map(s=>s.trim()).filter(Boolean)
 const rules=[]
 for(const part of parts){
  if(part.includes(template)){
   if(/没有|缺失|清空|填了|禁止|不要|不能|不再|不用/.test(part))return
   continue
  }
  if(/^(?:现在|目前|当前).{0,30}(?:也会|却|错误地)/.test(part))continue
  if(/不|禁止|可能|除非|若非|[?？]|或者|还是|其他|别的|另一个/.test(part))return
  rules.push(part.replace(/[「」“”`"]/g,''))
 }
 if(rules.length!==3)return
 let missing=false,empty=false,provided
 for(const sentence of rules){
  const absent=sentence.match(/^(?:没有|缺少|未提供|未传入)\s*(\w+)\s*(?:字段)?(?:时)?\s*(?:就|应)?(?:显示|使用|返回)\s*([\p{L}\p{N}_-]+)$/u)
  if(absent&&absent[1]===key&&absent[2]===fallback){missing=true;continue}
  if(/^[\p{Script=Han}]{0,18}(?:清空|为空字符串|为空串|为空)(?:时)?\s*(?:就|应|仍)?(?:留空|保持为空|保持空白|显示空字符串|返回空串)$/u.test(sentence)){empty=true;continue}
  const filled=sentence.match(/^(?:填了|填入|输入|填写|提供)\s*([\p{L}\p{N}_-]{1,48}?)\s*(?:时)?(?:就|应)?(?:显示|返回)\s*([\p{L}\p{N}_-]{1,48})$/u)
  if(filled&&filled[1]===filled[2]&&filled[1]!==fallback)provided=filled[1]
 }
 if(missing&&empty&&provided)return {template,key,fallback,provided}
}

// Replace complete string tokens before looking for statements, so comments,
// text resembling assertions and punctuation inside literals have no effect.
// Reject unsupported constructs rather than evaluating Java source.
const lex=/\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\.)*"|[\w$]+|[.,;(){}@]/y
const direct=/^(?:(?:org\.junit\.(?:jupiter\.api\.)?)?Assertions?\.)?assertEquals\(#(\d+),((?:[A-Za-z_]\w*\.)*[A-Za-z_]\w*)\(#(\d+),(?:java\.util\.)?(Collections\.emptyMap|Collections\.singletonMap|Map\.of)\((?:#(\d+),#(\d+))?\)\)\)$/
function branches(body,spec){
 if(typeof body!=='string'||body.length>24576||/\\u+[\da-fA-F]{4}|"""/.test(body))return []
 let code=''
 const values=[]
 for(let pos=0;pos<body.length;){
  lex.lastIndex=pos
  const token=lex.exec(body)?.[0]
  if(!token)return []
  pos+=token.length
  if(token.startsWith('"'))code+='#'+(values.push(token.slice(1,-1))-1)
  else if(!/^\s|^\//.test(token))code+=token
 }
 const wrapped=code.match(/^(?:@(?:org\.junit\.(?:jupiter\.api\.)?)?Test)?(?:(?:public|protected|final){0,3}void\w+\(\)(?:throws[\w.,]+)?)\{([^{}]*)\}$/)
 const statements=(wrapped?.[1]??code).split(';')
 if(statements.pop()!=='')return []
 const seen=[]
 for(const statement of statements){
  const match=direct.exec(statement)
  if(!match)return []
  const [,out,call,input,factory,k,value]=match
  if(values[input]!==spec.template||/(?:^|\.)(?:assert\w*|identity|format|toString|valueOf|echo|requireNonNull)$/i.test(call))continue
  if(k===undefined){
   if(factory!=='Collections.singletonMap'&&values[out]===spec.fallback)seen.push([0,call])
  }else if(factory!=='Collections.emptyMap'&&values[k]===spec.key&&values[value]===values[out]){
   if(values[value]==='')seen.push([1,call])
   else if(values[value]===spec.provided)seen.push([2,call])
  }
 }
 return seen
}

export function defaultEvidence(text,methods=[]){
 const spec=rule(text)
 if(!spec||!Array.isArray(methods)||methods.length>40)return []
 const matched=[[],[],[]],names=new Set()
 let target
 for(const method of methods){
  if(!method||typeof method.name!=='string'||!/^[a-zA-Z_]\w{0,95}$/.test(method.name))continue
  if(names.has(method.name))return []
  names.add(method.name)
  for(const [i,call] of branches(method.body,spec)){
   if(target&&call!==target)return []
   target=call
   if(!matched[i].includes(method.name))matched[i].push(method.name)
  }
 }
 if(!matched.some(names=>names.length))return []
 const titles=['缺少字段「'+spec.key+'」时显示「'+spec.fallback+'」','字段「'+spec.key+'」主动清空时保持空串','字段「'+spec.key+'」填入「'+spec.provided+'」时显示原值']
 return matched.map((names,i)=>({title:titles[i],state:names.length?'evidence':'missing',names,
  reason:names.length?'同一断言同时核对了模板、字段状态和显示结果。':'未找到同时核对这个字段状态和显示结果的直接断言。'}))
}
