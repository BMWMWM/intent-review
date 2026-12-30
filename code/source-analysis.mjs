// Static hints only. No project imports, file access, expression evaluation
// or inference of expected results. Unknown arguments never prove a scenario.
const maxFiles=500,maxSize=256*1024,maxText=4*1024*1024,maxRules=300
const unknown=Symbol('unknown')
const note='静态分析只查找可识别的分支和直接调用样例，不能证明断言正确、测试通过或实际覆盖率。动态调用、间接调用和参数化数据可能遗漏。'
const sensitive=/(?:密码|口令|令牌|密钥|credential|password|passwd|secret|api[_-]?key|token|authorization|cookie|bearer\s|sk-[a-z0-9]{8}|https?:\/\/\S+@)/i
const isTest=p=>/(?:^|\/)(?:__tests__|tests?|specs?)\/|(?:^|\/)(?:test_.+|.+_test|.+[.-](?:test|spec)|(?:run[_-]?)?tests?|acceptance(?:[_-]?tests?)?|运行|测试|验收(?:测试)?)\.[^.]+$/i.test(p)||
  /(?:^|\/)(?:Test[A-Z]\w*|\w+Tests?|\w+Spec)\.java$/.test(p)
const opening={'(':')','[':']','{':'}'}
const word=/[\p{L}_$][\p{L}\p{N}_$]*/uy
const number=/(?:\d+(?:\.\d+)?|\.\d+)/y
const operator=/===|!==|==|!=|<=|>=|&&|\|\||=>|->|\?\.|\?\?/y

