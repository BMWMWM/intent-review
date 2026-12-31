// Only compare against a verified, passing execution of the exact same
// program. Mutant output never enters the business repair path or the AI.
import {evidenceFor,indirectOneSided,pathHints} from './path-policy.mjs'

const fingerprint=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
const cancelled=()=>Object.assign(Error(),{isolation:'timeout'})

function describe(candidate){
 return {file:candidate.file,method:candidate.method,line:candidate.line,label:candidate.label}
}
async function pool(items,task){
 let next=0
 const results=[]
 async function work(){
  while(next<items.length){
   const i=next++
   results[i]=await task(items[i],i)
  }
 }
 await Promise.all([work(),work()])
 return results
}

export async function challengeProgram({service,project,receipt,primary,request,plan,dependenciesHash,signal,guard,run,extend,update,remaining}){
 const timer=new AbortController()
 const timeout=setTimeout(()=>timer.abort(),Math.max(0,Math.min(131000,remaining)))
 timeout.unref?.()
 const child=AbortSignal.any([signal,timer.signal])
 const until=performance.now()+Math.min(131000,remaining)
 const budget=()=>Math.floor(until-performance.now())
 const check=()=>{guard();if(child.aborted||budget()<500)throw cancelled()}
 let coverage=null,byId,method='none'
 const paths=typeof service.choose==='function'
 let mutations=[],items=[],phase='testing',extra=null,reason='',tried=false
 function report(){
  const initial=items.filter(r=>r.initial==='detected').length
  const improved=items.filter(r=>r.initial==='survived'&&r.after==='detected').length
  const survived=items.filter(r=>r.initial==='survived'&&(!r.after||r.after==='survived')).length
  const inconclusive=items.length-initial-improved-survived
  return {phase,snapshot:receipt.snapshot,initial,improved,survived,inconclusive,
   items:items.map(row=>({...row})),reason,tried,method,...(coverage?{coverage}:{})}
 }
 function progress(next,detail){
  phase=next
  update(report(),detail)
 }
 async function compare(candidate,program,first){
  try{
   check()
   const result=await run(program,receipt,{candidate,signal:child,timeoutMs:Math.min(26000,budget())})
   check()
   if(!fingerprint(result.mutationHash)||!fingerprint(result.mutationClassHash)||
      first&&(first.mutationHash!==result.mutationHash||first.mutationClassHash!==result.mutationClassHash))
    return {status:'unknown'}
   const {rows}=result
   if(rows.some(x=>x.status==='error'))return {status:'unknown'}
   return {status:rows.some(x=>x.status==='fail')?'detected':'survived',
    hits:rows.flatMap((r,i)=>r.status==='fail'?[i+1]:[]),
    mutationHash:result.mutationHash,mutationClassHash:result.mutationClassHash}
  }catch{return {status:'unknown'}}
 }
 try{
  check()
  progress(paths?'profiling':'testing',paths?'正在核对独立断言实际走过的代码和判断方向。':'正在验证独立断言能否检出临时副本中的单点变化。')
  const raw=await service.candidates({project,state:receipt,source:primary.source,dependenciesHash,signal:child,limit:paths?24:3})
  if(!Array.isArray(raw))throw Error()
  mutations=raw
  let selected=raw.filter((c,i,a)=>c?.id&&a.findIndex(m=>m.id===c.id)===i).slice(0,3)
  if(paths&&raw.length){
   check()
   coverage={candidates:raw.length,verified:false}
   if(raw.length>24||new Set(raw.map(r=>r.id)).size!==raw.length)throw Error()
   const {coverage:profiles}=await run(primary,receipt,{signal:child,coverageIds:raw.map(c=>c.id),timeoutMs:Math.min(35000,budget())})
   check()
   const info=evidenceFor(raw,profiles,primary,request)
   byId=info.byId
   selected=service.choose(info.eligible,profiles,3)
   if(!Array.isArray(selected)||selected.length>3||new Set(selected).size!==selected.length||
      selected.some(c=>!info.eligible.includes(c)||!byId.get(c.id)?.hits.length))throw Error()
   coverage={...info.summary,verified:true,selected:selected.length,limited:info.eligible.length-selected.length}
   if(selected.length)progress('testing','只在实际命中的位置验证单点变化。')
  }
  const first=await pool(selected,c=>compare(c,primary))
  check()
  items=selected.map((c,i)=>{
   const trace=byId?.get(c.id)
   // A change cannot explain a failed assertion that did not execute
   // this expression. Treat surprising evidence as inconclusive.
   const matches=!trace||!first[i].hits?.some(n=>!trace.hits.includes(n))
   return {...describe(c),initial:matches?first[i].status:'unknown',hits:matches?first[i].hits||[]:[],
    ...(trace?{executed:trace.hits,yes:trace.yes,no:trace.no}:{})}
  })
  const pending=items.flatMap((row,i)=>row.initial==='survived'?[i]:[])
  const missing=primary.planned-new Set(primary.cases.filter(c=>!c.supplement).map(c=>c.planIndex)).size
  if(!selected.length)reason=coverage?.irrelevant?'已排除与本轮业务约定无关的变化。':
    coverage?.mapped?'可核实的位置均未在本轮执行。':'没有选到可核实的单点变化。'
  if(extend&&(missing>0||pending.length)){
   if(budget()<8000)throw cancelled()
   const survivors=pending.map(i=>selected[i])
   const hints=byId?pathHints(survivors,byId,primary):survivors.map(c=>({method:c.method,label:c.label,hint:c.hint}))
   const local=byId&&!missing&&service.local?await service.local({
    project,state:receipt,request,plan,previous:primary,survivors,signal:child}):null
   check()
   // Keep the failed detection visible. A one-sided indirect condition
   // alone is too weak to justify a new business expectation.
   if(!missing&&!local&&byId&&survivors.every(c=>indirectOneSided(c,byId.get(c.id)))){
    reason='原计划均已生成断言。未检出的变化仅涉及间接调用中只观察到一侧的条件，已保留记录，未请求模型补强。'
   }else{
    method=local?'local':'model'
    progress('strengthening',local?'正在用原业务约定在本机补齐临界值。':'正在补强未检出的边界和未形成断言的场景。')
    tried=true
    // No changed expression, output, source path or mutant value is sent.
    extra=await extend({survivors:hints,local,signal:child,timeoutMs:Math.min(65000,budget()-3000)})
    check()
    if(!extra){
     reason='未取得可执行的新断言，保留原来的测试结果。'
    }else if(!extra.rows.every(r=>r.status==='pass')){
     reason='补强用例在真实代码上未通过，不用于判定变异。'
    }else if(pending.length){
     progress('rechecking','补强断言已在真实代码上通过，正在重新验证相同的变化。')
     const second=await pool(pending,i=>compare(selected[i],extra.program,first[i]))
     for(const [k,i] of pending.entries()){
      items[i].after=second[k].status
      items[i].extraHits=second[k].hits||[]
     }
     if(second.some(x=>x.status==='unknown'))reason='有变化未能核实补强效果，已列为未能判定。'
    }
   }
  }
  phase='done'
 }catch(error){
  phase='incomplete'
  reason=coverage?.verified===false?'无法核对覆盖记录或测试输出，已跳过变异和补强。':child.aborted||error.isolation==='timeout'?'达到本轮验证时限，未完成的变化不计为检出。':
   tried&&!extra?'补强未能取得可执行且通过核对的新断言，已保留原测试和首次变异结果。':'未能完成变异核对，保留已取得的真实测试结果。'
 }finally{
  clearTimeout(timeout)
  try{service.release(mutations)}catch{}
 }
 guard()
 return {report:report(),extra}
}
