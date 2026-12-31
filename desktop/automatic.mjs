// A project grant belongs to the native process. A separate review is created
// from each clean suite, so a repair allowance can never carry to another task.
import {reviewFailure} from './reviewer.mjs'
import {isolatedEnvironment} from './framework.mjs'
import {validMethod} from './trust.mjs'
import {validOrigin} from '../tracker/bridge.mjs'
import {demand} from './demand.mjs'
import {createReview,suiteOf,autoGuidance} from './collaboration.mjs'

export function automaticProject({checked,store,source,allowRepair,valid,refresh,run,emit,onReview,checkConnection,abort,delay,independent=false,memory=false,persistComparison=false,reviewer=null,planning=false,planner=null,isolation=null}){
 let current=null,ready=false,closed=false,reloading=null,serial=0,latest=null,last=null
 const history=[],rules=[]
 planning=planning===true&&independent===true&&source==='codex'&&typeof planner==='function'
 const isolated=!!(isolation&&planning&&checked.kind==='maven')
 const mutation=!!(isolated&&isolation.mutation)
 let probe=null
 persistComparison=persistComparison===true&&source==='codex'&&(independent||memory)
 let memoryNotice='',compare=persistComparison,editing=false
 function populate(library){
  rules.splice(0,rules.length,...library.items)
  history.splice(0,history.length,...rules.filter(r=>r.enabled).map(r=>({
   summary:r.summary,tests:r.evidenced?[...r.tests]:[],at:r.at
  })))
 }
 function catalog(library){
  const candidates=[],seen=new Map()
  if(ready&&latest){
   for(const row of suiteOf(latest).rows){
    if(!validMethod(row.name))continue
    const key=row.name.replace(/\(\)$/,'')
    seen.set(key,!seen.has(key)&&row.status==='pass')
   }
   for(const [name,ok] of seen)if(ok)candidates.push(name)
  }
  return {...library,candidates:candidates.sort()}
 }
 const sessions=new Set(),seen=new Set(),ignored=new Set(),turns=new Set()
 const limit=(set,key)=>{set.add(key);if(set.size>240)set.delete(set.values().next().value)}
 // Optional sender notices are inert. They never create a turn, authorize
 // execution or replace the direct prompt. Consume once, on an exact Stop.
 const origins=new Map()
 function forget(turn){
  const entry=origins.get(turn)
  if(!entry)return
  origins.delete(turn)
  clearTimeout(entry.timer)
  entry.cancel?.()
 }
 function clearTurns(){
  probe=null
  for(const [key,item] of origins){
   if(!item.probe)limit(ignored,key)
   forget(key)
  }
  for(const key of turns)limit(ignored,key)
  turns.clear()
 }
 const alive=()=>!closed&&valid()
 const tell=(phase,detail,extra={})=>{
  if(!alive())return
  const data={phase,detail,source,allowRepair,independent,memory,compare,persistComparison,planning,isolated,mutation,ruleCount:rules.length,memoryCount:history.length,memoryNotice,tree:checked.worktree,entry:checked.entry,
   kind:checked.kind,report:checked.reportPath,runtimeLabel:checked.runtimeLabel,...extra}
  last=data;emit(data)
 }
 const pending=new Set()
 function hold(message){
  if(!alive())return
  clearTurns();ready=false;current=null
  tell('attention',message)
 }
 function fail(){hold('未能安全核对当前版本，已停止自动处理。请检查工程测试与项目授权。')}
 async function arm(receipt,entry){
  const id=++serial
  current=null;ready=false
  if(!alive())return
  if(!receipt?.ok||!receipt.complete||!receipt.confirmedVersion||receipt.exitCode!==0){
   const info=receipt?.error||'当前工程未全部通过。请先处理已有失败。'
   tell('attention',info,{receipt:receipt?.confirmedVersion?receipt:undefined})
   return
  }
  if(!receipt.cached){
   const stored=await store.remember(checked,receipt)
   if(stored!==true)return hold('基准未能保存，请核对本机权限和测试配置。')
  }
  if(!alive()||id!==serial)return
  const {counts}=suiteOf(receipt)
  const fresh=await refresh()
  if(!alive()||id!==serial)return
  if(!fresh?.complete||fresh.snapshot!==receipt.snapshot)return hold('工程在准备过程中发生变化，请重新核对基准。')
  if(memory){
   memoryNotice=''
   try{
    if(entry&&!await store.record(checked,receipt,entry))memoryNotice='本轮没有符合条件的新记忆。'
    if(store.rules)populate(await store.rules(checked))
    else history.splice(0,history.length,...await store.memories(checked))
   }catch{history.length=rules.length=0;memoryNotice='项目规则不可用，已跳过。'}
   if(!alive()||id!==serial)return
  }
  latest=receipt
  const invoke=async (input,model,forTest=false,forMutation=false)=>{
   if(!alive()||id!==serial||input.signal.aborted||!await checkConnection())throw reviewFailure('permission')
   const executable=await store.reviewer(checked,forTest,forMutation).catch(()=>null)
   if(!executable||!alive()||id!==serial||input.signal.aborted||!await checkConnection())throw reviewFailure('permission')
   const current=await refresh()
   if(!current?.complete||current.snapshot!==input.snapshot||!alive()||id!==serial||input.signal.aborted)throw reviewFailure('permission')
   return model({...input,executable})
  }
  const consult=independent?input=>invoke(input,reviewer):null
  const planBefore=planning?input=>invoke(input,planner):null
  const authorize=async(signal,mutating)=>{
   if(!alive()||signal.aborted||id!==serial||!await checkConnection()||!await store.reviewer(checked,true,mutating)||
      !alive()||signal.aborted||id!==serial)throw Error()
  }
  const independentTest=isolated?{
   mutation:mutation?{
    choose:isolation.mutation.choose,
    local:isolation.mutation.local,
    strengthen:input=>invoke(input,isolation.mutation.strengthen,true,true),
    candidates:async input=>{
     await authorize(input.signal,true)
     return isolation.mutation.candidates(input)
    },
    release:isolation.mutation.release
   }:null,
   write:input=>invoke(input,isolation.author,true),parse:isolation.parse,
   async execute({receipt,signal,...job}){
    if((job.mutationId||job.coverageIds)&&!mutation)throw Error()
    const check=()=>authorize(signal,mutation)
    await check()
    const inputs=await isolatedEnvironment(checked,receipt)
    await check()
    const outcome=await isolation.execute({...inputs,...job,signal})
    await check()
    return outcome
   }
  }:null
  let round
  round=await createReview({baseline:receipt,root:checked.root,automatic:true,source,allowRepair,delay,consult,planBefore,independentTest,rules:store.rules?rules:history,memories:history,rememberRules:memory,
   valid:()=>alive()&&id===serial,refresh,started:session=>sessions.has(session),
   run:async (snapshot,roundId)=>{
    if(!alive()||id!==serial||!await checkConnection())throw Error('项目接入已变化，停止协作。')
    if(!alive()||id!==serial)return null
    return run(snapshot,controller,roundId)
   },
   notify:data=>{
    if(!alive()||id!==serial||round!==current)return
    onReview({...data,tree:checked.worktree,tag:round.tag,automatic:true})
    if(round.active())return
    clearTurns();current=null;ready=false
    if(data.phase==='stopped')abort()
    if(data.phase==='complete'||data.phase==='stopped'){
     // Finish asynchronously after the end-hook response has been prepared.
     const next=data.phase==='complete'?data.receipt:latest
     reloading=Promise.resolve().then(()=>arm(next,data.phase==='complete'?data.memoryEntry:null)).catch(fail).finally(()=>{reloading=null})
    }else hold('本轮需要核对，自动修复已停止。处理问题后重新运行基准。')
   }
  })
  if(!alive()||id!==serial){round.stop();return}
  current=round;ready=true
  tell('ready',`已核对 ${counts.total} 项基准，跳过 ${counts.skipped} 项。等待下一次开发任务。`,
    {cached:!!receipt.cached,snapshot:receipt.snapshot,total:counts.total,skipped:counts.skipped})
 }
 async function begin(useExisting=true){
  if(!alive()||editing||reloading||current&&!current.dormant())return
  clearTurns();serial++;current=null;ready=false
  const token=serial
  tell('preparing','正在核对工程、测试环境和上一次通过记录。')
  reloading=(async()=>{
   if(!await checkConnection())return hold('项目接入已变化，请重新确认设置。')
   const state=await refresh()
   if(!alive()||serial!==token)return
   if(!state?.complete)return hold('无法获得完整工程快照，已暂停。')
   const prior=useExisting?await store.baseline(checked,state):null
   if(!alive()||serial!==token)return
   if(prior)return arm(prior)
   tell('building','正在运行工程测试建立基准。首次下载依赖可能需要几分钟。')
   const result=await run(state.snapshot,controller)
   if(!alive()||serial!==token)return
   if(result?.confirmedVersion)tell('measured','已取得本轮工程报告。',{receipt:result})
   return arm(result)
  })().catch(fail).finally(()=>{reloading=null})
  return reloading
 }
 // Reserve the slot before any async checks. Stop can wait for a body
 // already being checked, never for a client that only sent a preflight.
 function receiveOrigin(event,turn){
  const active=current
  // Recovery requires explicit opt-in for this project. Even after confirmation
  // it accepts a digest, never a pre-start raw prompt or a new privilege.
  const hashOnly=event.type==='compare'
  const eligible=()=>source==='codex'&&event.taskId&&(hashOnly?compare:sessions.has(event.sessionId))&&alive()&&
   ready&&active===current&&active?.dormant()&&!ignored.has(turn)&&!turns.has(turn)
  if(!eligible()||pending.has(turn)||typeof event.probe!=='boolean')return false
  const prior=origins.get(turn)
  if(event.probe){
   if(prior||origins.size>=16||event.text)return false
  }else{
   // The tracker binds its one-use ticket to the IPC caller. Recheck that
   // this review is still the one that admitted the body's preflight.
   if(!prior?.approved||prior.hashOnly!==hashOnly||prior.expires<=Date.now())return false
   forget(turn)
   if(hashOnly?typeof event.text!=='string'||!(/^[a-f0-9]{64}$/.test(event.text)):!validOrigin(event.text))return false
  }
  const item={probe:event.probe,hashOnly}
  origins.set(turn,item)
  item.ready=(async()=>{
   const cancelled=new Promise(resolve=>{item.cancel=()=>resolve(false)})
   // Finish before the tracker's receipt callback timeout (2400 ms).
   const timer=setTimeout(item.cancel,2000)
   try{
    if(!await Promise.race([checkConnection(),cancelled])||origins.get(turn)!==item||!eligible())return false
    if(item.probe){
     if(pending.has(turn))return false
     item.approved=true
    }else{
     const entry=hashOnly?{comparisonDigest:event.text}:demand(event.text,'sender')
     if(!entry)return false
     item.entry=entry
    }
    const ttl=item.probe?5000:20*60*1000
    item.expires=Date.now()+ttl
    item.timer=setTimeout(()=>{
     if(origins.get(turn)!==item)return
     if(!item.probe)limit(ignored,turn)
     forget(turn)
    },ttl)
    item.timer.unref?.()
    return true
   }catch{return false}
   finally{
    clearTimeout(timer)
    item.cancel=null
    if(!item.expires&&origins.get(turn)===item)forget(turn)
   }
  })()
  return item.ready
 }
 // The adapter obtains a one-use capability for a single project before
 // sending any task. A completed plan is inert until the exact turn is bound.
 async function transfer(event){
  const allowed=()=>alive()&&planning&&persistComparison&&compare&&!editing
  if(!allowed()||typeof event.requestId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(event.requestId))return false
  if(reloading&&event.probe){
   let timer
   try{await Promise.race([reloading,new Promise(resolve=>{timer=setTimeout(resolve,4500)})])}
   finally{clearTimeout(timer)}
  }
  const active=current
  if(!allowed()||!ready||!active||!await checkConnection()||!allowed()||active!==current)return false
  if(event.type==='bind'){
   const key=JSON.stringify([event.sessionId,event.taskId])
   if(pending.has(key)||ignored.has(key)||origins.has(key))return false
   return active.bind(event)
  }
  if(!active.dormant()||turns.size||pending.size||origins.size||typeof event.probe!=='boolean')return false
  if(event.probe){
   if(event.text||probe?.expires>Date.now())return false
   probe={active,id:event.requestId,expires:Date.now()+5000}
   return true
  }
  if(!probe||probe.active!==active||probe.id!==event.requestId||probe.expires<=Date.now())return false
  probe=null
  if(!validOrigin(event.text))return false
  const input=demand(event.text,'sender')
  if(!input||input.text!==event.text.trim())return false
  return await active.prepare(input,event.requestId)&&active===current&&allowed()
 }
 async function feedback(event){
  if(!alive()||event.source!==source||event.worktree!==checked.worktree)return null
  if(event.type==='prepare'||event.type==='bind')return transfer(event)
  if(!event.sessionId)return null
  const turn=event.taskId?JSON.stringify([event.sessionId,event.taskId]):event.sessionId
  if(editing)return null
  if(event.type==='compare'&&event.probe&&reloading&&persistComparison&&compare){
   // Leave time for a fresh connection check inside the 2400 ms probe budget.
   let timer
   try{await Promise.race([reloading,new Promise(resolve=>{timer=setTimeout(resolve,1250)})])}
   finally{clearTimeout(timer)}
  }
  if(event.type==='origin'||event.type==='compare')return receiveOrigin(event,turn)
  if(event.type==='prompt'||event.type==='error')forget(turn)
  if(event.type==='error')limit(ignored,turn)
  if(event.type==='stop'&&ignored.has(turn))return null
  if(event.type==='prompt'&&event.taskId&&ignored.has(turn)&&!turns.has(turn))return null
  if(event.type==='prompt'&&!turns.has(turn))limit(ignored,turn)
  if(reloading&&!['building','measured'].includes(last?.phase)){
   // A stale prompt must not take the next task after the hook gave up.
   let timer
   try{await Promise.race([reloading,new Promise(resolve=>{timer=setTimeout(resolve,5500)})])}
   finally{clearTimeout(timer)}
  }
  if(!alive()||!ready||!current)return null
  if(event.type==='session'&&source==='codex'){
   if(!await checkConnection()||!alive()||!ready)return null
   limit(sessions,event.sessionId)
   return {hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:autoGuidance(allowRepair)}}
  }
  if(event.type==='stop'&&ignored.has(turn))return null
  const active=current
  const key=event.type==='stop'&&event.taskId&&JSON.stringify([event.sessionId,event.taskId,event.stopHookActive,event.text?.slice(-120)])
  if(key&&(seen.has(key)||pending.has(turn)))return null
  if(key)pending.add(turn)
  try{
   const receipt=key&&origins.get(turn)
   if(receipt&&!receipt.probe&&!await receipt.ready)return null
   if(editing||!alive()||active!==current||(key&&ignored.has(turn)))return null
   const connected=await checkConnection()
   if(editing||!alive()||active!==current||(key&&ignored.has(turn)))return null
   if(!connected){
    current=null;serial++;abort();hold('通知配置已更改，请核对后重新授权。')
    return null
   }
   if(receipt&&!receipt.probe&&origins.get(turn)!==receipt)return null
   if(receipt?.entry&&Date.now()>=receipt.expires){
    forget(turn);limit(ignored,turn);return null
   }
   if(key)forget(turn)
   const response=await active.feedback(event,receipt?.entry)
   if(event.type==='prompt'&&response?.hookSpecificOutput&&active===current){
    ignored.delete(turn);limit(turns,turn)
   }else if(event.type==='prompt'&&/^【验收助手(?:反馈 |补测】)/.test(event.text)&&active===current&&!active.dormant()){
    ignored.delete(turn);limit(turns,turn)
   }else if(event.type==='stop'){
    if(response?.decision==='block'&&current===active)limit(turns,turn)
    else if(!active.active()||active.dormant())limit(ignored,turn)
   }
   if(key){
    seen.add(key)
    if(seen.size>150)seen.delete(seen.values().next().value)
   }
   return alive()?response:null
  }finally{if(key)pending.delete(turn)}
 }
 const controller={
  setComparison(enabled){
   if(typeof enabled!=='boolean'||!alive()||source!=='codex'||controller.busy()||!ready||!last||
      !(independent||memory))return false
   probe=null
   compare=enabled
   for(const [key,item] of origins)if(item.hashOnly){limit(ignored,key);forget(key)}
   tell(last.phase,last.detail,{total:last.total,skipped:last.skipped,snapshot:last.snapshot})
   return true
  },
  async library(action,payload){
   if(!memory||!alive()||controller.busy()||pending.size||origins.size||turns.size)return null
   editing=true
   try{
    let library
    if(action==='rules')library=await store.rules(checked)
    else if(action==='changeRule')library=await store.changeRule(checked,payload)
    else if(action==='clearMemory'&&typeof payload?.libraryVersion==='string'&&await store.clearMemories(checked,payload.libraryVersion)){
     library=await store.rules(checked)
    }
    if(!library||!alive())return null
    populate(library)
    if(action!=='rules'&&last){
     memoryNotice=''
     tell(last.phase,last.detail,{total:last.total,skipped:last.skipped,snapshot:last.snapshot,cached:last.cached})
    }
    return catalog(library)
   }finally{editing=false}
  },
  async clearMemory(){
   if(!memory||controller.busy()||!alive())return false
   const was=current
   if(!await store.clearMemories(checked)||!alive())return false
   history.length=rules.length=0
   if(was===current&&last)tell(last.phase,last.detail,{total:last.total,skipped:last.skipped,snapshot:last.snapshot})
   return true
  },
  history:()=>history.map(r=>({...r,tests:[...r.tests]})),
  begin,feedback,observe:state=>current?.observe(state),
  status:()=>last,stopRound:()=>current?.stop(),busy:()=>editing||!!reloading||!!(current&&!current.dormant()),
  stop:()=>{clearTurns();closed=true;serial++;current?.stop();current=null;abort();ready=false}
 }
 return controller
}