// Retain source offsets but hide strings and comments from the grammar.
// Triple-quoted strings, template bodies and common JS regex literals are opaque.
function tokenize(text,lang,state){
  const tokens=[],stack=[]
  const py=lang==='py'
  let i=0,line=1,start=0
  const next=()=>{if(text[i++]==='\n'){line++;start=i}}
  while(i<text.length){
    if(tokens.length>=50000){state.truncated=true;break}
    const ch=text[i],at=i,n=line,col=i-start
    if(/\s/.test(ch)){next();continue}
    if(py?ch==='#':text.startsWith('//',i)){
      while(i<text.length&&text[i]!=='\n')i++
      continue
    }
    if(!py&&text.startsWith('/*',i)){
      i+=2
      while(i<text.length&&!text.startsWith('*/',i))next()
      i+=2
      continue
    }
    const regex=lang==='js'&&ch==='/'&&['=','(','[',',',':','return','=>'].includes(tokens.at(-1)?.v)
    let v,type='op'
    if(regex||ch==='"'||ch==="'"||ch==='`'){
      const mark=ch!=='`'&&text.startsWith(ch.repeat(3),i)?ch.repeat(3):ch
      i+=mark.length
      const body=i
      while(i<text.length&&!text.startsWith(mark,i)){
        if(text[i]==='\\'&&i+1<text.length)next()
        next()
      }
      const closed=i<text.length
      i+=mark.length
      type='string'
      v=closed&&!regex&&mark.length===1&&ch!=='`'&&i-body<=182?text.slice(body,i-1):unknown
    }else{
      word.lastIndex=number.lastIndex=operator.lastIndex=i
      const id=word.exec(text),num=!id&&number.exec(text)
      v=(id||num||operator.exec(text))?.[0]||ch
      type=id?'id':num?'num':'op'
      i+=v.length
    }
    const token={v,type,at,end:i,line:n,col}
    if(type==='op'){
      if(Object.hasOwn(opening,v))stack.push(tokens.length)
      else if(stack.length&&opening[tokens[stack.at(-1)].v]===v){
        token.pair=stack.pop()
        tokens[token.pair].pair=tokens.length
      }
    }
    tokens.push(token)
  }
  return tokens
}
const val=(ts,i)=>ts[i]?.type==='string'?undefined:ts[i]?.v
const ident=(ts,i)=>ts[i]?.type==='id'?ts[i].v:''
function literal(parts){
  if(parts.length===2&&parts[0].v==='-'&&parts[1].type==='num')return -Number(parts[1].v)
  if(parts.length===3&&parts[1].v==='.'&&ident(parts,0)&&/^[A-Z][A-Z0-9_]*$/.test(ident(parts,2)))return parts[0].v+'.'+parts[2].v
  if(parts.length===2&&val(parts,0)==='['&&val(parts,1)===']')return []
  if(parts.length!==1)return unknown
  const {v,type}=parts[0]
  if(type==='string')return v===unknown||v.includes('\\')?unknown:v
  if(type==='num')return Number.isFinite(+v)?+v:unknown
  if(['None','null'].includes(v))return null
  if(['true','True'].includes(v))return true
  if(['false','False'].includes(v))return false
  return unknown
}
function splitArgs(ts,open){
  const end=ts[open]?.pair
  if(!end||end-open>160)return
  const args=[]
  let start=open+1
  for(let i=start;i<end;i++){
    if(ts[i].pair>i){i=ts[i].pair;continue}
    if(val(ts,i)===','){args.push(ts.slice(start,i));start=i+1}
  }
  if(start<end)args.push(ts.slice(start,end))
  if(args.length<=16)return args
}
function paramsOf(ts,open,lang){
  const args=splitArgs(ts,open)
  if(!args)return []
  const params=args.map(a=>{
    const names=a.filter(t=>t.type==='id')
    return (lang==='java'?names.at(-1):names[0])?.v||''
  })
  return lang==='py'&&['self','cls'].includes(params[0])?params.slice(1):params
}
const controls=new Set(['if','while','for','switch','catch','synchronized','try','else','return','new','assert','super'])
function declarations(doc,state){
  const {ts,lang}=doc
  const found=[],classes=[]
  for(let i=0;i<ts.length;i++){
    const name=ident(ts,i)
    if(!name)continue
    const prev=val(ts,i-1),after=val(ts,i+1)
    if(prev==='class'&&lang!=='py'){
      let j=i+1
      while(j<ts.length&&j<i+32&&val(ts,j)!=='{')j++
      if(ts[j]?.pair)classes.push({name,end:ts[j].pair})
    }
    while(classes.length&&classes.at(-1).end<i)classes.pop()
    let start,end,params
    if(lang==='py'){
      if(prev!=='def'||after!=='('||!ts[i+1].pair)continue
      let j=ts[i+1].pair+1
      while(j<ts.length&&j<ts[i+1].pair+24&&val(ts,j)!==':')j++
      if(val(ts,j)!==':')continue
      start=j+1
      const indent=ts[i-(val(ts,i-2)==='async'?2:1)].col
      end=start
      while(end<ts.length&&(ts[end].line===ts[j].line||ts[end].col>indent)){
        if(++state.steps>1200000){state.truncated=true;return found}
        end++
      }
      params=paramsOf(ts,i+1,lang)
    }else if(lang==='js'&&after==='='&&['const','let','var'].includes(prev)){
      const arg=i+(val(ts,i+2)==='async'?3:2)
      const j=val(ts,arg)==='('?ts[arg].pair:arg
      if(!j||val(ts,j+1)!=='=>')continue
      params=arg===j?[ident(ts,arg)]:paramsOf(ts,arg,lang)
      start=j+2
      if(val(ts,start)==='{'){end=ts[start].pair;start++}
      else{
        end=start
        while(end<ts.length&&ts[end].line===ts[start].line&&val(ts,end)!==';')end++
      }
    }else{
      if(after!=='('||controls.has(name)||prev==='.'||prev==='new'||!ts[i+1].pair)continue
      let j=ts[i+1].pair+1
      if([':', 'throws'].includes(val(ts,j))){
        while(j<ts.length&&j<ts[i+1].pair+24&&!['{',';','=>'].includes(val(ts,j)))j++
      }
      if(val(ts,j)!=='{'||!ts[j].pair)continue
      start=j+1;end=ts[j].pair
      params=paramsOf(ts,i+1,lang)
    }
    if(!end||end<=start)continue
    if(name.length>120||params.some(p=>p.length>120)||sensitive.test(name))continue
    found.push({file:doc.path,symbol:name,owner:classes.at(-1)?.name,lang,params,start,end,decl:i})
    if(found.length>=500){state.truncated=true;break}
  }
  return found
}

