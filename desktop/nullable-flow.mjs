// Conservative data-flow clue, not proof of execution or a failing assertion.
// Only follow a direct event factory -> accessor -> constructor hand-off.
import {codeOnly} from './decision-source.mjs'

const optional=/无限期|无期限|不设(?:置)?(?:期限|截止|到期|结束)|没有(?:期限|截止|到期|结束)|无(?:截止|到期|结束)日?|为空|留空|可空|未(?:设置|填写|指定|提供)|允许缺失|\b(?:nullable|optional|open[- ]ended|indefinite(?:ly)?|unset|no (?:deadline|expiry|expiration|end date)|may be null)\b/i
const nonNull=/@(?:[\w.]+\.)?(?:NonNull|NotNull)\b/
const simpleType=/^([\w.]+)\s+([a-zA-Z_]\w*)$/
const nullExpr=/^(?:null|\w+(?:\.\w+(?:\(\))?)*\.(?:getOrNull\(\)|orElse\(null\)))$/
const clean=s=>s.replace(/@[\w.]+(?:\s*\([^()]*\))?|\b(?:public|protected|private|final|static)\b/g,' ').trim()
const simple=s=>s.split('.').at(-1)
const newlines=text=>text.match(/\n/g)?.length||0

function split(text){
 if(!text.trim())return []
 if(text.length>4096||/[<>?{};\[\]]/.test(text))return
 const args=[]
 let depth=0,start=0
 for(let i=0;i<text.length;i++){
  if(text[i]==='('&&++depth>10)return
  if(text[i]===')'&&--depth<0)return
  if(!depth&&text[i]===','){
   args.push(text.slice(start,i).trim())
   start=i+1
  }
 }
 args.push(text.slice(start).trim())
 if(!depth&&args.length<=32&&!args.includes(''))return args
}
function parameter(declaration){
 const matched=simpleType.exec(clean(declaration))
 if(!matched)return
 return {type:matched[1],name:matched[2],required:nonNull.test(declaration)}
}

