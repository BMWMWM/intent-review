// Main process only. The caller never supplies a patch. A short-lived handle
// identifies one literal token change in an already tracked production file.
import {randomUUID} from 'node:crypto'
import {digest,projectRoot,scan,trackedBytes} from '../tracker/project.mjs'
import {indirectOneSided} from './path-policy.mjs'

const invalid=()=>{throw Error('变异位置与当前工程不一致。')}
const active=new Map()
const restricted=/auth|access|security|permissions?|policy|principal|account|password|secret|credential|token|cookie|privatekey|keystore|crypto|cipher|digest|hash|signatur|encryption|decrypt|random|checksum|checkdigit|creditcard|iban|sensitive|admin|login|shell|processbuilder|thread|runtime|file|https?|network|socket|javac|reflect|loader|invok|script|system|server|database|connection|unsafe|config|exec|logging|command|\d{7}|[a-f\d]{24}/i
const id=/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
const safe=s=>id.test(s)&&!restricted.test(s.replaceAll('_',''))
const allowed=f=>/^src\/main\/java\/(?:[a-z][a-z\d_]*\/){0,14}[A-Z][a-zA-Z\d_]{0,63}\.java$/.test(f)&&
 !restricted.test(f.replaceAll('_',''))&&!/\/(?:test|tests|generated|security|crypto)\//i.test(f)
const descriptions={
 lower:['下界是否包含','分别核对恰好达到下限和略小于下限的值。'],
 upper:['上界是否包含','分别核对恰好达到上限和略大于上限的值。'],
 edge:['临界值是否相等','比较恰好落在边界和相邻位置时的结果。'],
 logic:['同时满足与任一满足','分别核对只满足一项条件的输入和全部满足的输入。'],
 bool:['判断结果取反','核对满足与不满足业务条件时的结果。'],
 units:['比例换算','如业务允许，比较同一比例带单位与不带单位的非零输入。'],
 scale:['精度调整','比较小数位不足和多出一位时的结果。'],
 rounding:['舍入方向','选择需要舍入且在舍入中点两侧的正负输入。'],
 arithmetic:['增减方向','核对非零增减量、正负值和跨边界时的结果。'],
 whitespace:['首尾空白处理','只在约定明确时核对首尾空白和原值的处理。'],
 complete:['解析完整性','仅在业务有明确约定时核对数字末尾有额外字符的情况。'],
 mode:['入口选择','在业务允许的情况下，对照相同输入在两种处理方式下的结果。'],
 factor:['固定结果','核对不同业务状态对应的结果，选择其他条件相同但状态不同的输入。'],
 equal:['相等与不等','比较恰好满足条件和相邻但不满足的业务情形。'],
 divisor:['单位长度','核对接近整单位、恰好满一个单位以及跨单位的变化。']
}