const compare=(v,op,k)=>{
  if(v===unknown)return
  if(op==='==')return v===k
  if(op==='!=')return v!==k
  if(typeof v!=='number'||typeof k!=='number')return
  return op==='<'?v<k:op==='>'?v>k:op==='<='?v<=k:v>=k
}
const flip={'<':'>','>':'<','<=':'>=','>=':'<=','==':'==','!=':'!='}
const normalize=v=>v==='==='||v==='is'?'==':v==='!=='?'!=':v
function atom(parts,params){
  let a=parts
  while(val(a,0)==='('&&val(a,a.length-1)===')')a=a.slice(1,-1)
  const neg=['!','not'].includes(val(a,0))
  if(neg)a=a.slice(1)
  let key=ident(a,0),sign='==',target=true
  const membership=val(a,1)==='in'?2:val(a,1)==='not'&&val(a,2)==='in'?3:0
  if(membership&&params.includes(key)&&['(','[','{'].includes(val(a,membership))&&
     val(a,a.length-1)===opening[val(a,membership)]){
    const values=[]
    for(let j=membership+1;j<a.length-1;j+=2){
      const value=literal([a[j]])
      if(typeof value!=='string'||values.length>=8||j+1<a.length-1&&val(a,j+1)!==',')return
      values.push(value)
    }
    if(!values.length)return
    const rows=[...new Set(values)].map(value=>({name:'指定值 '+value,value,match:v=>v===value}))
    rows.push({name:'其他取值',value:unknown,match:v=>typeof v==='string'&&!values.includes(v)})
    return {kind:'enum',key,index:params.indexOf(key),label:'枚举分支',rows,
      outcome:v=>typeof v==='string'?values.includes(v)===(membership===2):undefined}
  }
  let i=a.findIndex((_,j)=>Object.hasOwn(flip,normalize(val(a,j))))
  const length=/^(?:len|length|size)$/.test(key)&&val(a,1)==='('
  const prop=val(a,1)==='.'&&['length','size','isEmpty'].includes(val(a,2))
  if(length)key=ident(a,2)
  if(i>0){
    sign=normalize(val(a,i))
    if(val(a,i)==='is'&&val(a,i+1)==='not'){sign='!=';i++}
    target=literal(a.slice(i+1))
    if(target===unknown&&i===a.length-2&&ident(a,i+1)){
      target=literal(a.slice(0,i));key=ident(a,i+1);sign=flip[sign]
    }else if(i!==1&&!length&&!prop&&val(a,i)!=='not')return
  }else if(val(a,1)==='.'&&val(a,2)==='equals'&&a.length===6){
    target=literal(a.slice(4,5))
    if(target===unknown){target=literal(a.slice(0,1));key=ident(a,4)}
  }else if(prop&&val(a,2)==='isEmpty')target=0
  else if(a.length!==1)return
  if(!key||target===unknown||!params.includes(key))return
  const index=params.indexOf(key)
  const measure=v=>(length||prop)?(typeof v==='string'||Array.isArray(v)?v.length:unknown):v
  const outcome=v=>{
    const value=compare(measure(v),sign,target)
    return value===undefined?undefined:neg?!value:value
  }
  const item=(name,value,match=v=>v===value)=>({name,value,match})
  let rows,kind,label
  if(typeof target==='number'){
    const n=target,precision=(String(n).split('.')[1]||'').length
    if(!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER-1||precision>8)return
    const step=10**-precision
    const numbers=[+(n-step).toFixed(precision),n,+(n+step).toFixed(precision)]
    kind=(length||prop)&&n===0?'empty':'threshold'
    label=kind==='empty'?'空与非空':('临界值 '+n)
    rows=numbers.flatMap((v,j)=>{
      if((length||prop)&&v<0)return []
      const name=kind==='empty'?(v?'非空输入':'空输入'):['边界下方','等于边界','边界上方'][j]+'（'+v+'）'
      return [item(name,(length||prop)?unknown:v,x=>kind==='empty'&&v?typeof measure(x)==='number'&&measure(x)>0:measure(x)===v)]
    })
  }else if(target===null||target===''){
    kind='empty';label=target===null?'空值':'空字符串'
    rows=[item(label,target),item('非空输入',target===''?'示例':unknown,v=>v!==unknown&&v!==null&&v!=='')]
  }else if(typeof target==='boolean'){
    kind=neg&&a.length===1?'empty':'boolean';label=kind==='empty'?'空值或假值':'真假分支'
    if(kind==='empty'){
      const empty=v=>v===null||v===''||v===false||v===0||Array.isArray(v)&&!v.length
      rows=[item('空值或假值',unknown,empty),item('非空或真值',unknown,v=>v!==unknown&&!empty(v))]
    }else rows=[item('条件为真',true),item('条件为假',false)]
  }else{
    kind='enum';label='枚举值 '+target
    const symbolic=a.some((_,j)=>val(a,j)==='.')&&a.some((_,j)=>val(a,j)==='.'&&ident(a,j+1)!=='equals')
    rows=[item('命中指定值',symbolic?unknown:target,v=>v===target),
      item('其他取值',unknown,v=>typeof v==='string'&&v!==target)]
  }
  return {kind,key,index,rows,label,outcome}
}
function predicates(tokens,params){
  const chunks=[],joins=[]
  let prev=0
  for(let i=0;i<tokens.length;i++){
    const op=val(tokens,i)
    if(!['and','or','&&','||'].includes(op))continue
    chunks.push(tokens.slice(prev,i));joins.push(op);prev=i+1
  }
  chunks.push(tokens.slice(prev))
  if(chunks.length>6)return []
  const atoms=[]
  for(const chunk of chunks){
    let found=atom(chunk,params)
    if(!found&&chunk.length===5&&['<','<=','>','>='].includes(val(chunk,1))&&['<','<=','>','>='].includes(val(chunk,3))){
      atoms.push(atom(chunk.slice(0,3),params),atom(chunk.slice(2),params))
    }else atoms.push(found)
  }
  if(atoms.some(a=>!a))return []
  return atoms
}
function addRule(doc,fn,tokens,exception,state){
  if(!tokens.length||tokens.length>96)return
  const condition=doc.text.slice(tokens[0].at,tokens.at(-1).end).replace(/\s+/g,' ').trim()
  if(!condition||condition.length>220||sensitive.test(condition))return
  const atoms=predicates(tokens,fn.params)
  const combined=atoms.length>1
  const kind=exception?'exception':combined?'combined':atoms[0]?.kind
  if(!kind)return
  const scenarios=[]
  const label=atoms.map(a=>a.key+' 的'+a.label).join('、')
  const summary=exception?'核对抛出 '+exception+' 的条件和正常路径':(combined?'组合条件，分别核对 ':'核对 ')+label
  const push=(name,inputs,accept,raises=false)=>{
    const values=fn.params.map(()=>unknown)
    for(const [index,v] of inputs)values[index]=v
    const scenario={name,accept,raises}
    if(values.length&&values.every(v=>v!==unknown)){
      const render=v=>fn.lang==='py'&&v===null?'None':fn.lang==='py'&&typeof v==='boolean'?(v?'True':'False'):JSON.stringify(v)
      scenario.example=fn.symbol+'('+values.map(render).join(', ')+')'
      scenario.args=values
    }
    scenarios.push(scenario)
  }
  if(!combined){
    const a=atoms[0]
    if(a)for(const row of a.rows)push(row.name,[[a.index,row.value]],args=>row.match(args[a.index]))
  }else{
    const any=tokens.some((_,i)=>['||','or'].includes(val(tokens,i)))
    const mixed=any&&tokens.some((_,i)=>['&&','and'].includes(val(tokens,i)))
    if(!mixed&&new Set(atoms.map(a=>a.index)).size===atoms.length){
      for(let i=-1;i<atoms.length;i++){
        const desired=atoms.map((_,j)=>i===j?any:!any)
        const inputs=atoms.map((a,j)=>[a.index,a.rows.find(r=>a.outcome(r.value)===desired[j])?.value??unknown])
        const title=i<0?(any?'全部条件不成立':'全部条件成立'):
          '仅 '+atoms[i].key+(any?' 条件成立':' 条件不成立')
        push(title,inputs,args=>atoms.every((a,j)=>a.outcome(args[a.index])===desired[j]))
      }
    }
    if(scenarios.length){
      for(const a of atoms.filter(a=>a.kind==='threshold')){
        const row=a.rows.find(r=>r.name.startsWith('等于边界'))
        if(row)push(a.key+' '+row.name,[[a.index,row.value]],args=>row.match(args[a.index]))
      }
    }else{
      for(const a of atoms)for(const row of a.rows)push(a.key+' '+row.name,[[a.index,row.value]],args=>row.match(args[a.index]))
    }
  }
  if(exception){
    const a=atoms.length===1?atoms[0]:null
    for(const bad of [true,false]){
      const sample=a?.rows.find(r=>a.outcome(r.value)===bad)
      push(bad?'触发异常':'正常路径',sample?[[a.index,sample.value]]:[],
        args=>a?a.outcome(args[a.index])===bad:false,bad?exception:false)
    }
  }
  if(state.rules.length>=maxRules){state.truncated=true;return}
  const rule={file:doc.path,line:tokens[0].line,symbol:fn.symbol,params:fn.params,kind,condition,summary,scenarios}
  fn.rules.push(rule)
  state.rules.push(rule)
}
function analyzeBody(doc,fn,state){
  const {ts,lang}=doc,py=lang==='py'
  let last=-1,switchKey=''
  for(let i=fn.start;i<fn.end&&state.rules.length<maxRules;i++){
    if(++state.steps>1200000){state.truncated=true;return}
    const word=val(ts,i)
    if(['throw','raise'].includes(word)){
      if(i!==last){
        const end=i+(val(ts,i+1)==='new'?3:2)
        addRule(doc,fn,ts.slice(i,end),ident(ts,end-1)||'异常',state)
      }
      continue
    }
    if(['switch','match'].includes(word)){
      switchKey=ident(ts,i+(py?1:2))
      continue
    }
    if(word==='case'&&switchKey&&fn.params.includes(switchKey)&&literal(ts.slice(i+1,i+2))!==unknown){
      const fake=[{...ts[i],type:'id',v:switchKey},{type:'op',v:'=='},ts[i+1]]
      addRule(doc,fn,fake,'',state)
      continue
    }
    const branch=['if','elif','while','assert'].includes(word)
    const returned=word==='return'
    if(!branch&&!returned&&i!==fn.start)continue
    let start=i+(branch||returned?1:0),end=start
    if(branch&&!py&&val(ts,start)==='('&&ts[start].pair){
      end=ts[start].pair;start++
    }else{
      while(end<fn.end&&end-start<96&&![';',':','?','{','}'].includes(val(ts,end))&&
         !(py&&returned&&val(ts,end)==='if')&&!(py&&val(ts,end)==='else')&&
         (ts[end].line===ts[start].line||ts[start].pair>=end))end++
    }
    const after=end+1+(val(ts,end+1)==='{'?1:0)
    const thrown=branch&&['raise','throw'].includes(val(ts,after))&&after<fn.end
    const exc=thrown?(ident(ts,after+(val(ts,after+1)==='new'?2:1))||'异常'):''
    if(thrown)last=after
    if(branch||end-start>1||val(ts,end)==='?')addRule(doc,fn,ts.slice(start,end),exc,state)
  }
  if(state.rules.length>=maxRules)state.truncated=true
}