// Entries are collected only at the direct class level. A nested event has
// its own fields and constructor signature, never those of the enclosing type.
function classes(path,source){
 const file=path.split('/').at(-1)
 if(!/^[A-Za-z_]\w{0,95}\.java$/.test(file)||/(?:^|\/)src\/test\//.test(path))return []
 const code=codeOnly(source)
 const pkg=code.match(/\bpackage\s+([\w.]+)\s*;/)?.[1]||''
 const imports=[...code.matchAll(/\bimport\s+([\w.]+)\s*;/g)].map(m=>m[1])
 const stack=[],found=[]
 let start=0,number=1
 for(const {index:i,0:token} of code.matchAll(/[{};]/g)){
  const scope=stack.at(-1)
  const raw=code.slice(start,i)
  const at=number+newlines(raw.match(/^\s*/)[0])
  number+=newlines(raw)
  if(token==='}'){
   if(!scope)return []
   if(scope.method)scope.method.body=code.slice(scope.start,i).trim()
   stack.pop()
  }else if(!stack.length||scope.cls){
   const head=raw.trim()
   if(token==='{'){
    const decl=head.match(/\b(?:class|interface)\s+(\w+)(?:\s+(?:extends|implements)\s+[\w., <>]+)?$/)
    if(decl){
     const name=decl[1]
     const cls={file,name,imports,pkg,qualified:[scope?.cls.qualified||pkg,name].filter(Boolean).join('.'),
      value:/@(?:lombok\.)?Value\b/.test(head),all:/@(?:lombok\.)?AllArgsConstructor\b/.test(head),fields:[],methods:[]}
     stack.push({cls})
     found.push(cls)
    }else{
     const signature=scope&&clean(head).match(/^(?:[\w.]+\s+)?(\w+)\s*\(([^()]*)\)(?:\s+throws\s+[\w., ]+)?$/)
     const frame={start:i+1}
     if(signature){
      // Keep parameter annotations when considering explicit constructors.
      const rawParams=head.match(/\(([^()]*)\)(?:\s+throws\s+[\w., ]+)?$/)?.[1]
      const params=rawParams==null?null:split(rawParams)?.map(parameter)
      frame.method={name:signature[1],params:params?.every(Boolean)?params:null,line:at}
      if(scope.cls.methods.length>=256)return []
      scope.cls.methods.push(frame.method)
     }
     stack.push(frame)
    }
   }else if(scope&&head&&!/\bstatic\b/.test(head)&&(head.includes('=')||!head.endsWith(')'))){
    const cls=scope.cls
    // Lombok omits final fields with an initializer from generated constructors.
    if(!(head.includes('=')&&(cls.value||/\bfinal\b/.test(head)))){
     const field=parameter(head.split('=')[0])
     if(cls.fields.length>=64)return []
     if(field)cls.fields.push({...field,line:at})
     else cls.ambiguous=true
    }
   }
  }else if(token==='{')stack.push({})
  if(stack.length>48||found.length>128)return []
  start=i+1
 }
 return stack.length?[]:found
}

function constructor(cls,arity){
 if(!cls||cls.ambiguous||!arity)return
 const ctors=cls.methods.filter(m=>m.name===cls.name)
 const generated=(cls.all||cls.value&&!ctors.length)&&cls.fields.length===arity
 if(ctors.some(m=>!m.params))return
 const exact=ctors.filter(m=>m.params.length===arity)
 if(generated&&!exact.length)return cls.fields
 if(generated||exact.length!==1)return
 const ctor=exact[0]
 if(ctor.body.length>4096)return
 // Do not infer assignments from parameter names alone. Reject aliases,
 // fallback values, guards and calls to other constructors.
 const assignments=ctor.body.split(';').map(t=>t.replace(/\s+/g,'')).filter(Boolean)
 if(assignments.length!==arity||!ctor.params.every(p=>
   assignments.includes('this.'+p.name+'='+p.name)&&
   cls.fields.some(f=>f.name===p.name&&f.type===p.type&&(!f.required||p.required))))return
 return ctor.params.map(p=>({...p,line:ctor.line}))
}
function accepts(from,to,name){
 if(!to)return false
 if(name.includes('.'))return to.qualified===name||to.qualified===from.pkg+'.'+name
 const explicit=from.imports.filter(s=>simple(s)===name)
 return explicit.length?explicit.length===1&&explicit[0]===to.qualified:from.pkg===to.pkg
}
function direct(m){
 if(!m.params||!m.body||m.body.length>4096)return
 const call=m.body.match(/^return\s+new\s+([\w.]+)\s*\(([\s\S]*)\)\s*;$/)
 if(!call)return
 const args=split(call[2])
 if(args)return {name:call[1],args}
}

export function nullableRisks(text,files){
 if(typeof text!=='string'||text.length>4200||!optional.test(text)||!Array.isArray(files))return []
 const types=new Map()
 let budget=2*1024*1024
 for(const entry of files.slice(0,120)){
  if(!Array.isArray(entry)||typeof entry[0]!=='string'||typeof entry[1]!=='string')continue
  if((budget-=entry[1].length)<0)return []
  for(const c of classes(entry[0],entry[1]))types.set(c.name,types.has(c.name)?null:c)
 }
 const producers=new Map(),consumers=[]
 for(const c of types.values())if(c)for(const m of c.methods){
  const output=direct(m)
  if(!output)continue
  const {name,args}=output
  const target=types.get(simple(name))
  if(!accepts(c,target,name))continue
  const params=constructor(target,args.length)
  if(!params)continue
  for(const [i,p] of params.entries()){
   const expression=args[i].replace(/\s+/g,'')
   if(!p.required&&nullExpr.test(expression)){
    const getter='get'+p.name[0].toUpperCase()+p.name.slice(1)
    const explicit=target.methods.filter(method=>method.name===getter)
    if(explicit.length){
     if(explicit.length!==1||explicit[0].params?.length!==0||
        explicit[0].body.replace(/\s+/g,'')!=='returnthis.'+p.name+';')continue
    }else if(!target.value)continue
    producers.set(target.qualified+'#'+getter,p)
   }else if(p.required){
    const read=expression.match(/^(\w+)\.(get\w+)\(\)$/)
    if(!read)continue
    const input=m.params.find(x=>x.name===read[1])
    if(!input)continue
    const source=types.get(simple(input.type))
    if(accepts(c,source,input.type))consumers.push({source,getter:read[2],target,p})
   }
  }
 }
 const risks=new Map()
 for(const {source,getter,target,p} of consumers){
  const origin=producers.get(source.qualified+'#'+getter)
  if(!origin||source===target||origin.type!==p.type||origin.name!==p.name)continue
  risks.set(target.qualified+'#'+p.name,{kind:'nullable',file:target.file,line:p.line,
   detail:'事件创建时允许字段缺失，处理时却将原值交给要求非空的构造参数，后续状态变更可能失败。',
   hint:'请核对允许空值的业务路径。将实际创建的成功事件交给下游对象处理，直接检查无截止日期或字段缺失时能否正常完成状态变更。'})
  if(risks.size===3)break
 }
 return [...risks.values()]
}