// Mask literals and comments without changing UTF-16 positions. Decline
// ambiguous lexical constructs rather than attempting a Java preprocessor.
function blank(s){return s.replace(/[^\r\n]/g,' ')}
function mask(s){
 if(/"""|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cf}]|\\u+(?!00[aA]4)/u.test(s))return
 const code=s.replace(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'/g,
  hit=>hit.startsWith('"')?'~'+blank(hit.slice(1)):blank(hit))
 if(/["']|\/\*|\*\/|\\u/.test(code))return
 return code
}

function params(code,open){
 let depth=0,from=open+1
 const args=[]
 for(let i=open;i<code.length&&i-open<2048;i++){
  if(code[i]==='(')depth++
  if(code[i]===')'&&--depth===0){
   if(i>from&&code.slice(from,i).trim())args.push(code.slice(from,i).trim())
   return {args,after:i+1}
  }
  if(code[i]===','&&depth===1){
   args.push(code.slice(from,i).trim())
   if(args.length>12)return
   from=i+1
  }
 }
}

function parseClass(file,source,extended){
 const code=mask(source)
 const owner=file.slice(14,-5).replaceAll('/','.')
 const simple=owner.split('.').at(-1)
 const pkg=owner.slice(0,-simple.length)
 if(!code||(code.match(/^\s*package\s+([\w.]+)\s*;/)?.[1]||'')!==pkg.slice(0,-1))return
 let count=0,inClass=false,depth=0,from=0,current,parent
 const methods=[],imports=new Map()
 // Follow named project imports only. Loading still checks both the tracked
 // digest and the production-path guard. Wildcard imports are ambiguous.
 if(extended){
  for(const hit of code.matchAll(/^\s*import\s+((?:[a-z]\w*\.)+([A-Z]\w*))\s*;/gm)){
   if(imports.size>=64)break
   imports.set(hit[2],imports.has(hit[2])?null:hit[1])
  }
 }
 for(const {0:mark,index} of code.matchAll(/[;{}]/g)){
  if(mark==='{'){
   if(depth<2){
    const header=code.slice(from,index).replace(/@[\w.]+(?:\([^()]{0,200}\))?/g,'').trim()
    if(!depth){
     const m=header.match(/^(?:public\s+)?(?:(?:final|abstract|strictfp)\s+)*class\s+(\w+)\b(?:\s+extends\s+([\w.]+))?/)
     inClass=m?.[1]===simple
     if(inClass){
      count++
      if(m[2])parent=m[2].includes('.')?m[2]:imports.has(m[2])?imports.get(m[2]):pkg+m[2]
     }
    }else if(inClass&&header.length<640){
     const m=header.match(/^(?:(?:public|private|protected|static|strictfp|synchronized|final)\s+)*([\w.]+)\s+(\w+)\s*\(([^()]*)\)(?:\s+throws\s+[\w.,\s]+)?$/)
     if(m&&m[1]!=='void'&&safe(m[2])){
      const args=m[3].trim()?m[3].split(',').map(item=>item.trim().replace(/^final\s+/,'').split(/\s+/)):[]
      if(args.every(a=>a.length===2&&id.test(a[0])&&id.test(a[1])))current={name:m[2],type:m[1],args,start:index+1}
     }
    }
   }
   depth++
  }else if(mark==='}'){
   if(--depth<0)return
   if(depth===1&&current){
    const body=code.slice(current.start,index)
    // Avoid any loop condition, side-effecting method or nested scope.
    const loop=/\b(?:while|do)\b/.test(body)
    if((!loop||extended)&&body.length<12000&&!/\b(?:class|interface|synchronized|try|catch|finally|assert|throw|return\s+new\s+Runnable)\b|->|::|\b(?:System|ProcessBuilder|Runtime|Files|Thread)\b/.test(body)&&
       !restricted.test(body.replaceAll('processParsedValue','')))
      methods.push({...current,body,loop})
    current=null
   }
  }
  if(depth<2)from=index+1
 }
 return !depth&&count===1?{file,owner,pkg,parent,methods,imports}:null
}

const typeOf=(arg,context)=>context?.args.find(a=>a[1]===arg)?.[0]||
 (/^~/.test(arg)?'String':/^-?\d+$/.test(arg)?'int':/^-?\d+[lL]$/.test(arg)?'long':/^-?\d+\.\d+/.test(arg)?'double':
  /\.intValue\(/.test(arg)?'int':/\.doubleValue\(/.test(arg)?'double':
  arg.match(/^\(?\s*(?:new\s+)?(?:java\.\w+\.)?([A-Z]\w*)[).(]/)?.[1])
const numeric=new Set(['int','long','double','Integer','Double','Long','BigDecimal','BigInteger','Number','float','short'])
function select(chain,method,args,context,start=0){
 const types=args.map(a=>typeOf(a,context))
 let best=-Infinity,selected
 for(let i=start;i<chain.length;i++){
  for(const item of chain[i].methods){
   if(item.name!==method||item.args.length!==args.length)continue
   let score=-i
   for(const [j,[type]] of item.args.entries()){
    const actual=types[j]
    if(!actual)continue
    if(actual===type)score+=100
    else if(numeric.has(actual)&&numeric.has(type))score+=type==='Number'?20:10
    else if(type==='Object'||type==='CharSequence'&&actual==='String')score+=5
    else score-=20
   }
   if(score>best){best=score;selected={item,owner:chain[i],level:i}}
   else if(score===best)selected=null
  }
 }
 return selected
}

function sites({item,owner,depth},extended){
 const {name,body,start,type}=item
 const rows=[]
 const push=(offset,from,to,kind,priority)=>{
  const at=start+offset
  if(rows.length>=48)return
  // Optional local-only metadata for policies comparing explicit year
  // boundaries. Never infer years merely from a four-digit amount.
  let year
  if(extended&&/^(?:==|!=|<=?|>=?)$/.test(from)){
   const left=body.slice(0,offset).trimEnd(),right=body.slice(offset+from.length).trimStart()
   const n=/\b(?:year|getYear\(\))$/i.test(left)?right.match(/^([1-9]\d{3})\b(?!\.)/)?.[1]:
    /^(?:year\b|(?:\w+\.)?getYear\(\))/i.test(right)?left.match(/(?:^|[\s(])([1-9]\d{3})$/)?.[1]:null
   if(n)year=Number(n)
  }
  rows.push({file:owner.file,method:name,at,from,to,kind,depth,priority:priority-depth*3,...(year?{year}:{})})
 }
 // Only inspect simple statements. For loops may contain useful logic
 // afterwards, but mutating their header/body risks nontermination.
 // Methods with while/do loops are never themselves mutated except for
 // a separate, side-effect-free early dispatch preceding any other code.
 // Never touch the loop predicate, its counter or statements in its body.
 if(extended){
  const early=body.match(/^\s*if\s*\(\s*!(\w+)\s*\)\s*\{?\s*return\s+\w+\s*\([\w,\s]*\)\s*;/)
  if(early&&item.args.some(([t,n])=>t==='boolean'&&n===early[1]))
   push(early[0].indexOf('!'),'!','!!','mode',97)
 }
 if(item.loop)return rows
 let clean=body
 if(/\bfor\s*\(/.test(body)){
  if(!/\bfor\s*\([^(){}]*(?:\([^(){}]*\)[^(){}]*)*\)\s*\{/.test(body))return []
  clean=body.replace(/\bfor\s*\([^{}]*\)\s*\{(?:[^{}]|\{[^{}]*\})*\}/g,blank)
  if(/\bfor\s*\(/.test(clean))return []
 }
 for(const hit of clean.matchAll(/[^;{}]+/g)){
  const s=hit[0],offset=hit.index
  if(s.length>600||/\b(?:throw|assert|new\s+\w+Exception|synchronized)\b|\[|\+\+|--/.test(s))continue
  // Decline ternaries that only select a formatting prefix in delegates.
  if(extended&&depth>0&&type==='String'&&/\?\s*~\s*:\s*~/.test(s))continue
  const add=(m,to,k,score)=>push(offset+m.index,m[0],to,k,score)
  if(extended){
   // Numeric local assignments and returns, not array indices, member
   // writes, chained calls, increments or embedded literals in arguments.
   if(!body.includes('[')&&/^\s*(?:final\s+)?(?:int|long)\s+\w+\s*=\s*\w+\s+[+-]\s+\w+\s*$/.test(s)){
    const op=s.match(/[+-]/)
    add(op,op[0]==='+'?'-':'+','arithmetic',78)
   }
   if(/^(?:\s*(?:final\s+)?(?:int|long)\s+)?\s*\w+\s*(?:\+|-)?=\s*[\w.() +-]*(?:[%*/]\s*\d{1,5}[\w() *]*)?\s*$/.test(s)){
    for(const m of s.matchAll(/(?<=[%*/]\s)[2-9]\b|(?<=[%*/]\s)[1-9]\d{1,4}\b/g))
     add(m,String(Number(m[0])+1),'divisor',80)
   }
   if(/^\s*if\s*\(\s*!\s*\w+\.(?:is|has|can)\w*\(\s*\)\s*\)\s*$/.test(s))
    push(offset+s.indexOf('!'),'!','!!','mode',80)
   if(/^(?:int|long)$/.test(type)){
    const fixed=s.match(/^\s*return\s+([1-9]\d{0,3})\s*$/)
    if(fixed)push(offset+s.indexOf(fixed[1]),fixed[1],String(Number(fixed[1])+1),'factor',77)
   }
   if(/\b(?:return|if)\b/.test(s)&&!/(?:\bnull\b|instanceof|[~])/.test(s)){
    for(const m of s.matchAll(/==|!=/g)){
     const before=s.slice(0,m.index),after=s.slice(m.index+2)
     if(!/(?:^|[\s(])[0-9]{1,4}\s*$/.test(before)&&!/^\s*\d{1,4}\b(?!\.)/.test(after))continue
     add(m,m[0]==='=='?'!=':'==','equal',63)
    }
   }
  }
  if(/\breturn\s+/.test(s)&&!/(?:\bnull\b|instanceof|\.length\()/.test(s)){
   for(const m of s.matchAll(/&&|\|\|/g))add(m,m[0]==='&&'?'||':'&&','logic',85)
   for(const m of s.matchAll(/(?<=\breturn\s)(?:true|false)\b/g))add(m,m[0]==='true'?'false':'true','bool',51)
  }
  if(/\b(?:return|if)\b/.test(s)&&!/[<>][A-Z]\w*>/.test(s)){
   for(const m of s.matchAll(/(?<![<>!=])(?:<=|>=|<(?![<=])|>(?![>=]))/g)){
    const before=s.slice(0,m.index),after=s.slice(m.index+m[0].length)
    if(!/[\w)]\s*$/.test(before)||!/^\s*[\w(-]/.test(after))continue
    const comparison=extended?after.trim().split(/&&|\|\||[?:]/,1)[0].slice(0,18):after.trim().slice(0,18)
    const lower=/\b(?:min|minimum|lower)\w*/i.test(comparison)||/\bminValue\s*$/.test(name)
    const upper=/\b(?:max|maximum|upper)\w*/i.test(comparison)||/\bmaxValue\s*$/.test(name)
    const k=/getIndex\s*\(\)\s*$/.test(before)?'complete':lower&&!upper?'lower':upper&&!lower?'upper':'edge'
    const direct=before.includes(':')&&before.includes('?')?23:0
    add(m,m[0].length===1?m[0]+'=':m[0][0],k,(k==='complete'?59:k==='edge'?64:89)-direct)
   }
  }
  for(const m of s.matchAll(/\b(?:HALF_UP|HALF_EVEN|HALF_DOWN|CEILING|FLOOR|UP|DOWN)\b|\bROUND_(?:UP|DOWN|HALF_UP|HALF_EVEN|HALF_DOWN|FLOOR|CEILING)\b/g)){
   if(!/(?:RoundingMode|BigDecimal)\.\s*$/.test(s.slice(0,m.index)))continue
   add(m,(m[0].startsWith('ROUND_')?'ROUND_':'')+(m[0].endsWith('HALF_UP')?'DOWN':'HALF_UP'),'rounding',81)
  }
  for(const m of s.matchAll(/(?<=\.)multiply(?=\()|(?<=\.)divide(?=\()|(?<=\.)movePoint(?:Left|Right)(?=\()/g)){
   const change={multiply:'divide',divide:'multiply',movePointLeft:'movePointRight',movePointRight:'movePointLeft'}
   add(m,change[m[0]],'units',94)
  }
  for(const m of s.matchAll(/(?<=\.)trim(?=\(\))/g))add(m,'toString','whitespace',45)
  for(const m of s.matchAll(/(?<=\.)plus(?:Days|Weeks|Months|Years)?(?=\()|(?<=\.)minus(?:Days|Weeks|Months|Years)?(?=\()/g))
   add(m,m[0].startsWith('plus')?'minus'+m[0].slice(4):'plus'+m[0].slice(5),'arithmetic',84)
  if(/\b(?:scale|digits|precision)\s*\+=/i.test(s)){
   for(const m of s.matchAll(/(?<=\+=\s)\d{1,2}\b/g))add(m,String(Number(m[0])+1),'scale',84)
  }
  if(/\breturn\b/.test(s)&&numeric.has(type)&&!/[~?]|\bnew\b|\bnull\b/.test(s)){
   for(const m of s.matchAll(/(?<=[\w)])\s+[+*/-]\s+(?=[\w(])/g)){
    const op=m[0].trim(),change={'+':'-','-':'+','/':'*','*':'/'}
    if(op==='*'&&!/^[2-9]\d*\b|^1\d+\b/.test(s.slice(m.index+m[0].length)))continue
    push(offset+m.index+m[0].indexOf(op),op,change[op],op==='*'||op==='/'?'units':'arithmetic',80)
   }
  }
 }
 return rows
}

// Trace the classes explicitly called by the generated Java program, their
// same-package parent implementations and bounded direct business delegates.
// Never enumerate an unrelated method merely because it shares a file.
async function collect(project,state,source,guard,capacity,extended){
 const probe=mask(source)
 if(!probe)return []
 const cache=new Map(),loaded=new Map(),rows=new Map(),seen=new Map()
 let budget=3*1024*1024
 async function load(owner){
  if(cache.has(owner))return cache.get(owner)
  const file='src/main/java/'+owner.replaceAll('.','/')+'.java'
  if(!allowed(file)||!Object.hasOwn(state.files,file)||cache.size>=18||budget<=0)return
  guard()
  const bytes=await trackedBytes(project,file,state.files[file],Math.min(budget,384*1024))
  guard()
  budget-=bytes.length
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
  const result=parseClass(file,text,extended)
  cache.set(owner,result)
  if(result)loaded.set(file,text)
  return result
 }
 const chains=new Map()
 async function hierarchy(owner){
  if(chains.has(owner))return chains.get(owner)
  const chain=[]
  for(let n=0;n<6&&owner;n++){
   const item=await load(owner)
   if(!item||chain.includes(item))break
   chain.push(item)
   owner=item.parent
  }
  if(chain.length)chains.set(chain[0].owner,chain)
  return chain
 }
 async function trace(chain,method,args,depth=0,caller=null,first=0){
  if(!chain.length||depth>6||!safe(method))return
  const selection=select(chain,method,args,caller,first)
  if(!selection)return
  const {owner,item,level}=selection
  const key=[chain[0].owner,owner.owner,item.start].join(':')
  // A delegate may later be called directly by a different assertion.
  // Revisit only when a shorter route improves its rank, never on cycles.
  if(seen.has(key)){
   if(!extended||seen.get(key)<=depth)return selection
  }else if(seen.size>=90)return
  seen.set(key,depth)
  for(const row of sites({...selection,depth},extended)){
   const spot=row.file+':'+row.at
   if(!rows.has(spot)||rows.get(spot).priority<row.priority)rows.set(spot,row)
  }
  for(const hit of item.body.matchAll(/\b([a-zA-Z]\w*)\s*\(/g)){
   const up=item.body.slice(0,hit.index).trimEnd()
   let target=chain,start=0
   if(up.endsWith('.')){
    const name=up.match(/\b([A-Za-z]\w*)\s*\.$/)?.[1]
    if(name==='super')start=level+1
    else if(name!=='this'){
     if(!safe(name||'')||!/^[A-Z]/.test(name))continue
     target=await hierarchy(owner.imports.has(name)?owner.imports.get(name):owner.pkg+name)
    }
   }
   if(!target.some(o=>o.methods.some(m=>m.name===hit[1])))continue
   const call=params(item.body,hit.index+hit[0].length-1)
   if(call)await trace(target,hit[1],call.args,depth+1,item,start)
  }
  return selection
 }
 let count=0
 for(const m of probe.matchAll(/\b((?:[a-z][a-z0-9_]*\.){0,14}[A-Z][a-zA-Z0-9_]*)\s*\./g)){
  if(++count>100)break
  let chain=await hierarchy(m[1]),at=m.index+m[0].length-1
  for(let n=0;chain.length&&n<10;n++){
   const sel=probe.slice(at,at+100).match(/^\.\s*([a-zA-Z]\w*)\s*\(/)
   if(!sel)break
   const call=params(probe,at+sel[0].length-1)
   if(!call)break
   const match=await trace(chain,sel[1],call.args)
   if(!match)break
   at=call.after
   if(probe[at]!=='.')break
   const output=match.item.type
   if(!chain.some(c=>c.owner===match.owner.pkg+output))
    chain=await hierarchy(match.owner.pkg+output)
  }
 }
 const list=[...rows.values()].sort((a,b)=>b.priority-a.priority)
 const best=[]
 while(best.length<capacity&&list.length){
  const rank=x=>x.priority-(best.some(b=>b.kind===x.kind)?40:0)-(best.some(b=>b.file===x.file&&b.method===x.method)?3:0)
  list.sort((a,b)=>rank(b)-rank(a))
  const row=list.shift()
  row.line=loaded.get(row.file).slice(0,row.at).split(/\r\n?|\n/).length
  best.push(row)
 }
 return best
}

const ttl=12*60*1000
const prune=()=>{for(const [id,row] of active)if(row.until<=Date.now())active.delete(id)}
export function mutationCandidates(input){
 return issue(input,3,false)
}

// A tracing batch grants inspection only. Mutation rights are assigned
// separately to up to three sites actually reached in the verified run.
export function coverageCandidates(input){
 return issue(input,24,true)
}

async function issue({project,state,source,signal,limit,dependenciesHash},capacity,tracing){
 if(limit===undefined)limit=capacity
 if(dependenciesHash!==undefined&&(typeof dependenciesHash!=='string'||!/^[a-f0-9]{64}$/.test(dependenciesHash))||
  !Number.isSafeInteger(limit)||limit<1||limit>capacity||typeof source!=='string'||Buffer.byteLength(source)>65536||
   !state?.complete||!state.files||!state.snapshot||!state.worktree||state.worktree!==project?.worktree||
   !Object.hasOwn(state.files,'pom.xml')||Object.keys(state.files).some(n=>n.endsWith('/pom.xml')))return []
 const initial={snapshot:state.snapshot,files:{...state.files},worktree:state.worktree}
 const guard=()=>{if(signal?.aborted)invalid()}
 try{
  guard()
  const live=await projectRoot(project.root)
  if(live.worktree!==initial.worktree)return []
  const rows=await collect(live,initial,source,guard,capacity,tracing)
  const fresh=await scan(live,new Map(),null,guard,()=>{})
  guard()
  if(!fresh.complete||initial.snapshot!==fresh.snapshot||Object.keys(fresh.files).length!==Object.keys(initial.files).length||
    Object.keys(initial.files).some(f=>fresh.files[f]!==initial.files[f]))return []
  prune()
  if(active.size+Math.min(limit,rows.length)>96)return []
  const batch=tracing?{program:digest(source),recorded:false,chosen:null}:null
  return rows.slice(0,limit).map(({file,method,line,kind,at,from,to,priority,year,depth})=>{
   const id=randomUUID()
   const [label,hint]=descriptions[kind]
   const candidate=Object.freeze({id,label,file:file.split('/').at(-1),method,line,hint,...(tracing?{kind,priority,depth,...(year?{year}:{})}:{})})
   active.set(id,{file,at,from,to,hash:initial.files[file],dependenciesHash,snapshot:initial.snapshot,
    worktree:initial.worktree,until:Date.now()+ttl,batch,candidate})
   return candidate
  })
 }catch{return []}
}

export function releaseMutations(candidates){
 for(const entry of candidates)active.delete(entry.id)
}

// Internal use by the JVM runner. No path or replacement is accepted here.
// The caller still has to read the target under the normal tracked-file
// protections, compile it in isolation and confirm the exact applied bytes.
function access(id,state,program){
 const data=active.get(id)
 function guard(){
  if(!data||active.get(id)!==data||data.until<=Date.now()||!state?.complete||
    data.worktree!==state.worktree||data.snapshot!==state.snapshot||state.files?.[data.file]!==data.hash)invalid()
  if(program!==undefined){
   if(!data.batch||data.batch.program!==program||data.batch.recorded)invalid()
  }else if(data.batch&&!data.batch.chosen?.has(data.candidate))invalid()
 }
 guard()
 const {file}=data
 function bind(dependenciesHash,java,stamp){
  guard()
  if(data.batch&&(typeof dependenciesHash!=='string'||!/^[a-f0-9]{64}$/.test(dependenciesHash)||!java||!stamp))invalid()
  if(data.dependenciesHash!==undefined&&data.dependenciesHash!==dependenciesHash||
    data.java!==undefined&&(data.java!==java||data.javaStamp!==stamp))invalid()
  data.dependenciesHash=dependenciesHash
  data.java=java
  data.javaStamp=stamp
 }
 return {data,file,guard,bind}
}

export function mutationFor(id,state){
 const {data,file,guard,bind}=access(id,state)
 const {hash,at,from,to}=data
 return Object.freeze({file,guard,bind,apply(bytes){
  guard()
  if(!Buffer.isBuffer(bytes)||digest(bytes)!==hash)invalid()
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)
  if(text.slice(at,at+from.length)!==from||from===to)invalid()
  const updated=Buffer.from(text.slice(0,at)+to+text.slice(at+from.length))
  if(digest(updated)===hash)invalid()
  return updated
 }})
}

// Internal use only. Neither the renderer nor caller can specify file offsets.
export function coverageSite(id,state,source){
 if(typeof source!=='string'||Buffer.byteLength(source)>65536)invalid()
 const {data,file,guard,bind}=access(id,state,digest(source))
 const {at,from,hash,candidate:{kind,method,line}}=data
 return Object.freeze({file,hash,at,from,kind,method,line,guard,bind})
}

function serials(input){
 if(!Array.isArray(input)||input.length>5)invalid()
 const values=[...new Set(input)]
 if(values.length!==input.length||values.some(i=>!Number.isInteger(i)||i<1||i>5))invalid()
 return Object.freeze(values.sort((a,b)=>a-b))
}

// Called by the sandbox runner after matching output to the uninstrumented
// passing program. Bind each normalized row to its original candidate.
// A copied, edited or replayed profile cannot grant mutation rights.
export function recordCoverage(ids,state,source,profiles){
 if(!Array.isArray(ids)||!ids.length||ids.length>24||!Array.isArray(profiles)||profiles.length>ids.length||
    typeof source!=='string'||Buffer.byteLength(source)>65536)invalid()
 const program=digest(source),byId=new Map()
 let first
 for(const id of ids){
  const {data}=access(id,state,program)
  first??=data
  if(byId.has(id)||!data.java||!data.javaStamp||!data.dependenciesHash||
     data.batch!==first.batch||data.java!==first.java||data.javaStamp!==first.javaStamp||
     data.dependenciesHash!==first.dependenciesHash)invalid()
  byId.set(id,data)
 }
 const seen=new Set(),result=[]
 for(const row of profiles){
  if(!row||!byId.has(row.id)||seen.has(row.id))invalid()
  seen.add(row.id)
  const hits=serials(row.hits),yes=serials(row.yes),no=serials(row.no)
  if([...yes,...no].some(i=>!hits.includes(i))||
     (yes.length||no.length)&&hits.some(i=>!yes.includes(i)&&!no.includes(i)))invalid()
  result.push(Object.freeze({id:row.id,hits,yes,no}))
 }
 for(const row of result)byId.get(row.id).profile=row
 first.batch.recorded=true
 return Object.freeze(result)
}

export function chooseCovered(candidates,profiles,limit=3){
 if(!Array.isArray(candidates)||!Array.isArray(profiles)||!Number.isInteger(limit)||limit<1||limit>3||
    candidates.length>24||profiles.length>24)return []
 const rows=new Map(),pool=[]
 let batch
 for(const row of profiles){
  const data=active.get(row?.id)
  if(!data||!data.batch||data.profile!==row||rows.has(row.id)||data.until<=Date.now())return []
  batch??=data.batch
  if(batch!==data.batch)return []
  rows.set(row.id,row)
 }
 const seen=new Set()
 for(const c of candidates){
  const data=active.get(c?.id)
  if(!data||!batch||batch!==data.batch||data.candidate!==c||seen.has(c.id)||data.until<=Date.now())return []
  seen.add(c.id)
  if(rows.get(c.id)?.hits.length&&(!batch.chosen||batch.chosen.has(c)))pool.push(c)
 }
 // Prefer conditions whose outcomes were both seen, while spreading the
 // budget over different business checks and different reached inputs.
 const chosen=[],kinds=new Set(),methods=new Set(),covered=new Set()
 function score(c){
  const {hits,yes,no}=rows.get(c.id)
  return c.priority+(c.depth===0?8:0)+(yes.length&&no.length?12:0)+hits.filter(n=>!covered.has(n)).length*2-
   (kinds.has(c.kind)?36:0)-(methods.has(c.file+':'+c.method)?4:0)
 }
 while(chosen.length<limit&&pool.length){
  // If every remaining site is delegated, the delegate may itself
  // implement the business rule. Keep its regular risk score.
  const direct=pool.some(c=>c.depth===0)
  const fallback=c=>Number(direct&&indirectOneSided(c,rows.get(c.id)))
  pool.sort((a,b)=>fallback(a)-fallback(b)||score(b)-score(a))
  const pick=pool.shift()
  chosen.push(pick)
  kinds.add(pick.kind)
  methods.add(pick.file+':'+pick.method)
  for(const n of rows.get(pick.id).hits)covered.add(n)
 }
 if(chosen.length)batch.chosen??=new Set(chosen)
 return chosen
}