function imports(doc){
  const {ts,lang}=doc,names=new Map()
  const bind=(local,module,symbol)=>{
    if(!local||typeof module!=='string')return
    if(names.has(local))names.set(local,{module:'?'})
    else names.set(local,{module,symbol})
  }
  for(let i=0;i<ts.length;i++){
    if(lang==='py'&&val(ts,i)==='from'){
      let j=i+1
      while(j<i+22&&ts[j]?.line===ts[i].line&&val(ts,j)!=='import')j++
      if(val(ts,j)!=='import')continue
      const module=ident(ts,j-1)
      for(let k=j+1;k<j+80&&ts[k]?.line===ts[j].line;k++){
        if(!ident(ts,k))continue
        const orig=ident(ts,k)
        if(val(ts,k+1)==='as')k+=2
        bind(ident(ts,k),module,orig)
      }
      i=j
    }else if(lang==='py'&&val(ts,i)==='import'){
      bind(ident(ts,val(ts,i+2)==='as'?i+3:i+1),ident(ts,i+1))
    }else if(lang==='js'&&val(ts,i)==='import'){
      let j=i+1
      while(j<ts.length&&j<i+80&&val(ts,j)!=='from'&&val(ts,j)!==';')j++
      if(val(ts,j)!=='from'||ts[j+1]?.type!=='string')continue
      const module=ts[j+1].v
      for(let k=i+1;k<j;k++){
        if(!ident(ts,k)||val(ts,k)==='as')continue
        const orig=ident(ts,k)
        if(val(ts,k+1)==='as')k+=2
        bind(ident(ts,k),module,orig)
      }
    }
  }
  return names
}
function matchesModule(file,from,module){
  const stem=p=>p.replace(/\.(?:py|java|[cm]?[jt]sx?)$/i,'')
  if(module.startsWith('.')){
    const bits=from.split('/').slice(0,-1)
    for(const part of module.split('/')){
      if(part==='..')bits.pop()
      else if(part!=='.')bits.push(part)
    }
    return stem(file)===stem(bits.join('/'))
  }
  const name=stem(file)
  return name===module||name.endsWith('/'+module)
}
function expectsException(ts,index,end){
  // Require an assertion context on this call, not a throw elsewhere in the file.
  for(let j=index-1;j>=0&&j>=index-32;j--){
    const name=val(ts,j)
    if(name===';'||ts[j].line<ts[index].line-1)break
    if(!['assertRaises','assertThrows','raises'].includes(name)||val(ts,j+1)!=='(')continue
    const close=ts[j+1].pair
    const withStmt=val(ts,j-3)==='with'?j-3:j-1
    if(close>index||val(ts,close+1)===':'&&val(ts,withStmt)==='with'&&
      ts[j].line<ts[index].line&&ts[withStmt].col<ts[index].col)return ident(ts,j+2)||'*'
  }
  for(let j=end+1;j<=end+8&&ts[j]?.line===ts[index].line;j++){
    if(val(ts,j)===';')break
    if(['toThrow','toThrowError'].includes(val(ts,j)))return ident(ts,j+2)||'*'
  }
  return ''
}
function inspectCalls(doc,methods,state){
  const {ts,lang,path}=doc
  const named=imports(doc)
  const local=new Set(doc.functions.map(f=>f.symbol))
  const skip=new Uint8Array(ts.length)
  for(const fn of doc.functions){
    if(/^test/i.test(fn.symbol))continue
    if(lang==='java'){
      let j=fn.decl-1
      while(j>=0&&j>fn.decl-40&&![';', '}', '{'].includes(val(ts,j)))j--
      if(ts.slice(j+1,fn.decl).some(t=>t.type==='id'&&/^(?:Test|ParameterizedTest|RepeatedTest)$/.test(t.v)))continue
    }
    skip.fill(1,fn.start,fn.end)
  }
  for(let i=0;i<ts.length;i++){
    if(skip[i])continue
    const symbol=ident(ts,i)
    if(!symbol||val(ts,i+1)!=='('||!ts[i+1].pair)continue
    const member=val(ts,i-1)==='.'
    const receiver=member?ident(ts,i-2):''
    if((member&&!receiver)||(!member&&local.has(symbol)))continue
    const ref=named.get(member?receiver:symbol)
    const key=lang+':'+(!member&&ref?.symbol||symbol)
    const candidates=methods.get(key)
    if(!candidates)continue
    state.inspected+=candidates.length
    if(state.inspected>150000){state.truncated=true;return}
    const parts=splitArgs(ts,i+1)
    if(!parts)continue
    const args=parts.map(literal)
    const matches=candidates.filter(f=>{
      if(f.params.length!==args.length)return false
      if(ref)return matchesModule(f.file,path,ref.module)
      if(member)return f.owner?f.owner===receiver:matchesModule(f.file,path,receiver)
      return !f.owner
    })
    if(matches.length!==1)continue
    const fn=matches[0]
    const caught=expectsException(ts,i,ts[i+1].pair)
    for(const rule of fn.rules)for(const scenario of rule.scenarios){
      if(++state.inspected>150000){state.truncated=true;return}
      if(scenario.covered||!scenario.accept(args))continue
      if(scenario.raises&&caught!=='*'&&caught!==scenario.raises)continue
      scenario.covered=true
      scenario.evidence={file:path,line:ts[i].line}
    }
  }
}

