// Bounded hints from tracked production files only. A guard is a clue, never
// an assertion or permission to edit the implementation.
import {trackedBytes} from '../tracker/project.mjs'

export function codeOnly(source){
 if(typeof source!=='string'||source.length>192*1024||/\\u+[\da-f]{4}|"""/i.test(source))return ''
 return source.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\.|[^'\\])*'/g,s=>s.replace(/[^\n]/g,' '))
}
const number=token=>/^\d{1,5}$/.test(token)?Number(token):undefined
const location=(path,code,index)=>({file:path.split('/').at(-1),line:code.slice(0,index).split('\n').length})
export function reviewGuards(rules,files){
 if(!rules.length)return []
 const facts=[]
 const constants=new Map()
 const sources=files.map(([path,s])=>[path,codeOnly(s)])
 for(const [path,s] of sources){
  for(const m of s.matchAll(/\b(?:int|long|Integer)\s+([A-Z][A-Z_\d]{1,90})\s*=\s*(\d{1,5})\s*;/g)){
   for(const key of [m[1],path.split('/').at(-1).slice(0,-5)+'.'+m[1]])constants.set(key,constants.has(key)?undefined:Number(m[2]))
  }
 }
 for(const [path,s] of sources){
  for(const m of s.matchAll(/\bif\s*\(([^;{}]{2,360})\)\s*\{?\s*(?:return\s+(?:false\b|(?:\w+\.)?(?:left|reject|deny|fail|failure|forbidden|announceFailure)\s*\()|throw\s+new\b)/g)){
   const c=m[1].replace(/\s+/g,'')
   const test=c.match(/(>=|>)([\w.]+)$/)
   if(!test||/[|!?]/.test(c))continue
   const kind=/overdue|pastdue|arrears/i.test(c)?'overdue':/hold|reserv|quota|limit|booking|count|size\(/i.test(c)?'quota':null
   const boundary=number(test[2])??constants.get(test[2])
   if(!kind||boundary===undefined)continue
   const role=/isRegular\(|isOrdinary\(|==\w+\.REGULAR/i.test(c)?'regular':/isResearcher\(/i.test(c)?'researcher':''
   const first=boundary+Number(test[1]==='>')
   for(const r of rules){
    if(r.kind!==kind||r.expected!=='deny'||r.limit!==r.count||r.scope==='other')continue
    const label=kind==='overdue'?'逾期':'数量'
    if(role&&r.role&&role!==r.role){
     if(!['regular','researcher'].includes(r.role))continue
     facts.push({...location(path,s,m.index),kind,role:r.role,detail:label+'拦截还要求特定身份，请核对另一类用户是否绕过限制。'})
    }else if(first!==r.limit){
     facts.push({...location(path,s,m.index),kind,role:r.role,detail:label+'条件从 '+first+' 起拦截，需求边界是 '+r.limit+'。请核对临界值。'})
    }
   }
  }
  const notice=rules.find(r=>r.kind==='notification'&&r.expected==='deny')
  if(notice){
   for(const m of s.matchAll(/\bif\s*\(([^;{}]{1,170})\)\s*\{?(?=([^{}]{1,360}))/g)){
    if(!/(?:maximum|limit|quota|capacity)/i.test(m[1])||/role|regular|researcher|exempt|eligible|type|premium/i.test(m[1]))continue
    if(!/reached|notify|publish|remind|alert/i.test(m[2]))continue
    facts.push({...location(path,s,m.index),kind:'notification',role:notice.role,detail:'达到上限后的提醒分支未直接检查身份。请核对不限额用户是否也收到提醒。'})
   }
  }
 }
 return [...new Map(facts.map(v=>[v.file+':'+v.line+v.detail,v])).values()].slice(0,6)
}

export async function sourceRisks(rules,project,state,defaults,text){
 const texts=[]
 let remain=2*1024*1024
 const files=Object.keys(state.files).filter(f=>/(?:^|\/)src\/main\/java\/.+\.java$/.test(f))
 const rank=f=>/(?:Policy|Rule|Quota|Permission|Validator|Service|Limit)/i.test(f)?0:1
 for(const file of files.sort((a,b)=>rank(a)-rank(b)).slice(0,120)){
  if(remain<=0)break
  try{
   const buf=await trackedBytes(project,file,state.files[file],Math.min(remain,192*1024))
   texts.push([file,buf.toString('utf8')])
   remain-=buf.length
  }catch{ /* unknown files contribute no evidence */ }
 }
 if(defaults){
  const calls=texts.map(([,src])=>codeOnly(src)).flatMap(src=>Array.from(src.matchAll(/\b(placeOnHold)\s*\(\s*(?:final\s+)?\w+\s+(\w+)\s*\)\s*\{\s*return\s+\1\s*\(\s*\2\s*,\s*\w+\.openEnded\(\)\s*\)\s*;\s*\}/g)))
  if(calls.length===1)defaults.add(calls[0][1])
 }
 const guards=reviewGuards(rules,texts)
 if(!text)return guards
 const {nullableRisks}=await import('./nullable-flow.mjs')
 return [...nullableRisks(text,texts),...guards].slice(0,8)
}