export function analyzeSources(files){
  const state={rules:[],scanned:0,testFiles:0,skipped:0,truncated:false,note,inspected:0,steps:0}
  const methods=new Map(),tests=[],paths=new Set()
  let total=0,tokenCount=0
  if(!Array.isArray(files))files=[]
  for(const item of files.slice(0,maxFiles)){
    const {path,text}=item||{}
    if(typeof path!=='string'||path.length>512||!/\.(?:py|java|[cm]?[jt]sx?)$/i.test(path)||
      /[\\:\p{Cc}]|(?:^|\/)(?:\.|node_modules\/|vendor\/|dist\/|build\/|target\/)/u.test(path)||
      path.startsWith('/')||paths.has(path)||typeof text!=='string'){state.skipped++;continue}
    if(text.length>maxSize||total+text.length>maxText||tokenCount>=300000){state.skipped++;state.truncated=true;continue}
    total+=text.length
    paths.add(path)
    const lang=path.endsWith('.py')?'py':path.endsWith('.java')?'java':'js'
    const doc={path,text,lang,ts:tokenize(text,lang,state)}
    tokenCount+=doc.ts.length
    doc.functions=declarations(doc,state)
    state.scanned++
    if(isTest(path)){state.testFiles++;tests.push(doc);continue}
    for(const fn of doc.functions){
      const key=lang+':'+fn.symbol
      if(!methods.has(key))methods.set(key,[])
      methods.get(key).push(fn)
      fn.rules=[]
      analyzeBody(doc,fn,state)
    }
  }
  if(files.length>maxFiles){state.skipped+=files.length-maxFiles;state.truncated=true}
  for(const doc of tests)inspectCalls(doc,methods,state)
  for(const rule of state.rules)for(const s of rule.scenarios){
    s.covered=!!s.covered
    s.reason=s.covered?'发现对应的直接调用样例，仍需核对断言。':
      s.raises?'未找到匹配的异常断言，请核对异常输入。':'未找到明确的直接调用样例，建议补充或人工核对。'
    delete s.accept;delete s.raises
  }
  delete state.inspected;delete state.steps
  return state
}
