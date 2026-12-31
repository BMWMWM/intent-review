import {detectFrameworks,frameworks,reviewSource} from './insights-view.mjs'
import {icon as I} from '../shared/icons.js'
import {sanitize,segments,interpret,fresh,snap,parseJUnit,linkResult,statusOf,suggested,requestText} from './engine.mjs'
import {analyzePrompt,suggestBindings} from './requirements.mjs'
import {groupsFor,recommend} from './contracts.mjs'
import {generateCases,matchCases,draftFromPrompt} from './cases.mjs'
import {turnKey,observeTurn,pendingTurn,evaluateReport,armAll,eligibleForRun,autoDelay} from './verification.mjs'
const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)],host=window.desktop
const safe=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const btn=(a,t,i='',c='',key='')=>`<button type="button" data-act="${a}" class="${c}" data-key="${safe(key)}">${i?I(i):''}${safe(t)}</button>`
const pick=(id,opts,value='',title='选择操作')=>`<div class="choice"><select id="${id}" aria-label="${title}">${opts.map(([k,t])=>`<option value="${safe(k)}" ${k===value?'selected':''}>${safe(t)}</option>`).join('')}</select><span class="select-arrow">${I('chevron-down')}</span></div>`
const panel=$('#panel'),area=$('#area'),head=$('#head')
const names={claude:'Claude Code',qwen:'Qwen Code',manual:'本机命令行',codex:'Codex',cursor:'Cursor'}
const etypes={prompt:'收到新指令',change:'登记文件变化',stop:'收到结束通知',error:'任务中断或失败',report:'收到测试报告'}
let draftText=''
let requirements=[],project=null,events=[],reports=[],paused=false,tab='tasks',filter='all',focused='',rid='',busy=false,prevAlerts=new Set(),seen=new Set(),timer=null,issueOnly=true
const uuid=()=>crypto.randomUUID()
const now=()=>new Date().toISOString()
const stamp=s=>new Date(s).toLocaleTimeString('zh-CN',{hour12:false})
const badge=t=>`<span class="badge ${({'已验证':'yes','未通过':'no','需复验':'warn','待补证':'warn','待确认':'ask','已撤回':'low','执行错误':'no','已跳过':'warn'})[t]||'low'}">${safe(t)}</span>`
const annotated=()=>requirements.map(r=>({...r,...statusOf(r,project,paused)}))
const need=r=>!['已验证','已撤回'].includes(r.state)
const todo=()=>annotated().filter(need)
const currentReport=()=>reports.find(r=>r.id===rid)||reports.at(-1)
const currentReq=()=>requirements.find(r=>r.id===focused)
const tLabel=(p)=>p.split(/[/\\]/).filter(Boolean).pop()
function toast(t){
 clearTimeout(timer);$('#toast').textContent=t;$('#toast').hidden=false;timer=setTimeout(()=>$('#toast').hidden=true,3300)
}
function close(){if(panel.open)panel.close();panel.innerHTML=''}
function modal(title,body){
 panel.innerHTML=`<div class="row top"><h2 id="panelTitle">${safe(title)}</h2><button type="button" data-act="cancel" aria-label="关闭">${I('x')}</button></div>${body}<div id="formhint" role="alert" class="formhint"></div>`
 if(!panel.open)panel.showModal()
 panel.scrollTop=0
}
function dialogActions(name,action='accept'){return `<div class="actions formActions">${btn('cancel','取消')}${btn(action,name,'','primary')}</div>`}
function hint(s){
 if(!panel.open)return toast(s)
 const area=$('#formhint')
 if(area){area.textContent=s;area.scrollIntoView({block:'nearest'})}
}
function ask(title,body,yes,cb){
 modal(title,`<p>${safe(body)}</p>${dialogActions(yes,'continue')}`)
 panel.querySelector('[data-act=continue]').onclick=()=>{close();cb()}
}
async function copy(s){
 try{
  if(host){if(!await host.copy(s))throw Error()}
  else await navigator.clipboard.writeText(s)
  if(panel.open)hint('已复制到剪贴板。');else toast('已复制到剪贴板')
 }catch{modal('手动复制',`<textarea readonly rows="7" aria-label="复制内容">${safe(s)}</textarea>`);$('#panel textarea').select()}
}
function reset(){
 projectMode=null
 relay=null
 conversation=false
 clearAuto();turns.clear();retention=false;hasPrior=false;lastSaved='';savingError=''
 arrivals.clear();plans=[]
 draftText=''
 requirements=[];project=null;paused=false;events=[];reports=[];rid=focused='';seen.clear();prevAlerts.clear();filter='all';tab='tasks';issueOnly=true;close()
}
function push(title,body,kind='system',at=now(),prompt=null){
 events.unshift({id:uuid(),title,body,kind,at,prompt})
 events=events.slice(0,300)
}
function requirement(title,orig,source='手工登记'){
 return {id:uuid(),title,orig,source,at:now(),retired:'',history:[],binding:null}
}
const reportKey=input=>'watch:'+JSON.stringify([input.path,input.hash,input.mtimeMs])
function addReport(input,kind){
 if(input.hash){
  const prior=reports.find(r=>r.path===input.path&&r.hash===input.hash&&r.mtimeMs===input.mtimeMs)
  if(prior){if(kind==='项目报告')prior.kind=kind;rid=prior.id;return prior}
 }
 const result=parseJUnit(input.xml)
 const id=uuid(),r={id,...result,hash:input.hash,path:input.path,mtimeMs:input.mtimeMs||Date.now(),kind}
 reports.push(r);reports=reports.slice(-25);rid=id
 push('已读入报告',tLabel(r.path)+' · '+r.cases.length+' 条用例明细')
 return r
}
function newReceipt(r,report,ref,key,time){
 const stampKey=JSON.stringify([ref.worktree,report.path,report.hash,report.mtimeMs])
 const previous=r.history.find(h=>h.generation===r.binding.id&&h.fileKey===stampKey)
 if(previous&&(previous.ref.complete||!ref.complete))return
 if(!linkResult(r,report,ref,key,time))return
 r.history.at(-1).fileKey=stampKey
 r.binding.waiting=false
 r.history=r.history.slice(-50)
 const result=r.history.at(-1)
 push('用例已核对',r.title+' · '+result.state,'result',time)
}
function applyEvent(e){
 if(seen.has(e.id)||e.worktree!==project.worktree)return
 seen.add(e.id)
 observeTurn(turns,e)
 const src=names[e.source]||'当前项目'
 if(e.type==='prompt'||e.type==='stop'||e.type==='error'){
  const prior=arrivals.get(e.source)||{}
  arrivals.set(e.source,{...prior,event:e.at,...(e.type==='prompt'&&e.text?{prompt:e.at}:{})})
  signalLine()
 }
 const label=src+' · '+(etypes[e.type]||'项目通知')
 if(e.type==='report'){
  try{
   const report=addReport(e.report,src)
   for(const binding of e.bindings||[]){
    const matches=requirements.filter(r=>r.title===binding.requirement&&!r.retired)
    if(matches.length!==1)continue
    const r=matches[0]
    if(!e.confirmedVersion||!(Date.parse(e.startedAt)>=Date.parse(r.at))){push('报告未绑定',r.title+' · 未能证明是在这条要求生效后开始的本轮验证。');continue}
    binding.paths=[...new Set(binding.paths)].sort()
    if(r.binding&&(r.binding.path!==e.report.path||r.binding.test!==binding.test||JSON.stringify([...r.binding.paths].sort())!==JSON.stringify(binding.paths))){
     push('证据范围不同',r.title+' 的用例或关联文件不同，请核对来源。');continue
    }
    if(!r.binding)r.binding={test:binding.test,paths:binding.paths,id:uuid(),path:e.report.path}
    const ref=snap({...e,complete:e.confirmedVersion},binding.paths)
    newReceipt(r,report,ref,JSON.stringify([e.worktree,e.sessionId,e.taskId,e.runId]),e.at)
   }
  }catch{push('报告无法解析','保留原验收结论，请检查报告结构。')}
 }else if(e.type==='prompt'){
  const orig=String(e.text||'')
  if(/^【验收助手(?:反馈 [A-Z0-9]+|补测)】/.test(orig))return
  if(orig){
   // Only direct, current user submissions may enter the opt-in workflow.
   if(relayActive()&&e.source===relay.source||projectMode&&e.source==='codex'){
    push(src+' · 协作任务',orig.replace(relay?.guidance||'','').trim()||'收到本轮协作说明。','instruction',e.at)
    return
   }
   if(conversation&&!relayActive()&&e.source!=='manual')addClear(orig,src)
   for(const old of events)if(old.prompt?.proposalKey===turnKey(e))old.prompt=null
   const parsed=analyzePrompt(orig,requirements)
   const previous=events.find(x=>x.prompt?.raw===orig)
   const dismissed=!parsed.proposals.length||previous
   push(dismissed?src+' · 操作或重复说明':label,orig,dismissed?'instruction':'prompt',e.at)
   const item=events[0]
   const input={raw:orig,source:src,direct:e.source!=='manual'}
   if(dismissed)item.hiddenPrompt=input
   else item.prompt=input
  }
 }else if(e.source==='codex'&&e.type==='stop'&&e.proposed&&!turns.get(turnKey(e))?.prompt){
  const raw=e.proposed
  push(label,'已收到本轮结束通知。验收结论仍以运行证据为准。',e.type,e.at)
  if(analyzePrompt(raw,requirements).proposals.length&&!events.some(x=>x.prompt?.raw===raw))
   push('Codex · 回复中的候选要求',raw,'prompt',e.at,{raw,source:'Codex 回复 · 待核对',proposed:true,proposalKey:turnKey(e)})
 }else push(label,e.type==='change'?e.paths.join('、'):e.type==='stop'?'已收到本轮结束通知。验收结论仍以运行证据为准。':'请核实最近的执行情况。',e.type,e.at)
}
function projectUpdate(state){
 if(project&&project.worktree!==state.worktree)reset()
 const old=project
 if(old)for(const k of old.sources)if(!state.sources.includes(k)){
  arrivals.delete(k)
  for(const [key,v] of turns)if(v.source===k)turns.delete(key)
 }
 project={...state,events:[],reports:state.reports.map(({hash,path,mtimeMs})=>({hash,path,mtimeMs}))}
 if(!old&&state.savedReview)loadReview(state.savedReview)
 const received=state.events.filter(e=>!seen.has(e.id))
 const changedVersion=!!old&&old.snapshot!==state.snapshot
 if(!old)push('项目已打开',tLabel(state.root)+' · 开始跟踪本轮变化。')
 else if(old.snapshot!==project.snapshot){
  const files=[...new Set([...Object.keys(old.files),...Object.keys(project.files)])].filter(p=>old.files[p]!==project.files[p])
  push('项目有新的变化',files.length+' 个文件发生变化。'+files.slice(0,5).join('、'))
 }
 const priorSize=requirements.length
 for(const event of state.events)applyEvent(event)
 for(const input of state.reports){
  const key=reportKey(input)
  if(seen.has(key))continue
  try{
   seen.add(key)
   const rep=addReport(input,'项目报告')
   if(executing)continue
   for(const r of requirements){
    const b=r.binding,base=b?.baseline
    if(r.retired||!base||!b.waiting||b.path!==rep.path||base.hash===rep.hash&&base.mtimeMs===rep.mtimeMs)continue
    const confirmed=rep.mtimeMs>=base.time-1&&rep.mtimeMs<=Date.now()+1000&&base.ref.snapshot===project.snapshot&&fresh(base.ref,project)
    newReceipt(r,rep,{...base.ref,complete:confirmed},key,now())
   }
  }catch(err){push('未能读取报告',err.message)}
 }
 const next=new Set(annotated().filter(r=>['需复验','未通过'].includes(r.state)).map(r=>r.id+r.state))
 const count=[...next].filter(key=>!prevAlerts.has(key)).length;if(!paused)prevAlerts=next
 if(count&&!paused&&!executing&&!permit?.automatic)host?.notify(count)
 if(received.some(e=>e.type==='stop'))timeoutWarning=false
 scheduleUpdates(changedVersion,received.some(e=>e.type==='stop'),received.some(e=>e.type==='prompt'),requirements.length!==priorSize)
 draw()
}
let retention=false,hasPrior=false,lastSaved='',savingError='',batchBusy=false
let permit=null,executing=false,recheckTimer=null,round=0,lastRun='',runText='',deferred=false
let pendingReason='',timeoutWarning=false
const turns=new Map()
const autoRows=()=>eligibleForRun(requirements,project?.watchReports[0])
const watchedReport=()=>reports.slice().reverse().find(r=>r.path===project?.reports[0]?.path&&r.hash===project?.reports[0]?.hash&&r.mtimeMs===project?.reports[0]?.mtimeMs&&r.kind==='项目报告')
function safeRows(){
 return requirements.map(r=>({id:r.id,title:r.title,retired:r.retired,source:r.source,at:r.at,skipReport:r.skipReport,
  binding:r.binding&&{test:r.binding.test,paths:r.binding.paths,path:r.binding.path,id:r.binding.id},
  history:r.history.filter(h=>!h.note).slice(-15)}))
}
function persistReview(){
 if(!host?.reviewHistory||!project||!retention)return
 const rows=safeRows(),key=JSON.stringify([rows,project.watchReports]),tree=project.worktree
 if(key===lastSaved)return
 lastSaved=key
 host.reviewHistory(tree,'save',rows).then(s=>{
  if(tree!==project?.worktree||!retention||key!==lastSaved)return
  if(!s.ok){lastSaved='';savingError='本机留存失败，请复制记录后再关闭。';toast(savingError)}
  else savingError=''
 }).catch(()=>{if(tree===project?.worktree){lastSaved='';savingError='本机留存失败，请复制记录后再关闭。';toast(savingError)}})
}
function loadReview(saved){
 if(!saved)return
 hasPrior=true
 if(saved.failed){toast('历史记录无法读取，没有覆盖。');return}
 retention=true
 const old=saved.rows
 if(!requirements.length){
   requirements=old.map(r=>({...r,orig:'从本机留存恢复 · '+r.title}))
   lastSaved=JSON.stringify([safeRows(),project.watchReports])
   push('已恢复项目清单',`${old.length} 项记录，已按当前版本重新核对。测试授权未恢复。`)
 }else{
   // Do not silently overwrite the user's work or merge two unrelated sessions.
   retention=false
   push('本机有旧清单','当前有手工要求，已保留这次输入。如要恢复旧清单，请在空白工作区重新选择此项目。')
 }
}
function clearAuto(){
 approvedBase=null
 if(relayActive())relay=null
 clearTimeout(recheckTimer);recheckTimer=null
 round++;permit=null;executing=false;lastRun='';pendingReason='';timeoutWarning=false;runText='';deferred=false
}
function refreshRunStatus(){
 const el=$('#runNote')
 if(el)el.textContent=currentStatus()
}
function currentStatus(){
 if(paused)return '跟踪已暂停，已停止测试授权。'
 if(executing&&project?.pendingReports?.length)return '测试运行中，正在等待首份报告…'
 if(executing)return '正在运行已授权的脚本，等待真实结果…'
 if(recheckTimer)return pendingReason
 if(runText)return runText
 if(conversation&&!permit)return '收到明确的新要求后，自动加入清单并生成验收用例。'
 if(permit?.kind)return permit.runtimeLabel+' · 已授权工程测试'
 if(permit?.smart&&!readyForRun().length)return '等待新要求 · '+permit.entry
 if(permit)return (permit.automatic?'自动复验已开启':'本轮已允许手动运行')+' · '+permit.entry
 if(autoRows().length)return '已关联 '+autoRows().length+' 项，可一次登记或授权运行。'
 if(project?.watchReports.length)return '关联用例后可批量复验。'
 return '开启对话验收，自动整理要求、生成用例并复验。'
}
function scheduleUpdates(changed,ended,newPrompt,newItems=false){
 if(relayActive())return
 if(!permit?.automatic||paused||!project?.complete||(!permit.kind&&!readyForRun().length))return
 const added=!!(permit.smart&&newItems)
 if(executing){if(changed||added)deferred=true;return}
 const snapshot=project.snapshot
 if(!added&&(!changed&&!recheckTimer||!changed&&!ended&&!newPrompt))return
 if(!permit.smart&&changed&&!annotated().some(r=>r.state==='需复验'&&r.binding?.path===project.watchReports[0])&&autoRows().every(r=>r.history.some(h=>h.generation===r.binding.id)))return
 clearTimeout(recheckTimer);recheckTimer=null
 if(!added&&snapshot===lastRun&&!permit.smart)return
 const pending=pendingTurn(turns)
 const delay=autoDelay({pending,ended:!!ended})
 pendingReason=pending?'正在等开发工具结束。15 秒无新变更后按文件快照复验。':'已发现关联变化，等待文件稳定后自动复验。'
 const id=round
 recheckTimer=setTimeout(()=>{
  recheckTimer=null
  if(id!==round||project?.snapshot!==snapshot||!permit?.automatic||paused)return
  if(pendingTurn(turns)){
   timeoutWarning=true
   push('未收到结束通知','仅按稳定的文件快照复验，不代表开发工具已结束。')
  }
  void executeChecks(true)
 },delay)
 refreshRunStatus()
}
async function executeChecks(automatic=false){
 if(executing||!permit||!project||paused||relayActive())return
 const set=autoRows(),rev=project.snapshot,tree=project.worktree
 approvedBase=null
 const unbound=permit.smart?requirements.filter(needsMatch):[]
 if((!permit.kind&&!set.length&&!unbound.length)||!project.complete){runText='请先关联当前报告的用例，并确认项目快照完整。';draw();return}
 clearTimeout(recheckTimer);recheckTimer=null;executing=true;deferred=false
 const token=round,entry=permit.entry
 // Consume manual registrations before any IPC or file-watcher callback.
 // A canceled or invalid retry must not leave an earlier pass as the latest result.
 const plans=set.map(r=>{
  const b=r.binding
  b.waiting=false
  const marker={at:now(),state:'待补证',test:b.test,paths:b.paths,generation:b.id,reason:'本轮尚未取得可采信的运行结果。',ref:snap(project,b.paths),runId:uuid()}
  r.history.push(marker)
  r.history=r.history.slice(-50)
  return [r,b.id,marker]
 })
 lastRun=rev
 push(automatic?'自动开始复验':'开始本机验收',entry+' · '+(set.length+unbound.length)+' 项要求')
 draw()
 try{
  const outcome=await host.runChecks(tree,rev,automatic)
  if(token!==round||project?.worktree!==tree)return
  if(outcome?.cancel){runText='测试已停止。';return}
  if(outcome?.revoked)permit=null
  if(!outcome?.report||outcome.worktree!==tree||outcome.report.path!==project.watchReports[0]){
   throw Error(outcome.error||'未取得本次运行的新报告。')
  }
  seen.add(reportKey(outcome.report))
  const report=addReport(outcome.report,'项目报告')
  const blocked=evaluateReport(report,outcome)
  if(blocked||rev!==outcome.snapshot||project.snapshot!==rev){
   throw Error(blocked||'项目在运行期间发生了变化，不能沿用本轮结果。')
  }
  if(permit?.smart)linkFresh(report,unbound,plans)
  const runId=uuid(),unmatched=unbound.filter(r=>!r.retired&&!r.binding).map(r=>r.title)
  for(const [r,bid,marker] of plans){
   if(r.retired||r.binding?.id!==bid)continue
   r.history=r.history.filter(h=>h!==marker)
   const rows=report.cases.filter(c=>c.name===r.binding.test)
   if(!rows.length&&r.source==='源码示例'&&['gradle','maven'].includes(permit?.kind)){
    const alias=report.cases.filter(c=>c.name===r.binding.test+'()')
    if(alias.length===1&&alias[0].eligible){
     r.binding.test=alias[0].name;rows.push(alias[0])
    }
   }
   const ref=snap(outcome,r.binding.paths)
   if(!rows.length){
    r.history.push({at:outcome.at,state:'待补证',test:r.binding.test,paths:r.binding.paths,generation:bid,reason:'本次执行未包含该用例，请核对测试范围。',ref,runId})
    r.binding.waiting=false;unmatched.push(r.title)
   }else newReceipt(r,report,ref,runId,outcome.at)
  }
  const scoped=annotated().filter(r=>plans.some(([item])=>item.id===r.id))
  const failed=scoped.filter(r=>r.state==='未通过')
  const verified=scoped.filter(r=>r.state==='已验证')
  const issues=report.cases.filter(c=>['执行错误','未通过'].includes(c.state)).length
  runText=`${stamp(outcome.at)} · ${verified.length} 项已验证，${failed.length} 项未通过${unmatched.length?'，'+unmatched.length+' 项未匹配':''}${issues>failed.length?'。报告还有其他失败，请查看明细。':''}`
  if(permit?.kind){
   if(outcome.ok&&outcome.exitCode===0&&!issues)approvedBase=outcome.snapshot
   const skipped=report.cases.filter(c=>c.state==='已跳过'||c.state==='待确认').length
   const yes=report.cases.filter(c=>c.state==='无失败标记').length
   runText=frameworks[permit.kind]+' · 共 '+report.cases.length+' 项，'+yes+' 项通过，'+issues+' 项失败'+(skipped?'，'+skipped+' 项跳过或待核对':'')+(plans.length||unmatched.length?'。关联要求已验证 '+verified.length+' 项。':'。请在测试报告查看明细。')
   if(!failed.length&&issues)host.notify(issues)
  }
  push('复验结束',runText)
  if(failed.length){focused=failed[0].id;host.notify(failed.length)}
  if(!todo().length)filter='all'
 }catch(err){
  if(token===round){runText=err.message||'运行被中断，请检查报告。';push('本轮未确认',runText)}
 }finally{
  if(token===round){
   executing=false
   prevAlerts=new Set(annotated().filter(r=>['需复验','未通过'].includes(r.state)).map(r=>r.id+r.state))
   draw()
   if(deferred&&permit?.automatic)scheduleUpdates(true,false,false,true)
  }
 }
}
let conversation=false
function casePlan(rows){
 return rows.filter(r=>!r.retired).map(r=>r.title+'\n'+generateCases(r.title).map((t,n)=>`${n+1}. ${t.name}\n前置　${t.setup}\n操作　${t.action}\n预期　${t.expected}`).join('\n')).join('\n\n')
}
function caseDetails(r){
 if(r.retired)return ''
 if(r.source==='源码示例')return '<p class="hint">验收依据来自源码文档，执行结果按生成的独立断言核对。</p>'
 const list=generateCases(r.title)
 return `<details class="casePlan"><summary>验收用例 · ${list.length} 条</summary><p class="hint">按要求自动生成，未逐条执行。通过状态只来自关联测试。</p>
 ${list.map((t,i)=>`<div class="caseSteps"><b>${i+1}. ${safe(t.name)}</b><p>前置　${safe(t.setup)}</p><p>操作　${safe(t.action)}</p><p>预期　${safe(t.expected)}</p></div>`).join('')}
 ${btn('copyCases','复制全部用例','copy','tiny soft')}</details>`
}
function addClear(raw,source){
 const d=draftFromPrompt(raw,requirements)
 if(d.accepted.length){
  const fresh=d.accepted.map(t=>requirement(t,t,source+' · 自动提取'))
  requirements.push(...fresh);filter='all';focused=fresh[0].id
  push('已自动整理要求',source+' · '+fresh.length+' 项，已生成 '+fresh.reduce((n,r)=>n+generateCases(r.title).length,0)+' 条验收用例。')
  for(const evt of events)if(evt.prompt&&!analyzePrompt(evt.prompt.raw,requirements).proposals.length){
   evt.hiddenPrompt=evt.prompt;evt.prompt=null
  }
 }
 return d
}
function collectExisting(){
 for(const evt of [...events].reverse()){
  const input=evt.prompt
  if(input?.direct&&!input.proposed)addClear(input.raw,input.source)
 }
}
function needsMatch(row){
 return !row.retired&&!row.binding&&row.skipReport!==project?.watchReports[0]
}
function readyForRun(){
 const bindings=autoRows()
 return permit?.smart?[...bindings,...requirements.filter(needsMatch)]:bindings
}
function linkFresh(report,unbound,plans){
 const ids=new Set(unbound.map(r=>r.id))
 const matches=matchCases(requirements,report.cases)
 for(const [id,test] of matches){
  const row=requirements.find(r=>r.id===id)
  if(!ids.has(id)||!needsMatch(row))continue
  row.binding={test,id:uuid(),path:report.path,paths:[],waiting:false}
  plans.push([row,row.binding.id,null])
  push('自动关联同名用例',row.title+' · '+report.path)
 }
}
function generateButton(){
 const first=groupsFor(requirements,project.files)[0]
 return first?btn('makeTests','生成可执行测试 · '+first.length+' 条','flask-conical','primary tiny'):''
}
function conversationPanel(){
 if(!project||paused||executing)return
 const rec=recommend(project.files,project.watchReports[0])
 const config=rec.entry?`<div class="inset"><b>${safe(rec.entry)}</b><p>测试报告　${safe(rec.report)}</p></div>`:`<p class="hint">${rec.count?'检测到多个测试入口，请选择一个。':'没有找到约定的测试入口，可手动选择或先整理要求。'}脚本应写入 ${safe(project.watchReports[0]||'结果.xml')}。</p>`
 modal('对话验收',`<p>${project.sources.length?'收到已接入工具的用户指令时，自动提取明确的新要求，生成用例。':'还没有接入开发工具。先连接，或直接粘贴要求试用。'}有歧义的内容、撤回和替换需你核对。可随时撤回自动加入的要求。</p>
 ${!project.sources.length?btn('sources','接入工具','plug','soft'):''}
 <h3>${conversation?'正在整理本轮对话':'选择本轮运行方式'}</h3>
 ${config}
 <p class="hint">自动模式只运行经你核对的入口。唯一同名的用例会自动关联，必须取得当前版本的新报告才计入验证。请确保名称与断言一致。未匹配的用例保留待补证。</p>
 <p class="hint">支持 Node.js、Python 3、Java 11 以上的测试入口。常规脚本输出 JUnit XML。标准命名的 Python 单元测试可自动生成报告。写出“calc.py 的 add(2,3) 应返回 5”一类要求时，清单可生成可执行测试。</p>
 <div class="actions prefsActions">${!conversation?btn('collect','仅自动整理','','soft'):btn('disableCollect','停止对话验收','','danger')}${btn('browseRunner','选择其他入口','','soft')}${rec.entry?btn('quickGrant','开启自动验收','play','primary'):''}</div>
 <details class="casePlan"><summary>只收到状态时怎么办？</summary><p>跨会话转交可能没有原文。可粘贴到清单，或让 Codex 在回答末尾列出验收要求。助手只提取指定段落供你核对，不自动采信回复。</p>${btn('copyProtocol','复制给 Codex 的说明','copy','soft tiny')}</details>
 ${retention&&requirements.length&&!permit?btn('freshRound','保留历史，另开一轮','','link tiny'):''}
 <div class="actions formActions">${btn('cancel','返回清单')}</div>`)
}
async function startSmart(kind){
 if(!project||paused||executing||batchBusy)return
 const rec=recommend(project.files,project.watchReports[0])
 const specs=kind==='generate'?groupsFor(requirements,project.files)[0]:null
 if(kind==='generate'&&!specs?.length)return hint('当前已没有待生成的可执行用例。')
 await chooseRunner(true,{kind,...rec,titles:specs?.map(t=>t.title)})
}
function afterAdding(){
 if(permit?.smart){scheduleUpdates(false,false,false,true);refreshRunStatus()}
}
function takeBreak(){
 conversation=false
 if(permit?.smart){clearAuto();void host.stopRunner(project.worktree)}
 close();draw();toast('已停止对话验收。')
}
function freshRound(){
 ask('保留历史，另开一轮？','原摘要留在本机，本轮从空清单开始，暂不留存。下次重新打开仍可恢复原摘要。','另开一轮',()=>{
  if(!project||permit||executing)return
  hasPrior=true;retention=false;lastSaved='';savingError=''
  conversation=false;requirements=[];events=[];focused='';draftText='';filter='all';prevAlerts.clear()
  turns.clear();arrivals.clear();go('tasks');conversationPanel()
 })
}


async function chooseRunner(automatic,options){
 if(!host?.chooseRunner||!project||paused||batchBusy||executing)return
 const tree=project.worktree
 if(!options&&!autoRows().length)return batch()
 batchBusy=true
 try{
  const res=await host.chooseRunner(tree,automatic,options)
  if(res.cancel||tree!==project?.worktree)return
  if(!res.ok)return hint(res.error)
  clearAuto()
  if(res.smart){
   const ready=await waitForSelection(()=>project?.worktree===tree&&project.watchReports[0]===res.report&&Object.hasOwn(project.files,res.entry))
   if(!ready||paused){void host.stopRunner(tree);return hint('项目状态未同步，已停止运行授权。')}
   conversation=true;collectExisting()
   for(const row of requirements)if(row.binding)row.binding.waiting=false
   push('对话验收已开启',res.entry+' · '+res.runtimeLabel)
  }
  permit=res
  close();go('tasks')
  if(readyForRun().length)await executeChecks(false)
 }finally{batchBusy=false}
}
function enableHistory(){
 retention=true;lastSaved='';savingError='';close();draw();toast('已开启本机留存。')
}
// Source plans never supply a command. The native process keeps every script,
// verifies the snapshot again on save and asks before executing a build.
async function inspectProject(){
 if(!project||!host?.scanSource||paused||executing||batchBusy)return
 const {worktree:tree,snapshot:version}=project
 modal('源码分析','<div id="readingSource"><p>正在核对业务分支、文档示例与已有断言…</p><p class="hint">仅在本机静态读取当前项目，分析不会运行项目代码。</p></div>')
 const target=$('#readingSource')
 const result=await host.scanSource(tree,version).catch(()=>({ok:false}))
 if(!panel.open||target!==$('#readingSource')||project?.worktree!==tree)return
 if(!result.ok||project.snapshot!==version)return hint(result.error||'分析未完成，请刷新项目后重试。')
 reviewSource(result.view,{safe,modal,btn,pick,panel,hint,copy,submit:async ids=>{
  if(batchBusy)return
  if(ids.length+requirements.filter(r=>!r.retired).length>120)return hint('请缩小选择范围，本轮上限为 120 项。')
  if(!project||paused||project.worktree!==tree||project.snapshot!==version)return hint('项目已变化，请重新分析。')
  batchBusy=true
  try{
   const response=await host.generateSource(tree,version,ids)
   if(response.cancel||tree!==project?.worktree)return
   if(!response.ok)return hint(response.error)
   const ready=await waitForSelection(()=>project?.worktree===tree&&response.written.every(f=>Object.hasOwn(project.files,f)))
   if(!ready)return hint('已生成文件，项目状态尚未更新。请刷新后再运行。')
   const type=response.links[0].kind
   const kind=type==='pytest'?'pytest':detectFrameworks(project.files).find(k=>k!=='pytest')
   const entries=[]
   for(const link of response.links){
    const title=link.title
    if(requirements.some(r=>r.title===title&&!r.retired))continue
    const desc=link.file+' 第 '+link.line+' 行 · '+link.reason+'。生成文件 '+link.script
    const r=requirement(title,desc,'源码示例')
    if(kind)r.binding={id:uuid(),path:frameworkPath(kind),test:link.test,paths:[],waiting:false}
    requirements.push(r);entries.push([r,link.test])
   }
   if(entries.length)focused=entries[0][0].id
   filter='all'
   push('已生成可执行测试',response.links.length+' 条断言 · '+response.written.join('、'))
   close();go('tasks')
   if(kind)frameworkPanel(kind,response.written,entries)
   else toast('已生成测试，请使用项目原有方式运行。')
  }catch{hint('请检查文件和项目状态后再试。')}
  finally{batchBusy=false}
 }})
}
const frameworkPath=kind=>(kind==='maven'?'target/':'')+'验收助手-'+kind+'.xml'
function frameworkPanel(preferred,files=[],entries=[]){
 if(!project||paused||executing)return
 const choices=detectFrameworks(project.files)
 const chosen=choices.includes(preferred)?preferred:choices[0]
 if(!chosen)return modal('工程测试',`<p>未检测到 Maven、Gradle 或 pytest 工程。请打开包含构建配置或 Python 测试的根目录。普通脚本仍可以使用对话验收。</p>${btn('cancel','返回清单','','soft')}`)
 const picker=choices.length>1?pick('frameworkKind',choices.map(k=>[k,frameworks[k]]),chosen,'测试工具'):`<b>${frameworks[chosen]}</b>`
 const tree=project.worktree
 modal('工程测试',`<div class="frameworkPanel">
 ${files.length?`<div class="inset"><b>已写入 ${files.length} 个测试文件</b><small>${safe(files.join('、'))}</small></div>`:''}
 <div class="frameworkPicker">${picker}</div>
 <p id="frameworkHelp"></p>
 <p class="hint">仅运行当前工程的测试任务。授权后立即运行，文件变化后自动复验。工程代码与依赖可能读写文件或访问网络，首次构建可能需要下载依赖。</p>
 <div class="actions formActions">${btn('cancel','暂不运行') }${btn('runSuite','使用默认环境','play','primary')}</div>
 <h3>使用其他环境</h3><p id="chooseTool" class="hint"></p>
 <div class="actions">${btn('pickToolDir','选择安装目录','folder-open','soft')}${btn('pickTool','选择可执行文件','','soft')}</div>
 </div>`)
 const kind=()=>$('#frameworkKind')?.value||chosen
 function display(){
  const k=kind()
  $('#frameworkHelp').textContent=frameworks[k]+' 将运行整套测试，写入 '+frameworkPath(k)+'。'
  $('#chooseTool').textContent=k==='pytest'?'可选择装有 pytest 的虚拟环境目录或 Python 解释器。请核对依赖。':'可选择完整发行版目录或 '+(k==='maven'?'mvn':'gradle')+' 文件。需要 JDK 17 或更高版本，使用独立临时目录，不使用项目启动脚本。'
 }
 display()
 if($('#frameworkKind'))$('#frameworkKind').onchange=display
 const launch=async custom=>{
  if(batchBusy||tree!==project?.worktree||paused||executing)return
  const k=kind()
  batchBusy=true
  try{
   const res=await host.grantFramework(tree,k,custom)
   if(res.cancel||project?.worktree!==tree)return
   if(!res.ok)return hint(res.error)
   clearAuto()
   const ready=await waitForSelection(()=>project?.worktree===tree&&project.watchReports[0]===res.report&&Object.hasOwn(project.files,res.entry))
   if(!ready||paused){void host.stopRunner(tree);return hint('项目状态未同步，已停止运行授权。')}
   for(const [r,test] of entries)if(!r.retired&&r.binding?.test===test)r.binding.path=res.report
   for(const row of requirements)if(row.binding)row.binding.waiting=false
   permit=res;conversation=true;collectExisting()
   push('工程测试已开启',res.runtimeLabel+' · '+res.entry)
   close();go('tasks')
   await executeChecks(false)
  }catch{hint('无法启动工程，请检查安装路径与测试环境。')}
  finally{batchBusy=false}
 }
 $('[data-act=runSuite]').onclick=()=>launch(false)
 $('[data-act=pickToolDir]').onclick=()=>launch('directory')
 $('[data-act=pickTool]').onclick=()=>launch('file')
}
// AI work is delegated to the editor already running in this workspace.
// Only a complete local suite receipt updates the checklist.
let projectMode=null,settingUp=false
const autoSupported=()=>host?.autoControl&&/^Mac/.test(navigator.platform)
const autoLabels={restoring:'正在恢复设置',preparing:'正在核对基准',building:'正在运行工程测试',measured:'已取得工程报告',ready:'自动验收已就绪',attention:'需要核对工程',invalid:'自动验收已暂停'}
function automaticState(data){
 if(project?.worktree!==data.tree)return
 if(data.phase==='off'){
  projectMode=null;conversation=false;relay=null;clearAuto()
  push('已关闭自动验收',data.detail);draw();return
 }
 if(!projectMode)clearAuto()
 projectMode={...projectMode,...data,receipt:undefined}
 if(data.phase==='invalid'){relay=null;conversation=false}
 else conversation=true
 if(data.receipt?.report&&data.receipt.confirmedVersion&&data.receipt.worktree===data.tree){
  const r=data.receipt
  seen.add(reportKey(r.report))
  const report=addReport(r.report,'项目报告')
  const runId=uuid()
  for(const row of autoRows())newReceipt(row,report,snap(r,row.binding.paths),runId,r.at)
 }
 if(!['measured','preparing'].includes(data.phase))push(autoLabels[data.phase],data.detail)
 draw()
}
function autoBar(){
 const a=projectMode
 if(!a||paused)return ''
 const working=relayActive()
 const title=working?'本项目自动验收中':autoLabels[a.phase]
 const info=working?'本轮结束后将继续等候新任务。':a.detail
 const context=a.phase==='ready'?`<small>${safe(a.runtimeLabel)} · ${a.allowRepair?'每轮最多修复一次':'仅自动补测'}${a.cached?' · 已恢复上次通过的基准':''}</small>${memoryLabel(a)}`:''
 return `<div class="flowBar projectAuto"><div class="fill"><h3>${safe(title)}</h3><p id="runNote">${safe(info)}</p>${context}</div>
 <div class="actions">${a.phase==='attention'?btn('autoRetry','重新检查','rotate-cw','tiny soft'):''}${a.phase==='invalid'?btn('autoSetup','重新授权','plug','tiny primary'):''}${btn('autoManage','自动验收设置','settings-2','tiny soft')}</div></div>`
}
function memoryLabel(a){
 const lines=[a.mutation?'变异测试与自动补强已开启':'',a.isolated?'独立隔离测试已开启':'',a.planning?'开发前独立规划已开启':'',a.independent?'独立 AI 审查已开启':'',a.memory?'已记住 '+Number(a.memoryCount||0)+' 条业务规则':'',a.compare?'旧会话核对已开启':'',a.persistComparison?'跨会话自动恢复已开启':'',a.memoryNotice].filter(Boolean)
 return lines.length?`<small>${safe(lines.join(' · '))}</small>`:''
}
async function showMemories(){
 if(!project||!projectMode?.memory)return
 const tree=project.worktree
 const current=title=>panel.open&&title===$('#panelTitle')&&tree===project?.worktree&&projectMode?.memory
 const title=$('#panelTitle')
 const result=await host.autoControl(tree,'rules').catch(()=>null)
 if(!current(title))return
 if(!result?.ok||!result.library)return hint(result?.error||'暂时不能读取规则库。')
 let library=result.library,query='',saving=false
 const date=at=>new Date(at).toLocaleString('zh-CN',{hour12:false})
 const on=(act,fn)=>panel.querySelectorAll(`[data-act="${act}"]`).forEach(button=>{
  button.onclick=event=>{event.stopPropagation();if(!saving)fn(library.items.find(r=>r.id===button.dataset.key))}
 })
 const states=r=>[r.enabled?'已启用':'已停用',r.confirmed?'已确认':'待确认',
  r.evidenced?'已关联用例':r.tests.length?'需复核':'待补证'].join(' · ')
 const footer=buttons=>`<div class="actions formActions">${btn('backRules','返回规则库')}${buttons}</div>`
 const page=(name,body,buttons)=>{
  modal(name,body+footer(buttons))
  on('backRules',list)
 }
 const save=async(action,row,fields={})=>{
  const title=$('#panelTitle')
  if(saving||!current(title))return
  if(relayActive())return hint('本轮结束后再修改业务规则。')
  const clear=action==='clearMemory'
  const payload={libraryVersion:library.version}
  if(!clear)Object.assign(payload,{action},row?{id:row.id,version:row.version}:{},fields)
  saving=true
  const res=await host.autoControl(tree,clear?action:'changeRule',payload).catch(()=>null)
  saving=false
  if(!current(title))return
  if(!res?.ok||!res.library)return hint(res?.error||'未能保存，请刷新规则库。')
  library=res.library
  if(clear){
   relay=null;close();draw();toast('已清空本项目业务规则。');return
  }
  if(['add','edit'].includes(action))query=''
  list()
 }
 const edit=row=>{
  page(row?'编辑业务规则':'新增业务规则',`<label class="field" for="ruleText">适用条件与预期结果</label>
  <textarea id="ruleText" rows="4" maxlength="200" placeholder="例如，订单付款后七天内可申请退款。">${safe(row?.summary)}</textarea>
  <p class="hint">请用中文写一条规则，限 200 字。请勿填写个人信息、密钥或代码。${row?'修改内容后需重新确认，原用例须复核后再关联。':'保存后可关联已通过的用例。'}</p>`,btn('saveRule','保存规则','','primary'))
  $('#ruleText').focus()
  on('saveRule',()=>save(row?'edit':'add',row,{summary:$('#ruleText').value.trim()}))
 }
 const remove=row=>{
  page(row?'删除这条业务规则？':'清空本项目全部业务规则？',`<p>${row?safe(row.summary):'将删除 '+library.items.length+' 条规则，包括已停用及搜索结果之外的规则。'}</p>
   <p class="hint">关联信息和修订历史将一并删除，无法撤销。项目文件不受影响。后续验收可能再次记录同一规则，如需保留但暂停使用，请选择停用。</p>`,
   btn('continue',row?'确认删除':'确认清空','','danger'))
  on('continue',()=>save(row?'delete':'clearMemory',row))
 }
 const bind=row=>{
  const method=name=>name.replace(/\(\)$/,'')
  const selected=new Set(row.tests.map(method))
  const used=new Set(library.items.filter(r=>r!==row).flatMap(r=>r.tests.map(method)))
  const names=[...new Set((library.candidates||[]).map(method))].filter(n=>!used.has(n))
  const choices=names.map((n,i)=>`<label class="checkline"><input type="checkbox" value="${i}" ${selected.has(n)?'checked':''}><span>${safe(n)}</span></label>`).join('')
  page('核对关联用例',`<b>${safe(row.summary)}</b>
   <p class="hint">仅列出当前完整通过报告中名称唯一、未跳过且未关联其他规则的用例。请确认用例确实覆盖这条规则。最多选择 20 项，保存将替换原关联并确认规则。</p>
   ${row.tests.length?'<small>原关联　'+safe(row.tests.join('、'))+'</small>':''}
   ${choices?`<input id="findTest" type="search" class="ruleSearch" placeholder="搜索用例名" aria-label="搜索用例名">
    <div id="ruleTests" class="scrollList">${choices}</div><small id="chosenTests" aria-live="polite"></small>`
    :'<p class="inset">尚无可关联用例。请检查当前工程报告或已有绑定。</p>'}`,
    (row.tests.length?btn('unbindRule','解除全部关联','','danger'):'')+(choices?btn('saveBindings','确认关联','','primary'):''))
  on('unbindRule',()=>save('unbind',row))
  if(!choices)return
  const chosen=()=>$$('#ruleTests input:checked').map(input=>names[Number(input.value)])
  const update=()=>{
   const q=$('#findTest').value.trim().toLowerCase()
   let visible=0
   $$('#ruleTests label').forEach((label,i)=>{
    label.hidden=!names[i].toLowerCase().includes(q)
    if(!label.hidden)visible++
   })
   const count=chosen().length
   $('#chosenTests').textContent=`匹配 ${visible} 项 · 已选 ${count} 项，包括搜索隐藏项`
   $('[data-act=saveBindings]').disabled=!count||count>20
  }
  $('#findTest').oninput=update
  $('#ruleTests').onchange=update
  update()
  on('saveBindings',()=>save('bind',row,{tests:chosen()}))
 }
 function list(){
  const active=library.items.filter(r=>r.enabled).length,locked=relayActive()
  const rows=library.items.map(r=>{
   const action=(a,t,c='')=>btn(a,t,'','tiny '+c,r.id)
   const history=r.history.map(h=>`<div><small>第 ${h.version} 版 · ${safe(date(h.updatedAt))} · ${states(h)}</small><p>${safe(h.summary)}</p><small>${safe(h.tests.join('、'))}</small></div>`).join('')
   return `<li><div class="actions ruleFlags">${r.enabled?'':badge('已停用')}${r.confirmed?badge('已确认'):badge('待确认')}${r.evidenced?'':badge(r.tests.length?'需复核':'待补证')}<small>${r.source==='manual'?'手动新增':'来自验收'} · 第 ${r.version} 版</small></div>
    <b>${safe(r.summary)}</b>
    ${r.tests.length?'<small>'+(r.evidenced?'关联用例':'原用例，尚需复核')+'　'+safe(r.tests.join('、'))+'</small>':''}
    <small>记录于 ${safe(date(r.at))}${r.version>1?' · 更新于 '+safe(date(r.updatedAt)):''}</small>
    ${history?`<details class="ruleHistory"><summary>近期修订（${r.history.length}）</summary>${history}</details>`:''}
    ${locked?'':`<div class="actions ruleActions">${r.confirmed?'':action('confirmRule','确认规则','soft')}${action('editRule','编辑')}${action('bindRule','关联用例')}${action('toggleRule',r.enabled?'停用':'恢复')}${action('deleteRule','删除','danger')}</div>`}
   </li>`
  }).join('')
  modal('项目业务规则库',`<div class="row"><b>已启用 ${active} 条 · 共 ${library.items.length} / ${library.limit} 条</b>
   <div class="actions">${btn('memories','刷新','rotate-cw','tiny')}${locked?'':btn('addRule','新增规则','','primary tiny')}</div></div>
   <p class="hint">已启用的规则用于后续审查。确认代表认可业务描述，用例是否通过以最新报告为准。${locked?'本轮结束后可编辑。':''}${library.items.length>=library.limit?'已达到容量上限，请先清理旧规则。':''}</p>
   ${rows?`<input type="search" id="ruleQuery" class="ruleSearch" aria-label="搜索业务规则" placeholder="搜索规则、状态或用例名" value="${safe(query)}">
   <ol class="memoryList">${rows}</ol><p id="ruleEmpty" hidden>没有匹配的规则。</p>`:'<p class="inset">还没有规则。可以手动新增，或等待验收通过后自动记录。</p>'}
   <div class="actions formActions">${rows&&!locked?btn('clearMemory','清空规则库','','danger'):''}${btn('autoManage','返回设置','','soft')}</div>`)
  if(rows){
   const filterRules=()=>{
    query=$('#ruleQuery').value
    const q=query.trim().toLowerCase()
    let count=0
    $$('.memoryList li').forEach((li,i)=>{
     const r=library.items[i]
     li.hidden=![r.summary,states(r),...r.tests].join(' ').toLowerCase().includes(q)
     if(!li.hidden)count++
    })
    $('#ruleEmpty').hidden=!!count
   }
   $('#ruleQuery').oninput=filterRules
   filterRules()
  }
  on('addRule',edit);on('editRule',edit);on('bindRule',bind)
  on('confirmRule',row=>save('confirm',row))
  on('toggleRule',row=>save(row.enabled?'disable':'enable',row))
  on('deleteRule',remove);on('clearMemory',remove)
 }
 list()
}
function manageAuto(){
 if(!projectMode||!project)return
 const a=projectMode
 modal('自动验收设置',`<div class="inset"><b>${safe(tLabel(project.root))}</b><p>${safe(autoLabels[a.phase])}</p><small>${safe(a.runtimeLabel||'请检查本机配置')}${a.allowRepair?' · 每轮最多修复一次':''}</small>${memoryLabel(a)}</div>
 <p>仅在此项目使用。打开项目或收到可信的 Codex 启动与提交事件时，助手可自动启动。补测和修复由原会话按你的要求完成。暂停跟踪可暂时停用。</p>
 <div class="actions prefsActions">${!relayActive()?btn('changeAuto','调整授权','','soft'):''}${a.memory?btn('memories','管理业务规则','','soft'):''}</div>
 ${a.phase==='ready'&&(a.independent||a.memory)&&!relayActive()?`<p class="hint">转交工具可用本轮指纹核对旧会话，不读取历史消息。下方开关仅本次打开有效。${a.persistComparison?'重启后将恢复核对。长期停用请调整授权。':'要在重启后自动恢复，请调整授权。'}</p><div class="actions prefsActions">${btn('comparison',a.compare?'本次停用旧会话核对':'本次核对旧会话','','soft')}</div>`:''}
 <div class="actions prefsActions">${btn('autoForget','撤销项目授权','unplug','danger')}${btn('runSettings','查看本机留存','settings-2','soft')}</div>
 <p class="hint">撤销会停止当前测试，清除本机自动执行设置和项目业务记忆。保留项目接入和已有文件，需要时可从接入工具中单独移除。</p>
 <div class="actions formActions">${btn('cancel','返回清单','','primary')}</div>`)
}
async function setupAuto(change=false){
 if(!project||!autoSupported()||settingUp||paused||executing||relayActive())return
 if(!change&&projectMode&&projectMode.phase!=='invalid')return manageAuto()
 const tree=project.worktree,choices=detectFrameworks(project.files)
 if(!choices.length)return modal('Codex 自动验收',`<p>请打开包含 Maven、Gradle 或 pytest 测试的工程根目录。单文件脚本可使用对话验收。</p>${btn('cancel','返回清单','','primary')}`)
 modal('Codex 自动验收','<p id="checkingAuto">正在识别编程工具和工程入口…</p>')
 const slot=$('#checkingAuto')
 const res=await host.connections(tree).catch(()=>({ok:false}))
 if(!slot||slot!==$('#checkingAuto')||project?.worktree!==tree)return
 const client=res.values?.find(c=>c.source==='codex')
 if(!client||client.state==='conflict')return modal('无法完成自动接入',`<p>${safe(client?.message||res.error||'无法读取接入配置，请检查文件与权限。')}</p>
 <div class="actions formActions">${btn('cancel','返回清单')}${btn('sources','接入工具','plug','soft')}${btn('autoSetup','重试','rotate-cw','primary')}</div>`)
 const connected=client.sessionReady&&client.remembered&&project.sources.includes('codex')
 modal('Codex 自动验收',`<div class="firstRun">
 <p>为 <b>${safe(tLabel(project.root))}</b> 设置一次，以后直接在 Codex 提开发需求。</p>
 <div class="setupItem">${I('plug')}<div><h3>1　接入当前项目</h3><p id="autoSource">${connected?'通知配置已就绪。若刚变更配置，请在 Codex 审核。':'助手将合并项目通知。首次需在 Codex 核对并信任会话启动、指令提交和结束通知。'}</p></div></div>
 <div class="setupItem">${I('flask-conical')}<div><h3>2　自动核对测试基准</h3>
 ${choices.length>1?pick('autoTool',choices.map(k=>[k,frameworks[k]]),choices[0],'自动验收工具'):''}
 <p id="envNote"></p>
 <details id="manualJvm" hidden><summary>手动填写安装位置</summary>
 <label class="field" for="jvmPath">发行版目录或启动文件的完整路径</label>
 <input id="jvmPath" type="text" autocomplete="off" spellcheck="false" maxlength="2048">
 <div class="actions prefsActions">${btn('setupLocation','使用此路径开启','','soft')}</div></details></div></div>
 <div class="setupItem">${I('wand-sparkles')}<div><h3>3　自动接收下一次任务</h3><p>原会话补写测试，助手运行并核对结果。普通问答不触发修复。成功后自动等待下一轮。</p></div></div>
 <label class="checkline"><input id="autoRepair" type="checkbox"><span>允许新增用例失败时，反馈用例名并请原会话修复一次。每轮最多一次，不允许改动测试。</span></label>
 <label class="checkline"><input id="autoIndependent" type="checkbox"><span><b>独立 AI 审查</b>　开发后审查一次，临时连接失败可在时限内重连一次。使用本机 Codex 的登录与额度，将已核对的需求、必要的代码与测试片段、启用的业务摘要发送给模型服务。只读审查，不会自行改代码。</span></label>
 <label class="checkline"><input id="autoPlanning" type="checkbox" disabled><span><b>开发前独立规划</b>　需先开启独立审查。每轮额外调用一次 Codex，以原文和可核对的历史规则拟定场景，不提前提示开发会话。提交时可能等待约一分钟。开启跨会话恢复后，也允许接入的发送工具提前提交本轮原文。</span></label>
 <label class="checkline"><input id="autoIsolated" type="checkbox" disabled><span><b>独立隔离测试</b>　仅限 Mac 上的单模块 Maven 工程。开启开发前规划后，额外调用 Codex 根据项目公开接口编写独立断言。系统沙箱内编译运行，不把测试写入工程。允许修复时，复现的失败会反馈给原会话。</span></label>
 <label class="checkline"><input id="autoMutation" type="checkbox" disabled><span><b>变异测试与自动补强</b>　需先开启独立隔离测试。在临时副本采集独立断言实际执行的位置和判断方向，每轮只验证已命中的最多 3 处变化。优先用本机规则补强，必要时额外请求一次 Codex。人为变化不会触发修复。</span></label>
 <label class="checkline"><input id="autoMemory" type="checkbox"><span><b>项目业务规则库</b>　在本机保存最多 100 条规则、关联用例名、时间和最近 5 版历史。可手动维护。关闭后重新授权将清空本项目规则库。</span></label>
 <label class="checkline"><input id="autoPersistComparison" type="checkbox" disabled><span><b>跨会话自动恢复</b>　需先开启独立审查或规则库。重启后仍允许转交工具用本轮指纹唤醒助手，核对本项目的会话引文。不会读取历史消息。</span></label>
 <p class="hint">仅在可信项目开启。授权保存在本机，可随时撤销。Codex 首次审核后请新开或恢复会话。</p>
 <div class="actions prefsActions">${btn('setupDefault','使用默认环境开启','play','primary')}${btn('setupDirectory','选择安装目录','folder-open','soft')}${btn('setupFile','选择可执行文件','','link')}</div></div>`)
 if(change){
  if($('#autoTool')&&choices.includes(projectMode.kind))$('#autoTool').value=projectMode.kind
  $('#autoRepair').checked=!!projectMode.allowRepair
  $('#autoIndependent').checked=!!projectMode.independent
  $('#autoMemory').checked=!!projectMode.memory
  $('#autoPlanning').checked=!!projectMode.planning
  $('#autoIsolated').checked=!!projectMode.isolated
  $('#autoMutation').checked=!!projectMode.mutation
  $('#autoPersistComparison').checked=!!projectMode.persistComparison
 }
 const updateComparison=()=>{
  const plan=$('#autoPlanning')
  plan.disabled=!$('#autoIndependent').checked
  if(plan.disabled)plan.checked=false
  const isolate=$('#autoIsolated')
  isolate.disabled=!plan.checked||($('#autoTool')?.value||choices[0])!=='maven'
  if(isolate.disabled)isolate.checked=false
  const mutation=$('#autoMutation')
  mutation.disabled=!isolate.checked
  if(mutation.disabled)mutation.checked=false
  const option=$('#autoPersistComparison')
  option.disabled=!$('#autoIndependent').checked&&!$('#autoMemory').checked
  if(option.disabled)option.checked=false
 }
 $('#autoIsolated').onchange=$('#autoPlanning').onchange=$('#autoIndependent').onchange=$('#autoMemory').onchange=updateComparison
 updateComparison()
 const kind=()=>$('#autoTool')?.value||choices[0]
 const update=()=>{
  $('#manualJvm').hidden=kind()==='pytest'
  $('#jvmPath').value=''
  $('#jvmPath').placeholder=kind()==='maven'?'/opt/homebrew/bin/mvn':'/opt/homebrew/bin/gradle'
  $('#envNote').textContent=frameworks[kind()]+' · '+(kind()==='pytest'?'也可选已安装 pytest 的虚拟环境目录。':'也可选本机完整发行版目录，需 JDK 17 或更高版本。')
 }
 if($('#autoTool'))$('#autoTool').onchange=()=>{updateComparison();update()}
 update()
 let linked=!!connected,longPrompt=!!client.planningReady
 const launch=async custom=>{
  if(settingUp||!panel.open||project?.worktree!==tree)return
  const repair=$('#autoRepair').checked,k=kind(),independent=$('#autoIndependent').checked,memory=$('#autoMemory').checked
  const planning=independent&&$('#autoPlanning').checked
  const isolated=planning&&k==='maven'&&$('#autoIsolated').checked
  const location=custom==='location'?$('#jvmPath').value.trim():''
  if(custom==='location'&&(k==='pytest'||!location.startsWith('/')))return hint('请填写以斜杠开头的完整安装路径。')
  const mutation=isolated&&$('#autoMutation').checked
  const persistComparison=(independent||memory)&&$('#autoPersistComparison').checked
  settingUp=true
  try{
   if(!linked||planning&&!longPrompt){
    const answer=await host.changeConnection({action:'enable',tree,revision:client.revision,source:'codex',sessionStart:true,planning})
    if(answer.cancel||tree!==project?.worktree)return
    if(!answer.ok)return hint(answer.error)
    linked=true;longPrompt=longPrompt||planning
    if($('#autoSource'))$('#autoSource').textContent='已配置。请回到 Codex 审核启动、提交与结束通知。'
   }
   const answer=await host.grantFramework(tree,k,custom,{remember:true,allowRepair:repair,independent,memory,persistComparison,planning,isolated,mutation,...(location?{location}:{})})
   if(answer.cancel||tree!==project?.worktree)return
   if(!answer.ok)return hint(answer.error)
   close();go('tasks')
   toast('已保存项目设置。请确认 Codex 已信任项目通知。')
  }catch{hint('未能完成设置，请核对接入与运行环境。')}
  finally{settingUp=false}
 }
 $('[data-act=setupLocation]').onclick=()=>launch('location')
 $('[data-act=setupDefault]').onclick=()=>launch(false)
 $('[data-act=setupDirectory]').onclick=()=>launch('directory')
 $('[data-act=setupFile]').onclick=()=>launch('file')
}


let relay=null,approvedBase=null
const relayTitles={mutating:'正在核对测试检出能力',isolating:'正在独立隔离测试',planning:'正在拟定独立验收方案',prepared:'开发前方案已生成',checking:'正在独立审查',armed:'等待开发任务',writing:'正在分析和补测',testing:'正在验证新增用例',repair:'已反馈，等待修复',retesting:'正在独立复验',complete:'协作验收通过',review:'协作需要核对',stopped:'协作已停止'}
const relayActive=()=>relay&&['armed','planning','prepared','writing','testing','checking','isolating','mutating','repair','retesting'].includes(relay.phase)
const relaySources=()=>['codex','claude'].filter(k=>project?.sources.includes(k))
function requestLabel(request){
 if(request?.origin==='sender'){
  if(request.prepared)return '发送前原文与会话引文一致'
  if(request.fingerprint)return '会话引文与发送端指纹一致'
  if(request.comparison==='changed')return '发送端与引文不一致'
  if(request.comparison==='same')return '发送端原文与引文一致'
  return '发送端原文，未取得引文'
 }
 return request?.origin==='direct'?'提交原文':'会话引文，未核实原文'
}
function coverageView(c){
 if(!c)return ''
 if(!c.verified)return '<p>未能核实执行路径，本次不计算变异检出率。</p>'
 const omitted=(c.omitted||[]).map(r=>'<li><b>'+safe(r.label)+'</b><div>'+safe(r.reason)+
  '<small>'+safe(r.file)+' · '+safe(r.method)+' · 第 '+Number(r.line)+' 行</small></div></li>').join('')
 const brief='候选 '+Number(c.candidates)+' 处，已定位 '+Number(c.mapped)+' 处，实际命中 '+Number(c.reached)+' 处，选取 '+Number(c.selected)+' 处验证。'
 const stats='未能定位 '+Number(c.unmapped)+' 处 · 未命中 '+Number(c.notReached)+' 处 · 按业务约定排除 '+Number(c.irrelevant)+' 处 · 受本轮预算限制 '+Number(c.limited)+' 处'
 return '<div class="pathSummary"><strong>'+brief+'</strong><small>'+stats+'</small>'+
  (omitted?'<details><summary>查看未定位、未命中和业务排除项</summary><ul>'+omitted+'</ul></details>':'')+'</div>'
}
function pathView(row){
 if(!row.executed?.length)return ''
 const list=cases=>cases?.length?'第 '+cases.map(Number).join('、')+' 项':'未观察到'
 const branches=row.yes?.length||row.no?.length?' · 条件成立 '+list(row.yes)+' · 条件不成立 '+list(row.no):''
 return '<small class="pathEvidence">原断言命中 '+list(row.executed)+branches+'</small>'
}
function mutationView(){
 const proof=relay.isolated,m=proof?.mutation
 if(!m)return ''
 const labels={profiling:'正在采集执行路径',testing:'正在验证',strengthening:'正在补强',rechecking:'正在复测',done:'已核对',incomplete:'未完成'}
 const items=m.items||[],detected=m.initial+m.improved
 const rows=items.map(r=>{
  const hit=r.initial==='detected',improved=r.after==='detected'
  const result=hit?'首次检出':improved?'补强后检出':r.initial==='unknown'||r.after==='unknown'?'未能判定':'未检出'
  const via=hit?r.hits:r.extraHits
  const names=via?.length?' · '+(hit?'原断言':'补强断言')+'第 '+via.map(Number).join('、')+' 项':''
  const trail=r.initial==='survived'&&r.after?' · 首次未检出':''
  return '<li><b class="'+(hit||improved?'bound':'unresolved')+'">'+result+'</b><div>'+safe(r.label)+
   '<small>'+safe(r.file)+' · '+safe(r.method)+' · 第 '+Number(r.line)+' 行'+trail+names+'</small>'+pathView(r)+'</div></li>'
 }).join('')
 const revision=proof.snapshot&&proof.snapshot!==m.snapshot?'以下记录对应先前的受测版本，不能代表最新实现。':''
 const stats=items.length?'首次检出 '+Number(m.initial)+' 项，补强后新检出 '+Number(m.improved)+' 项，未检出 '+Number(m.survived)+' 项，未能判定 '+Number(m.inconclusive)+' 项。':''
 return '<details class="demandAudit mutationPanel" open><summary>变异测试 · '+safe(labels[m.phase]||'待核对')+
  (items.length>m.inconclusive?' · 检出 '+Number(detected)+' / '+(items.length-m.inconclusive):'')+'</summary>'+
  coverageView(m.coverage)+'<p>'+revision+stats+safe(m.reason||'')+'</p>'+(rows?'<ul>'+rows+'</ul>':'')+
  '<p>仅在临时副本内改动。未检出只能说明当前断言没有识别该变化，不能据此认定业务缺陷。</p></details>'
}
function isolationView(){
 const proof=relay.isolated
 if(!proof)return ''
 const items=proof.rows||[],before=proof.previous?.rows||[]
 const state=item=>({pass:'通过',fail:'断言失败',error:'执行异常'}[item?.status]||'待核对')
 const rows=items.map((item,i)=>{
  const old=before[i]
  const then=old?'修复前'+state(old)+(old.actual?' · 实际值 '+safe(old.actual):'')+'　':''
  const value=item.actual?(proof.retest?'修复后实际值 ':'实际值 ')+safe(item.actual):''
  return '<li><b class="'+(item.status==='pass'?'bound':'unresolved')+'">'+state(item)+'</b><div>'+
   (item.extra?'<strong>补强用例　</strong>':'')+safe(item.scenario)+'<p>预期　'+safe(item.expected)+'</p><small>'+then+value+'</small></div></li>'
 }).join('')
 const title=proof.retest?'独立隔离复验':'独立隔离测试'
 const counts=items.length?' · 通过 '+Number(proof.passed)+' / '+items.length:''
 const missing=Number(proof.planned)-Number(proof.covered??proof.total)
 const detail=proof.total?'已生成 '+Number(proof.total)+' 项，对应方案共 '+Number(proof.planned)+' 项。'+
  (missing>0?'另有 '+missing+' 项未生成可核对的独立断言。':''):''
 const plans=proof.total?'原计划已覆盖 '+Number(proof.covered??proof.total)+' / '+Number(proof.planned)+' 项。':''
 const version=proof.digest?'<small>测试摘要　'+safe(proof.digest.slice(0,12))+(proof.retest?' · 沿用修复前断言':'')+'</small>':''
 const showCode=s=>s.split('\n').map(l=>'<span>'+safe(l)+'</span>').join('\n')
 const code=proof.source?'<details class="isolatedCode"><summary>查看独立测试源码</summary><pre><code>'+showCode(proof.source)+'</code></pre></details>':''
 const booster=proof.extraSource?'<details class="isolatedCode"><summary>补强测试源码 · '+safe(proof.extraDigest.slice(0,12))+
  '</summary><pre><code>'+showCode(proof.extraSource)+'</code></pre></details>':''
 const method=({'local':'本机规则','model':'独立模型','none':'未发起补强'})[proof.mutation?.method]
 const origin=['本机规则','独立模型'].includes(proof.origin)?proof.origin:method
 const activity=Number.isInteger(proof.modelAttempts)&&origin?
  '<small>补强方式　'+safe(origin)+' · 补强模型请求 '+Number(proof.modelAttempts)+' 次</small>':''
 const gain=proof.strengthened&&proof.total?'初次 '+Number(proof.initial)+' 项，补强新增 '+Number(proof.total-proof.initial)+' 项。':''
 return '<details class="demandAudit isolatedPanel" open><summary>'+title+counts+'</summary>'+
  '<p>'+gain+detail+plans+safe(proof.detail)+'</p>'+activity+version+(rows?'<ul>'+rows+'</ul>':'')+code+booster+
  '<p>与工程报告分开统计。只在本轮保留，不计入项目测试总数。</p></details>'
}
function planView(){
 const plan=relay.plan
 if(!plan)return ''
 if(!plan.cases?.length)return '<section class="opinion"><b>开发前方案未完成</b><p>'+safe(plan.reason)+'</p></section>'
 const checks=relay.opinion?.checks
 const time=new Date(plan.finishedAt).toLocaleTimeString('zh-CN',{hour12:false})
 const list=plan.cases.map((item,i)=>{
  const check=checks?.[i],covered=check?.state==='covered'&&check.method
  const partial=check?.state==='partial'&&check.method
  const independent=relay.isolated?.rows?.find(test=>test.index===i&&!test.supplement)
  const evidence=independent?({pass:'独立断言通过',fail:'独立断言失败',error:'独立执行异常'}[independent.status]||'独立用例待核对'):
   relay.isolated?.rows?'未生成独立断言':''
  const label=covered?'有对应断言':partial?'部分有依据':check?.state==='gap'?'缺少断言':checks||relay.opinion?'待核对':'待执行'
  return '<li><b class="'+(covered?'bound':'unresolved')+'">'+label+'</b><div>'+safe(item.scenario)+
   '<p>预期　'+safe(item.expected)+'</p><small>'+(item.prior?'历史规则':'本轮原文')+'　'+safe(item.basis)+'</small>'+
   (covered||partial?'<small>工程方法　'+safe(check.method)+'</small>':'')+
   (evidence?'<small>'+evidence+'</small>':'')+'</div></li>'
 }).join('')
 return '<details class="demandAudit prePlan" open><summary>开发前验收方案 · '+plan.cases.length+' 个场景 · 参考 '+Number(plan.historyCount)+' 条规则</summary>'+
  '<p>'+safe(time)+' 已生成 · 工程版本 '+safe(plan.snapshot.slice(0,10))+' · 方案未提前发给开发会话</p><ul>'+list+'</ul>'+
  '<p>左侧判断只针对工程断言。独立断言另列，部分有依据表示仍有条件未覆盖。</p></details>'
}
function secondView(){
 const o=relay.opinion
 if(relay.impacted?.length)return `<section class="opinion"><b>旧功能需要核对</b>${relay.impacted.map(i=>`<p>${safe(i.summary)}</p><small>未保持通过 · ${safe(i.tests.join('、'))}</small>`).join('')}</section>`
 if(!o)return ''
 const label={impact:'可能影响旧功能',gap:'发现待验场景',none:'未发现明确遗漏',uncertain:'业务条件待确认',skipped:'本轮未完成'}[o.kind]
 return `<section class="opinion"><b>独立 AI 审查 · ${safe(label)}</b>${o.seconds?'<small>耗时 '+Number(o.seconds)+' 秒 · 送审 '+Number(o.included)+' 项，审查时新增 '+Number(o.total)+' 项 · 对照 '+Number(o.compared)+' 条历史规则</small>':''}
  ${o.kind==='skipped'&&o.coverage?'<small>已选取 '+Number(o.coverage.addedIncluded)+' 项新增用例和 '+Number(o.selectedRules)+' 条历史规则。未取得可用结论。</small>':''}
  ${o.coverage?'<small>对照原有用例 '+Number(o.coverage.existingIncluded)+' 项 · 候选 '+Number(o.coverage.existingEligible)+' 项'+(o.coverage.truncated?' · 仅审查所选片段':'')+'</small>':''}
  ${o.anchored?'<p><strong>与已有用例的区别</strong>　'+safe(o.difference)+'</p><small>相关实现 '+safe(o.implementation)+' · 对照用例 '+safe(o.nearest)+'</small>':''}
  ${o.priorSummary?'<p><strong>关联旧规则</strong>　'+safe(o.priorSummary)+'</p>':''}
  ${o.scenario?'<p><strong>反例</strong>　'+safe(o.scenario)+'</p><p><strong>预期</strong>　'+safe(o.expected)+'</p>':''}
  <p>${safe(o.reason)}</p>${o.asked?'<small>'+(o.additional?.length?'追问后新增 '+o.additional.length+' 项 · '+safe(o.additional.join('、')):'已请求开发会话核实，尚未取得补充断言。')+'</small>':''}
  ${o.scenario?'<small>审查意见供核对。新增用例通过只说明实际断言已通过。</small>':''}</section>`
}
function auditView(){
 const {request,audit,automatic,extraRound}=relay
 if(!automatic)return ''
 if(!request)return '<p>未取得可安全引用的本轮需求。仅显示执行结果，无法判断需求覆盖范围。</p>'
 const rows=audit?.rows||[],covered=rows.filter(r=>r.state==='evidence').length
 const source=requestLabel(request)
 const risks=(audit?.risks||[]).map(x=>`<li><b class="unresolved">源码线索</b><div>${safe(x.detail)}<small>${safe(x.file)} · 第 ${x.line} 行</small></div></li>`).join('')
 const previous=(audit?.previousRisks||[]).map(x=>`<li><b>修复前线索</b><div>${safe(x.detail)}<small>${safe(x.file)} · 原第 ${x.line} 行</small></div></li>`).join('')
 const overview=rows.length?' · '+covered+' 项有样例依据，'+(rows.length-covered)+' 项待核对':''
 const detail=rows.map(row=>{
  const has=row.state==='evidence'
  const state=has?'有样例依据':row.state==='conflict'?'断言方向相反':row.state==='missing'?'未匹配断言':'待人工判断'
  return `<li><b class="${has?'supported':'unresolved'}">${state}</b><div>${row.derived?'推导组合 · ':row.semantic?'业务条件 · ':''}${safe(row.title)}<small>${safe(row.reason)} ${safe(row.names.join('、'))}</small></div></li>`
 }).join('')
 return `<details class="casePlan demandAudit" data-round="${safe(relay.tag)}"><summary>需求核对 · ${source}${overview}${risks?' · 有源码线索':''}${extraRound?' · 已请求补充':''}</summary>
  <div class="demandSource">${safe(request.text)}</div>
  ${risks||previous?'<ul>'+risks+previous+'</ul><p>源码线索来自局部条件，其他分支可能另有约束，不能单独证明缺陷。</p>':''}
  ${detail?'<ul>'+detail+'</ul>':''}
  <p>只核对本轮实际通过的新增方法。未识别到断言也可能是写法不同，请结合源码判断。样例通过不能证明整条规则都已实现。</p></details>`
}
function relayBar(){
 if(!relay||!project||paused)return ''
 const active=relayActive()
 const order=['armed','writing','testing','repair','retesting']
 const step=['planning','prepared'].includes(relay.phase)?0:order.indexOf(['checking','isolating','mutating'].includes(relay.phase)?'testing':relay.phase)
 const done=relay.phase==='complete'
 const unresolved=done&&relay.automatic&&(relay.isolated&&(!['pass','replayed'].includes(relay.isolated.status)||(relay.isolated.covered??relay.isolated.total)<relay.isolated.planned||relay.isolated.mutation?.phase==='incomplete'||relay.isolated.mutation?.survived||relay.isolated.mutation?.inconclusive)||relay.plan&&(!relay.plan.cases.length||relay.plan.cases.some((_,i)=>relay.opinion?.checks?.[i]?.state!=='covered'))||!relay.audit?.rows.length||relay.audit.rows.some(r=>r.state!=='evidence')||relay.request?.origin==='relay'||relay.request?.comparison==='unavailable'||relay.audit?.risks?.length||relay.opinion&&relay.opinion.kind!=='none')
 const heading=unresolved?'用例通过，需求待核对':relayTitles[relay.phase]
 const details=[relay.detail,relay.summary].filter(Boolean).map(s=>`<p>${safe(s)}</p>`).join('')
 return `<section class="relayBar"><div class="row">
 <div class="fill"><h3>${safe(names[relay.source])} · ${safe(heading)}</h3>${details}</div>
 <div class="actions">${active?(relay.phase==='armed'?btn('relayInfo','查看本轮说明','copy','soft tiny'):'')+btn('relayOff','停止协作','pause','danger tiny'):btn('relayHide','收起','','tiny link')}</div></div>
 <ol class="relaySteps">${['接收任务','分析与补测','工程测试','反馈修复','复验'].map((t,i)=>{
   const used=i<3||relay.repairRequested
   const state=done&&used||active&&i<step?'done':active&&i===step?'now':''
   return `<li class="${state}"><b>${i+1}</b>${t}${done&&!used?' · 无需':''}</li>`
 }).join('')}</ol>${mutationView()}${isolationView()}${planView()}${secondView()}${auditView()}</section>`
}
function relayInfo(){
 if(!relayActive())return
 modal('本轮协作说明',`<p>回到 ${safe(names[relay.source])} 的同一项目，正常提出开发或验收要求。助手只等本轮补测提交。没有收到项目指令时，可把下面这段说明和业务要求一起发送。</p>
 <div class="inset"><b>${safe(relay.marker)}</b><small>本轮有效，过期后需重新开启。</small></div>
 <textarea readonly rows="6" aria-label="本轮协作说明">${safe(relay.guidance)}</textarea>
 <div class="actions formActions">${btn('cancel','返回清单')}${btn('relayCopy','复制本轮说明','copy','primary')}</div>`)
}
function relayPanel(){
 if(!project||paused||executing||batchBusy)return
 if(relayActive())return relayInfo()
 const sources=relaySources()
 const entry=permit?.kind&&project.complete&&approvedBase===project.snapshot&&!recheckTimer
 const eligible=sources.length&&entry
 modal('AI 协作验收',`<div class="inset"><b>让当前编程工具补测，助手独立验收</b>
 <p>先用现有工程测试确认基准。下一次开发任务中，让原会话阅读源码和业务约定、补写缺失测试。助手收到提交后自动运行整个工程。</p></div>
 <div class="relayOpt"><strong>1　选择开发工具</strong>
 ${sources.length?'<p>只处理这个项目的一次协作。切换项目或退出后授权失效。</p>'+sources.map((key,i)=>`<label><input type="radio" name="relaySource" value="${key}" ${i?'':'checked'}> ${names[key]}</label>`).join(''):'<p>先接入 Codex 或 Claude Code，在客户端审核新版通知配置。其他工具可用对话验收或复制补验清单。</p>'+btn('sources','接入工具','plug','soft')}</div>
 <div class="relayOpt"><strong>2　核对原有测试</strong><p>${entry?safe(runText):'需要当前版本的一份成功工程报告，避免把旧失败归给新增用例。'}</p>
 ${!entry?btn('framework','工程测试','flask-conical','soft'):''}</div>
 ${eligible?`<label class="checkline"><input type="checkbox" id="allowRepair"><span>新增断言失败时，向原会话反馈用例名并请求一次最小修复。原工具可能改动项目。关闭此选项只做补测。</span></label>`:''}
 <p class="hint">不会读取历史聊天或替你切换模型。构建失败、原用例状态改变、修复时测试被修改或证据不足都会停止自动处理。违规改动仍需人工核对，助手不会代为回滚。</p>
 <div class="actions formActions">${btn('cancel','返回清单')}${eligible?btn('relayStart','启用本轮协作','play','primary'):''}</div>`)
}
async function startRelay(){
 if(!project||!permit?.kind||batchBusy||executing||relayActive())return
 const tree=project.worktree,source=$('input[name=relaySource]:checked')?.value
 const repair=$('#allowRepair')?.checked===true
 if(!source)return
 batchBusy=true
 try{
  const res=await host.openReview(tree,source,repair)
  if(res.cancel||project?.worktree!==tree)return
  if(!res.ok)return hint(res.error)
  relay={...res,phase:'armed',detail:'已核对 '+res.total+' 项基准测试。回到原会话提出任务，助手将等候自动提交。'}
  clearTimeout(recheckTimer);recheckTimer=null
  close();push('AI 协作已启用',names[source]+' · '+(repair?'允许一次自动修复':'仅补测'))
  go('tasks')
 }finally{batchBusy=false}
}
function receiveReview(data){
 if(data.automatic&&projectMode&&project?.worktree===data.tree&&relay?.tag!==data.tag)relay={automatic:true,source:data.source,tag:data.tag}
 if(!relay||relay.tag!==data.tag||project?.worktree!==data.tree)return
 Object.assign(relay,{phase:data.phase,detail:data.detail,summary:data.summary||'',repairRequested:data.repairRequested,
   request:data.request,plan:data.plan,isolated:data.isolated,audit:data.audit,extraRound:data.extraRound,opinion:data.opinion,impacted:data.impacted})
 if(data.request&&!relay.logged){
  relay.logged=true
  if(data.request.origin==='relay')push('Codex · 会话引文，未核实原文',data.request.text,'instruction')
  if(data.request.origin==='sender')push('Codex · '+requestLabel(data.request),'仅核对本轮发送内容，不替代执行证据。')
 }
 if(data.audit&&data.phase==='complete'){
  const count=data.audit.rows.filter(r=>r.state==='evidence').length
  push('需求核对',count+' 项有样例依据，'+(data.audit.rows.length-count)+' 项待核对。只反映新增断言。')
 }
 push(data.automatic&&data.phase==='complete'?'本轮用例通过':relayTitles[data.phase],data.detail+(data.summary?' '+data.summary:''))
 const result=data.receipt
 if(['testing','retesting'].includes(data.phase))approvedBase=null
 if(result?.confirmedVersion&&result.worktree===data.tree&&result.complete&&result.report?.path===project.watchReports[0]){
  seen.add(reportKey(result.report))
  const report=addReport(result.report,'项目报告')
  const runId=uuid(),handled=new Set()
  for(const item of data.results||[]){
   let r=autoRows().find(r=>r.binding.test===item.name)
   if(!r){
    if(requirements.filter(x=>!x.retired).length>=120)continue
    let title=item.description||item.name
    if(requirements.some(x=>x.title===title&&!x.retired))title+=' · '+item.name
    r=requirement(title,'原会话新增的测试用例 · '+item.name+'。通过只代表该断言已执行并通过。',names[relay.source]+' 补测')
    r.binding={test:item.name,paths:[],id:uuid(),path:report.path,waiting:false}
    requirements.push(r)
   }
   handled.add(r.id)
   newReceipt(r,report,snap(result,r.binding.paths),runId,result.at)
   if(item.failed||!focused)focused=r.id
  }
  for(const r of autoRows())if(!handled.has(r.id))newReceipt(r,report,snap(result,r.binding.paths),runId,result.at)
  if(data.phase==='complete'&&result.ok&&result.exitCode===0)approvedBase=result.snapshot
  runText=data.summary||'工程测试已更新。'
  lastRun=result.snapshot
  filter='all'
 }
 if(!relayActive()&&panel.open&&$('#panel [data-act=relayCopy]'))close()
 draw()
}


function frameworkBar(){
 if(!project||!host?.scanSource||paused||relayActive()||projectMode)return ''
 const tools=detectFrameworks(project.files)
 const capable=tools.length||Object.keys(project.files).some(n=>/\.(?:py|java|[mc]?[jt]sx?)$/i.test(n))
 if(!capable)return ''
 const active=permit?.kind
 const names=tools.map(k=>frameworks[k]).join('、')
 const note=active?permit.runtimeLabel+' · 已授权自动复验':names?'检测到 '+names+'，可运行整个测试套件。':'根据业务分支和已有测试查找待补场景。'
 return `<div class="sourceTools"><div class="fill"><b>检查遗漏场景</b><small>${safe(note)}</small></div>
 <div class="actions">${!executing?btn('inspect','源码分析','scan-line','soft tiny')+(tools.length?btn('framework','工程测试','flask-conical','soft tiny')+(host.openReview&&host.connections?btn('relay','AI 协作','wand-sparkles','soft tiny')+(autoSupported()?btn('autoSetup','Codex 自动验收','zap','primary tiny'):''):''):''):''}</div></div>`
}


function settingsRun(){
 if(!project||paused)return toast('请先恢复项目跟踪。')
 modal('运行与留存',`<div class="inset"><h3>${safe(tLabel(project.root))}</h3><p>${safe(currentStatus())}</p><small>${projectMode?'使用项目自动验收设置':permit?('已授权　'+safe(permit.entry)+'　'+safe(permit.runtimeLabel)): '未授权任何脚本'}</small></div>
 ${projectMode?'<p>自动运行由项目授权管理，关闭留存不会撤销执行授权。</p>':`<h3>本轮测试</h3><p class="hint">支持 Node.js、Python 3、Java 11 以上单文件入口。按项目根目录运行，脚本需更新所跟踪的 JUnit XML。命名为 test_*.py 或 *_test.py 时只运行此文件中的标准单元测试并自动生成报告。选择后会再次请你核对路径，仅限本次打开的项目。</p>
 <div class="actions prefsActions">${permit?btn('offRun','停用并取消运行','pause','danger'):''}${!executing&&autoRows().length?btn('grant','仅手动运行','','soft')+btn('grantAuto','授权自动复验','play','primary'):''}</div>
 ${!autoRows().length?'<p class="hint">先在验收清单批量关联用例，再选择测试脚本。</p>':''}
 `} <h3>本机历史 · ${retention?'已开启':'未开启'}</h3><p class="hint">开启后在本机保留要求标题、关联用例、范围与每项最近 15 条结果。重新打开时恢复跟踪已关联的报告，不执行脚本。按项目隔离，30 天未更新后在启动或下次读取时清理。不留对话正文、手工备注和原始报告，不保存运行授权。仅在可信设备开启。</p>
 <div class="actions prefsActions">${retention?btn('deleteHistory','停止留存并清除本机记录','','danger'):btn('keepHistory','开启本机留存','','soft')}</div>${savingError?'<p class="hint">'+safe(savingError)+'</p>':''}
 <div class="actions formActions">${btn('cancel','返回清单','','primary')}</div>`)
}
function batch(){
 if(!project||paused||executing)return toast('请先打开并恢复项目，等待正在运行的测试结束。')
 const report=watchedReport()
 if(!report)return modal('选择要跟踪的报告',`<p>先选一份当前项目中的 JUnit XML。助手用它匹配用例，旧结果不会计入本轮。</p>${dialogActions('选择报告','batchReport')}`)
 if(report.conflict||!project.complete)return toast('当前项目快照或报告不完整，请先核对。')
 const active=requirements.filter(r=>!r.retired)
 if(!active.length)return toast('请先确认本轮要求。')
 const matches=suggestBindings(requirements,report.cases)
 const list=report.cases.filter(c=>c.eligible)
 if(!list.length)return toast('没有可唯一识别的用例，请核对报告。')
 if(active.length*list.length>120000)return toast('要求和用例较多，请单独关联或选用范围更小的报告。')
 const originalSnapshot=project.snapshot,tree=project.worktree
 modal('批量关联与复验',`<div class="inset"><b>${safe(report.path)}</b><p class="hint">同名且唯一的用例已预选。近似名称仅提示，请自行核对。选择跳过会解除与本报告的原关联，并暂停这项自动匹配。以往运行记录仍保留。</p></div>
 ${active.map((r,i)=>{
   const m=matches.find(x=>x.id===r.id)
   const current=r.binding?.path===report.path&&list.some(c=>c.name===r.binding.test)?r.binding.test:''
   const option=r.skipReport===report.path?'':current||(m.level==='exact'?m.test:'')
   return `<div class="formitem"><label class="field" for="bind${i}">${i+1}. ${safe(r.title)}</label>${pick('bind'+i,[['','本次跳过'],...list.map(c=>[c.name,c.name])],option,'要求 '+(i+1)+' 对应用例')}<p class="hint">${current?'沿用已确认关联':m.level==='suggested'?'请核实是否对应“'+safe(m.test)+'”':safe(m.reason)}</p></div>`
 }).join('')}
 <label class="checkline"><input type="checkbox" id="agreed"><span>我已核对所选用例的断言与要求。新关联按全部跟踪文件核对，已有同名关联保留原范围。</span></label>
 <div class="actions formActions">${btn('cancel','取消')}${btn('armBatch','登记等候报告','','soft')}${btn('armRun',permit?'登记并运行':'登记并设置自动复验','play','primary')}</div>`)
 active.forEach((r,i)=>{
  const select=$('#bind'+i),help=select.parentElement.nextElementSibling
  const initial=select.value,message=help.textContent
  select.onchange=()=>{
   help.textContent=select.value===initial?message:select.value?'已手动选择，请核对用例断言。':'本次跳过，原报告关联将解除。'
  }
 })
 const arm=async run=>{
  if(!$('#agreed').checked)return hint('请先核对用例和要求是否相符。')
  if(project?.worktree!==tree||project.snapshot!==originalSnapshot||watchedReport()?.id!==report.id||paused)return hint('报告或项目已变化，请重新匹配。')
  try{
   const assignments=active.map((r,i)=>[r.id,$('#bind'+i).value])
   const n=armAll(requirements,assignments,project,report,uuid,Date.now(),snap)
   active.forEach((r,i)=>{r.skipReport=assignments[i][1]?undefined:report.path})
   push('批量登记完成',n+' 项要求已登记。')
   close();go('tasks')
   if(run){if(permit)await executeChecks(false);else await chooseRunner(true)}
   else toast('已登记 '+n+' 项，等待报告更新。')
  }catch(e){hint(e.message)}
 }
 $('[data-act=armBatch]').onclick=()=>arm(false)
 $('[data-act=armRun]').onclick=()=>arm(true)
}
function workflow(){
 if(projectMode&&!paused)return autoBar()
 if(!project||relayActive())return ''
 const n=autoRows().length,active=requirements.filter(r=>!r.retired)
 const waiting=active.filter(r=>r.binding?.waiting).length
 const title=executing?'测试进行中':permit?.kind?'工程测试已开启':permit?.smart?'对话验收已开启':conversation&&!permit?'正在自动整理要求':permit?.automatic?'自动复验已开启':permit?'已允许手动运行':n?'已关联 '+n+' 项':active.length?'为要求匹配测试':'自动验收'
 const action=paused?btn('pause','恢复跟踪','play','soft tiny'):executing?btn('offRun','停止','pause','danger tiny'):(!active.length?(permit?.kind?btn('runNow','立即复验','play','primary tiny'):''):(permit&&readyForRun().length?btn('runNow','立即复验','play','primary tiny'):n?btn('rearm','一键登记复验','rotate-cw','soft tiny'):'')+btn('batch','批量关联','list-checks','tiny '+(n||permit||groupsFor(requirements,project.files).length?'soft':'primary')))
 return `<div class="flowBar"><div class="fill"><h3>${title}${!executing&&waiting?' · '+waiting+' 项等待报告':''}</h3><p id="runNote">${safe(currentStatus())}</p>${timeoutWarning?'<small>本轮未收到结束通知，按文件变化复验。</small>':''}</div><div class="actions">${!paused&&!executing?generateButton()+btn('conversation',conversation?'对话设置':'对话验收','wand-sparkles','tiny '+(conversation||active.length?'soft':'primary')):''}${action}${!paused?btn('runSettings',savingError?'运行与留存 · 请检查':retention?'运行与留存 · 已开启':'运行与留存','settings-2','tiny link'):''}</div></div>`
}


const startView=()=>`<div class="welcome">
 <div class="intro"><div><div class="art"><span>${I('folder-git-2')}</span><i class="steps"></i><span>${I('flask-conical')}</span><i class="steps"></i><span>${I('circle-check')}</span></div><h2>打开一个项目<br>核对每个要求的验证依据</h2>
 <p>跟踪文件变化，对照测试结果。上次通过后又改过的代码，会提示你重新验证。</p>
 <div class="actions">${autoSupported()?btn('startAuto','Codex 自动验收','zap','primary'):''}${btn('project','选择项目','folder-open',autoSupported()?'soft':'primary')}${btn('chooseAndConnect','接入开发工具','plug','link')}</div></div>
 <small>默认只读。接入工具和运行测试均需另行确认。</small></div>
 <div class="quick"><h2>先从一段要求开始</h2><p class="hint">粘贴你交给任意编程工具的指令，可以继续补充或撤回。</p>
 <textarea id="quick" placeholder="例如，导出订单要保留部门筛选。&#10;没有结果时，禁用导出按钮。" aria-label="本轮要求"></textarea>
 <div class="actions">${btn('parse','整理要求','arrow-right','primary')}</div></div>
 </div>
 <div class="standalone row"><div><h3>已经有测试报告？</h3><small>直接打开或拖入 JUnit XML，查看失败、跳过和执行错误。无需选择项目。</small></div>${btn('import','打开测试报告','file-up','soft')}</div>`
function statusOnlySources(){
 return !project||paused?[]:project.sources.filter(k=>k!=='manual'&&arrivals.get(k)?.event&&!arrivals.get(k)?.prompt)
}
function header(){
 const rows=annotated(),active=rows.filter(r=>!r.retired),verified=active.filter(r=>!need(r))
 const summary=active.length?`${active.length} 项有效要求，${verified.length} 项已验证，${active.length-verified.length} 项待处理。${rows.length-active.length?'另有 '+(rows.length-active.length)+' 项已撤回。':''}`:project?conversation?'明确的新要求会自动加入清单，修改或撤回需要核对。':project.sources.length?'接收新指令后，请核对候选要求。只有关联的测试证据才能用于验收。':'可接入开发工具接收新指令，也可以直接添加要求。':'支持来自任意工具的任务说明与运行结果。'
 const name=project?tLabel(project.root):rows.length?'本轮任务':tab==='reports'?'测试报告':tab==='events'?'开发记录':'开始验收'
 const buttons=project||rows.length||tab!=='tasks'?`<div class="actions">${!project?btn('project','选择项目','folder-open','paper'):btn('sources','接入工具','plug','paper')}${btn('import','导入报告','file-up','paper')}${btn('new','添加要求','plus','primary')}</div>`:''
 head.innerHTML=`<div class="row mast"><div><div class="caption">${I(project?'git-branch':'shield-check')}${project?'项目验收':'本机工作区'}</div><h1>${safe(name)}</h1><p class="sub">${summary}</p></div>${buttons}</div>`+
 (project?`<div class="section"><span class="minor">${I('folder-git-2')}</span><div class="fill"><b>${paused?'已暂停':project.complete?'正在跟踪':'读取受限'} · ${safe(project.branch||'本机目录')}</b><p class="meta">${Object.keys(project.files).length} 个文件 · 本轮变更 ${project.changes.length} 个 · ${project.sources.length} 个事件来源</p></div>
 <div class="actions">${btn('projectInfo','查看范围','eye','tiny')}${paused?'':btn('refresh','刷新','rotate-cw','tiny')}${btn('pause',paused?'恢复':'暂停',paused?'play':'pause','tiny')}${btn('disconnect','关闭项目','unplug','tiny')}</div></div>`:'')
 if(project&&!paused&&project.listening!==false&&project.sources.some(k=>k!=='manual')){
  const shown=project.sources.filter(k=>k!=='manual')
  const arrived=shown.filter(k=>arrivals.get(k)?.prompt)
  const partial=statusOnlySources()
  const label=relay?.request?.origin==='sender'?'Codex · '+requestLabel(relay.request):relay?.request?.origin==='relay'?'Codex · 已收到会话引文，未核实提交原文':arrived.length?'已收到 '+arrived.map(k=>names[k]).join('、')+' 指令'+(pendingTurn(turns)?' · 等待结束通知':' · 本轮已有状态回执'):partial.length?partial.map(k=>names[k]).join('、')+' · 仅收到状态，未收到指令原文':shown.map(k=>names[k]).join('、')+' · 等待首条指令'
  head.querySelector('.section .fill').insertAdjacentHTML('beforeend','<p class="sourceState">'+safe(label)+'</p>')
 }
 $('#notice').textContent=project?.warnings.join(' ')||''
 const pending=events.filter(e=>e.prompt).length
 $('#count').textContent=pending||''
 $$('nav button').forEach(b=>{if(b.dataset.tab===tab)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current')})
}
function tasksView(){
 const rows=annotated(),pending=todo()
 if(!rows.length&&!project&&!reports.length)return startView()
 if(!rows.length&&projectMode&&!relayActive())return `<div class="surface empty">${I('list-checks')}<h3>${projectMode.phase==='ready'?'可以回到 Codex 了':'正在等待可用的测试基准'}</h3><p>${projectMode.phase==='ready'?'正常提出开发或验收需求，补测结果会自动出现在这里。':'请查看上方状态，未取得可靠报告前不会自动请求修复。'}</p></div>`
 if(!rows.length&&relayActive())return `<div class="surface empty">${I('list-checks')}<h3>等待新增测试的结果</h3><p>本轮按真实测试结果生成验收记录。可在开发记录查看进度。</p></div>`
 if(!rows.length&&statusOnlySources().length&&!events.some(e=>e.prompt)){
  return `<div class="surface quick"><h2>补充原指令</h2>
   <p class="hint">工具只发来了任务状态。跨会话转交的消息可能不含原文，助手不会从回复猜测要求。粘贴一次即可继续，后续按已确认的清单复验。</p>
   <textarea id="quick" aria-label="补充原指令" placeholder="粘贴发给编程工具的要求…"></textarea>
   <div class="actions">${btn('parse','整理要求','arrow-right','primary')}</div></div>`
 }
 if(!rows.length)return `<div class="surface empty">${I('clipboard-list')}<h3>${conversation?'等待新的业务要求':'还没有本轮要求'}</h3><p>${events.some(e=>e.prompt)?'请核对待确认的指令。':conversation?(project?.sources.length?'回到开发工具正常对话。助手会把明确的要求整理到这里。':'打开接入工具连接当前项目，也可以添加要求。'):'在接入工具中选择开发工具，或直接添加要求。'}</p>${btn('toReports','查看报告','flask-conical','soft')}</div>`
 const view=filter==='open'?pending:rows
 const choice=view.find(t=>t.id===focused)||view[0];focused=choice?.id||''
 return `<div class="pair"><div class="surface"><div class="listhead"><div class="row"><h2>验收清单</h2>${btn('clear','清空本轮','','tiny')}</div>
 <div class="tabs">${btn('all','全部 '+rows.length,'',filter==='all'?'active':'')}${btn('open','待处理 '+pending.length,'',filter==='open'?'active':'')}</div></div>
 <div class="listing">${view.map(r=>`<button data-act="focus" data-key="${safe(r.id)}" class="item ${choice?.id===r.id?'active':''}"><span class="item-text"><strong>${safe(r.title)}</strong><small>${safe(r.binding?.waiting?'已登记，等待新报告。':r.reason)}</small></span>${badge(r.state)}${I('chevron-right')}</button>`).join('')||'<div class="empty">没有待处理项</div>'}</div>
 <div class="row below">${btn('copySummary','复制记录','copy','tiny')}${pending.length?btn('copyPending','复制补验清单','clipboard-list','soft tiny'):''}</div></div>
 ${choice?renderDetail(choice):''}</div>`
}
function renderDetail(r){
 const h=r.history.slice().reverse()
 return `<div class="surface" id="detail"><div class="pad"><div class="titleLine"><h2>${safe(r.title)}</h2>${badge(r.state)}</div>
 <div class="inset"><small>${safe(r.source)} · ${stamp(r.at)}</small><p>${safe(r.orig)}</p></div>
 <div class="row"><h3>判断依据</h3><div class="actions">${!r.retired?btn('note','补充记录','plus','tiny link'):''}${btn('retire',r.retired?'恢复要求':'撤回要求','','tiny')}</div></div>
 ${caseDetails(r)}
 ${r.binding?`<p class="hint">关联用例　${safe(r.binding.test)}<br>受测范围　${safe(r.binding.paths.join('、')||'项目内全部跟踪文件')}</p>`:''}
 ${h.length?h.map(e=>`<div class="line"><div class="row"><b>${safe(e.note?'手工补充':e.state)}</b><time>${stamp(e.at)}</time></div><p>${safe(e.note||e.reason)}</p>${e.note?'':`<small>${safe(e.test)} · ${e.ref.complete?'受测快照 '+safe(e.ref.snapshot.slice(0,9)):'未确认受测版本'}</small>`}</div>`).join(''):'<p class="paneTip">暂无运行证据。添加要求、修改文件或手工说明都不会自动判为通过。</p>'}</div>
 <div class="next"><h3>${r.retired?'已移出本轮':need(r)?'下一步':'已覆盖范围'}</h3><p>${safe(r.retired||(!need(r)?'本结论仅覆盖已关联的用例和范围，不代表其他场景也通过。':r.binding?.waiting?'等待关联用例的最新结果，已有结论暂时保留。':suggested(r)))}</p>
 <div class="actions">${r.retired?'':btn('bind',r.binding?'登记复验':'关联用例','flask-conical','primary')}${need(r)?btn('copyOne','复制补验要求','copy','tiny'):''}</div></div></div>`
}

function reportsView(){
 const r=currentReport()
 const top=`<div class="surface pad"><div class="row"><div><h2>运行结果</h2><small>只有版本和用例可核对时，才更新需求的验证状态。</small></div>${project?`<div class="actions">${btn('watch',project.watchReports.length?'更换跟踪报告':'跟踪项目报告','file-search','soft')}${project.watchReports.length?btn('unwatch','停止跟踪','','tiny'):''}</div>`:''}</div>`
 if(!r)return top+`<div class="empty">${I('flask-conical')}<h3>还没有报告</h3><p>选择已有的 JUnit XML 文件，或直接拖入。每份不超过 2 MB，最多 16000 条用例。${project?'要复验，请先选择“跟踪项目报告”。':''}</p>${btn('import','选择本地报告','file-up','primary')}</div></div>`
 const issues=r.cases.filter(c=>c.state!=='无失败标记'),failed=r.cases.filter(c=>['未通过','执行错误'].includes(c.state))
 const list=issueOnly?issues:r.cases
 return top+`<div class="row sheethead"><div class="fill"><b>${safe(tLabel(r.path))}</b><small>${safe(r.kind)} · ${stamp(r.mtimeMs)} · ${r.cases.length} 条记录，${failed.length} 条失败或出错。</small></div>${pick('reportPicker',reports.slice().reverse().map(x=>[x.id,tLabel(x.path)+' · '+stamp(x.mtimeMs)]),r.id,'切换运行报告')}</div>
 ${r.conflict?'<p class="inset warn">报告汇总与明细不一致，不能据此自动判定通过。</p>':''}
 <p class="hint">报告中的无失败标记只说明当前记录没有失败标签，不代表本轮所有要求都满足。未关联的文件只用于查看。</p>
 <div class="tabs">${btn('issues','需关注 '+issues.length,'',issueOnly?'active':'')}${btn('allCases','全部 '+r.cases.length,'',issueOnly?'':'active')}</div>
 ${list.map(c=>`<div class="reportline"><div><b>${safe(c.name)}</b><small>${safe(c.group)}${c.eligible?'':' · 不可单独绑定'}</small>${c.summary?'<small>报告摘要　'+safe(c.summary)+'</small>':''}</div>${badge(c.state)}</div>`).join('')||'<div class="empty">没有需要关注的用例明细。</div>'}</div>`
}
function eventView(){
 return `<div class="surface pad"><div class="row"><div><h2>本轮开发记录</h2><small>操作说明和重复要求已分流，可手动找回。任务结束不能作为通过依据。</small></div>${btn(project?'sources':'usage','如何接入','plug','soft tiny')}</div>
 ${events.map(e=>`<div class="line"><div class="row"><b>${safe(e.title)}</b><time>${stamp(e.at)}</time></div><p>${safe(e.body)}</p>${e.prompt?`<div class="actions">${btn('take','核对候选要求','list-checks','soft tiny',e.id)}${btn('dismiss','忽略','','tiny',e.id)}</div>`:e.hiddenPrompt?btn('returnPrompt','手动提取要求','plus','tiny link',e.id):''}</div>`).join('')||'<div class="empty">选择一个项目，或者在清单中新增要求，即可看到本轮变化。</div>'}</div>`
}
function draw(){
 const openRound=$('.demandAudit[open]')?.dataset.round
 const expanded=$('#detail .casePlan[open]')?focused:null
 const quick=draftText,editing=$('#quick')
 const selection=editing&&editing===document.activeElement?[editing.selectionStart,editing.selectionEnd]:null
 header()
 const waiting=events.filter(e=>e.prompt)
 const candidates=waiting.length?analyzePrompt(waiting[0].prompt.raw,requirements).proposals:[]
 const glimpse=candidates.slice(0,3).map(t=>t.action+' · '+t.title.slice(0,52)+(t.title.length>52?'…':'')).join('　/　')
 area.innerHTML=relayBar()+workflow()+frameworkBar()+(waiting.length&&tab==='tasks'?`<div class="section"><div class="fill"><b>收到 ${waiting.length} 条开发指令</b> · ${safe(waiting[0].prompt.source)}<small>${safe(glimpse||"指令需要人工确认。")}</small></div>${btn('take','核对新要求','arrow-right','paper tiny',waiting[0].id)}</div>`:'')+
  (tab==='tasks'?tasksView():tab==='reports'?reportsView():eventView())
 if(openRound&&$('.demandAudit')?.dataset.round===openRound)$('.demandAudit').open=true
 if(expanded&&expanded===focused&&$('#detail .casePlan'))$('#detail .casePlan').open=true
 if($('#quick')){
  $('#quick').value=quick
  if(selection){$('#quick').focus({preventScroll:true});$('#quick').setSelectionRange(...selection)}
 }
 persistReview()
}
function go(target){tab=target;draw();scrollTo(0,0)}
function editPrompt(raw=draftText,evt){
 modal('添加本轮要求',`<p>可粘贴任意编程工具里的需求，一行一项。下一步确认新增、替换或撤回。</p><label class="field" for="instruction">需求原文</label>
 <textarea id="instruction" rows="6" placeholder="粘贴本轮指令…">${safe(raw)}</textarea><p class="hint">按句子整理，不会直接改动清单。${host?'模型拆分仅在主动选择时将原文交给本机 Ollama。':''}</p><div class="actions formActions">${host?btn('ai','用本机模型拆分','wand-sparkles','soft'):''}${btn('organize','整理要求','arrow-right','primary')}</div>`)
 const box=$('#instruction')
 box.focus()
 const parse=async(withModel)=>{
   const text=box.value.trim();if(!text)return hint('请先填写要求。')
   if(text.length>4200)return hint('要求过长，请分段输入。')
   if(withModel){
    const b=$('[data-act=ai]');b.disabled=true;hint('正在用已配置的本机模型整理…')
    const v=await host.language({prompt:text})
    if($('#instruction')!==box)return
    b.disabled=false
    if(text!==box.value.trim())return hint('原文已变化，请重新整理。')
    if(!v.ok)return hint(v.error)
    preview(text,evt,v.requirements)
   }else preview(text,evt)
 }
 $('#panel [data-act=organize]').onclick=()=>parse(false)
 if(host)$('#panel [data-act=ai]').onclick=()=>parse(true)
}
function preview(raw,evt,override){
 if(!raw.trim())return editPrompt(raw,evt)
 if(raw.length>4200||(!override&&(segments(raw).length>40||segments(raw).some(t=>t.trim().length>420))))return editPrompt(raw,evt),hint('每轮最多 40 项，单项不超过 420 字符，请分批输入。')
 const picked=override?{proposals:interpret(raw,requirements,override),ignored:[]}:analyzePrompt(raw,requirements)
 const parts=picked.proposals
 if(parts.length>40||parts.some(p=>p.title.length>420))return editPrompt(raw,evt),hint('单项长度请在 420 字符内，每次最多 40 项。请分段输入。')
 if(!parts.length)return modal('未识别出新要求',`<p>内容像是操作说明或已存在的要求。可以返回修改，或保留全部文字自行筛选。</p><div class="inset pre">${safe(raw)}</div><div class="actions">${btn('backAll','手动整理','','soft')}${btn('cancel','返回')}</div>`),$('#panel [data-act=backAll]').onclick=()=>preview(raw,evt,segments(raw))

 const prior=requirements.filter(r=>!r.retired).map(r=>[r.id,r.title])
 modal('核对候选要求',`<p class="hint">确认后一起加入清单。替换会保留旧记录。最多处理 40 项。</p>
 ${picked.ignored.length?`<details class="suppressed"><summary>已折叠 ${picked.ignored.length} 段操作或重复说明</summary><p>${safe(picked.ignored.join(' / '))}</p>${btn('showIgnored','全部展开并自行筛选','','tiny link')}</details>`:''}
 ${parts.map((r,i)=>`<div class="formitem"><div class="actions"><input type="text" value="${safe(r.title)}" aria-label="要求 ${i+1}">${pick('action'+i,[['新增','新增'],['撤回','撤回'],['替换','替换'],['忽略','忽略']],r.action,'第 '+(i+1)+' 项操作')}</div>
 <div class="prior" ${['新增','忽略'].includes(r.action)?'hidden':''}><label class="field" for="old${i}">原来的要求</label>${pick('old'+i,[['','选择要调整的要求'],...prior],r.previous,'选择原要求')}</div></div>`).join('')}
 <div class="actions formActions">${btn('backEdit','返回原文')}${btn('apply','确认更新清单','check','primary')}</div>`)
 if(picked.ignored.length)$('#panel [data-act=showIgnored]').onclick=()=>preview(raw,evt,segments(raw))
 $('#panel [data-act=backEdit]').onclick=()=>editPrompt(raw,evt)
 $$('.formitem').forEach((node,i)=>$('#action'+i).onchange=e=>node.querySelector('.prior').hidden=['新增','忽略'].includes(e.target.value))
 $('#panel [data-act=apply]').onclick=()=>{
  if($$('.formitem').some(n=>n.querySelector('input').value.length>420))return hint('单项长度不能超过 420 字符，请分行。')
  const parts=$$('.formitem').map((node,i)=>({act:$('#action'+i).value,title:sanitize(node.querySelector('input').value,420),old:$('#old'+i).value}))
  const oldIds=parts.filter(a=>['撤回','替换'].includes(a.act)).map(a=>a.old)
  if(oldIds.some(id=>!id||!requirements.some(r=>r.id===id&&!r.retired))||new Set(oldIds).size!==oldIds.length)return hint('每一项撤回或替换都要选择不同的原要求。')
  const additions=parts.filter(a=>a.act==='新增'||a.act==='替换')
  if(additions.some(a=>!a.title))return hint('请填写要求，或将空行设为忽略。')
  const titles=requirements.filter(r=>!r.retired&&!oldIds.includes(r.id)).map(r=>r.title).concat(additions.map(a=>a.title))
  if(new Set(titles).size!==titles.length)return hint('有效要求有重复，请将重复项设为忽略或替换。')
  if(titles.length>120)return hint('请将本轮任务限制在 120 项内。')
  for(const id of oldIds){
    const r=requirements.find(t=>t.id===id),m=parts.find(a=>a.old===id&&['撤回','替换'].includes(a.act))
    r.retired=m.act==='撤回'?'用户确认撤回。':'已替换为“'+m.title+'”。'
    r.history.push({at:now(),note:r.retired});r.binding=null
  }
  const records=additions.map(a=>requirement(a.title,sanitize(raw,4200),evt?.prompt?.proposed?'Codex 回复 · 已核对':evt?.prompt?.source||'用户输入'))
  requirements.push(...records)
  if(evt){
    evt.prompt=null;evt.hiddenPrompt=null
    for(const pending of events)if(pending.prompt&&!analyzePrompt(pending.prompt.raw,requirements).proposals.length){
      pending.hiddenPrompt=pending.prompt;pending.prompt=null
    }
  }else draftText=''
  push('用户确认清单',`新增 ${records.length} 项，停用 ${oldIds.length} 项。`)
  focused=records[0]?.id||'';filter='all';close();go('tasks');if(records.length)afterAdding()
 }
}
function bind(){
 const r=currentReq()
 if(!project||paused)return modal('先连接本机项目',`<p>关联用例需要核对受测版本。请先选择或恢复项目，然后跟踪项目内的一份现有 JUnit XML 报告。</p><div class="actions formActions">${btn(project?'pause':'project',project?'恢复跟踪':'选择项目','folder-open','primary')}</div>`)
 const report=watchedReport()
 if(!report)return modal('选择项目内的运行报告',`<p>请在原有测试工具运行一次，保留项目内的 JUnit XML。已有的报告用于选择用例，重跑后再核对结果。</p>${dialogActions('跟踪项目报告','watch')}`)
 if(!project.complete)return toast('项目快照不完整，请先检查读取范围。')
 const tests=report.cases.filter(c=>c.eligible).map(c=>[c.name,c.name])
 const first=tests.find(t=>t[0]===r.binding?.test)||tests.find(t=>t[0]===r.title)
 const match=r.binding?.paths||[]
 modal('登记下一次验证',`<p>${safe(r.title)}</p><label class="field" for="testname">直接验证这条要求的用例</label>
 ${pick('testname',[['','选择唯一的用例名'],...tests],first?.[0]||'','关联用例')}
 <p class="hint">${safe(report.path)} · 同名、未命名或名称敏感的记录不能自动绑定。</p>
 <label class="field" for="paths">全部影响文件（可选，每行一个相对路径）</label>
 <textarea id="paths" placeholder="留空时按本次项目完整快照核对。">${safe(match.join('\n'))}</textarea>
 <p class="hint">仅在确定已列全源码、配置、依赖和测试文件时填写。其他文件变更将不再使这条证据失效。</p>
 <label class="checkline"><input type="checkbox" id="checked"><span>我核对过用例的断言与此要求一致，将在当前项目重新运行并生成新报告。</span></label>${dialogActions('开始等候新报告','arm')}`)
 $('#panel [data-act=arm]').onclick=()=>{
   const test=$('#testname').value,paths=[...new Set($('#paths').value.split('\n').map(x=>x.trim()).filter(Boolean))].sort()
   if(!test||!$('#checked').checked)return hint('请选择用例，并确认断言范围。')
   if(!project?.complete||paused||watchedReport()?.id!==report.id)return hint('项目或报告已变化，请重新登记。')
   if(paths.some(p=>!Object.hasOwn(project.files,p)))return hint('部分文件未包含在跟踪范围，请核对相对路径。')
   if(requirements.some(x=>x!==r&&!x.retired&&x.binding?.path===report.path&&x.binding.test===test))return hint('该用例已经关联其他要求，请分开验证。')
   const same=r.binding&&report.path===r.binding.path&&test===r.binding.test&&JSON.stringify(paths)===JSON.stringify([...r.binding.paths].sort())
   r.skipReport=undefined
   r.binding={id:same?r.binding.id:uuid(),test,paths,path:report.path,waiting:true,baseline:{ref:snap(project,paths),time:Date.now(),hash:report.hash,mtimeMs:project.reports[0].mtimeMs}}
   push('等候复验',test+' · 请在原工具重新执行，并更新已选择的报告。');close();draw();toast('已登记。请回到原工具执行测试。')
 }
}


const arrivals=new Map()
const gateSteps={
 codex:'在 Codex 打开这个项目根目录，在“设置 → Hooks”或输入框的“审核钩子”里核对并信任本助手新增的事件。终端版可输入 /hooks。请新开本地对话。',
 claude:'在 Claude Code 中打开同一项目，检查项目本地设置与工作区信任，按提示核准命令后新开本地会话。',
 cursor:'用 Cursor 桌面端单独打开这个项目文件夹，核准项目通知并重新加载窗口。多根工作区、云端与终端不走这个入口。',
 qwen:'从所选根目录启动 Qwen Code，核对项目通知授权后再开始会话。若客户端未提供用户原话，请改用粘贴。'
}
let plans=[],op=false
const testSentence='请把“导出保留部门筛选”记为需求。只回复“收到”，不要改动文件。'
const readySource=k=>project&&project.listening!==false&&project.sources.includes(k)&&!paused
const connectionStatus=k=>{
 const seen=arrivals.get(k)
 return seen?.prompt?'已收到指令':seen?.event?'仅收到状态':'等待首条指令'
}
function signalLine(){
 const el=$('#connectionProgress')
 if(!el)return
 const k=el.dataset.key
 const signal=arrivals.get(k)
 el.textContent=paused?'项目已暂停':signal?.prompt?'已收到 '+names[k]+' 的新指令 · '+stamp(signal.prompt):signal?.event?'仅收到状态，未收到指令原文。可以回到清单补充。':'等待首条指令'
 el.classList.toggle('connected',!!signal?.prompt&&!paused)
 const view=$('#inspectPrompt')
 if(view)view.hidden=!signal?.prompt||paused
}
function nextSteps(k){
 modal(names[k]+' · 验证接入',`<div class="integration">
 <div class="projectLabel">${I('folder-open')}<span>${safe(project.root)}</span></div>
 <div class="setupItem done">${I('circle-check')}<div><h3>项目通知已配置</h3><p>本机接收已开启。客户端是否送达，需要通过下一条指令来确认。</p></div></div>
 <div class="setupItem">${I('shield-check')}<div><h3>回到 ${names[k]} 确认授权</h3><p>${gateSteps[k]}</p></div></div>
 <div class="setupItem">${I('send')}<div><h3>在同一个项目发一句话</h3><p>保持助手打开，在原工具发送以下内容。无需传入代码或账号。</p></div></div>
 <div class="tryPrompt"><span>${testSentence}</span>${btn('copyTrial','复制','copy','tiny link')}</div>
 <div class="verifyState" id="connectionProgress" role="status" data-key="${k}"></div>
 <p class="hint">若无响应，核对工作目录和授权。结束通知只说明本轮停止，不会替你判定测试通过。</p>
 <div class="formActions actions">${btn('sources','返回工具列表','','link')}${btn('cancel','稍后验证','','soft')}<button id="inspectPrompt" data-act="reviewPrompt" data-key="${k}" class="primary" hidden>查看开发记录</button></div></div>`)
 signalLine()
}
function connectionRow(plan){
 const k=plan.source,active=readySource(k),selected=project.sources.includes(k),manual=plan.state==='ready'&&!plan.managed
 const action=plan.state==='partial'?'更新配置':plan.state==='ready'?'开启接收':'一键接入'
 const state=plan.state==='conflict'?'需手动检查':plan.state==='ready'?(active?connectionStatus(k):'已有配置'):plan.state==='partial'?'需要更新':active?'仅开启接收':plan.known?'已检测到':'未检测到'
 return `<div class="connRow">
 <div class="connLine"><div class="toolName"><strong>${names[k]}</strong><span class="flag ${active&&arrivals.get(k)?.prompt?'on':''}">${state}</span></div>
 <div class="actions">${plan.state==='conflict'?'':active&&plan.state==='ready'?btn('checkLink','验证接入','send','tiny soft',k):btn('enableLink',action,'plug','tiny primary',k)}</div></div>
 <div class="connMeta"><small>${safe(plan.path)}</small><div class="actions">${selected?btn('muteLink','停用','','tiny link',k):''}${plan.managed?btn('removeLink','移除配置','','tiny danger',k):''}</div></div>
 ${plan.state==='conflict'||plan.state==='partial'||manual?`<p class="hint">${safe(plan.message)}</p>`:''}</div>`
}
async function connectors(){
 if(!project||paused)return toast('请先选择并恢复项目。')
 if(!host?.connections)return sources()
 const tree=project.worktree,config=await host.settings()
 if(config.platform!=='darwin')return sources()
 if(!project||tree!==project.worktree||paused)return
 modal('接入开发工具','<p id="lookup">正在检查本机工具和本项目的通知配置…</p>')
 const el=$('#lookup')
 const response=await host.connections(tree)
 if(!panel.open||el!==$('#lookup')||project?.worktree!==tree)return
 if(!response?.ok)return modal('无法检查接入',`<p>${safe(response?.error||'请重新选择项目后重试。')}</p><div class="actions formActions">${btn('advanced','手动配置','book-open','soft')}</div>`)
 plans=response.values
 const score=p=>Number(readySource(p.source))*4+Number(p.state==='ready'||p.managed)*2+Number(p.known)
 const rank=['codex','cursor','claude','qwen']
 const order=plans.slice().sort((a,b)=>score(b)-score(a)||rank.indexOf(a.source)-rank.indexOf(b.source))
 modal('接入开发工具',`<div class="integration"><div class="projectLabel">${I('folder-open')}<span>${safe(project.root)}</span></div>
 <p class="hint">只在你确认后合并本项目的通知配置。原有设置保留，客户端的信任审核仍由你完成。未检测到的工具也可选择。</p>
 <div class="connList">${order.map(connectionRow).join('')}</div>
 <p class="hint">停用会停止接收，移除只撤销本助手添加的配置。配置包含本机路径，请勿提交到共享仓库。</p>
 <div class="row connFoot">${btn('advanced','手动配置与命令行','book-open','link tiny')}${btn('sources','重新检查','refresh-cw','tiny soft')}</div></div>`)
}
async function connectTool(key,action){
 if(op||!project||paused||!panel.open)return
 const item=plans.find(t=>t.source===key)
 if(!item)return
 op=true
 const tree=project.worktree
 const anchor=$('.connList')
 try{
  const res=await host.changeConnection({action,source:key,tree,revision:item.revision})
  if(res?.cancel||!project||tree!==project.worktree)return
  if(!res?.ok)return hint(res?.error||'操作未完成，请重新检查。')
  if(action!=='enable')arrivals.delete(key)
  if(!anchor||!panel.open||anchor!==$('.connList'))return
  if(action==='enable')nextSteps(key)
  else {await connectors();hint(action==='remove'?'已移除本助手添加的配置。请在客户端重新加载。':'已停止接收。项目配置保留，之后可重新开启。')}
 }finally{op=false}
}


function usage(){modal('选择你的接入方式',`<h3>用自己的工具继续开发</h3><p class="hint">任何客户端都可以粘贴要求、打开报告。不读取聊天历史。仅在你选择并授权测试脚本后才会运行。</p>
 <div class="inset"><h3>自动跟踪复验</h3><p>选项目，添加本轮要求，再选择项目里的 JUnit XML。关联用例后，在原来的工具重跑。报告有更新时，助手会按受测版本核对。</p></div>
 <h3>接收新指令</h3><p class="hint">在 Mac 选择项目后，可按需启用 Claude Code、Qwen Code、Cursor、Codex 或本机命令行。Windows 可使用项目与报告跟踪。其他工具可通过选区快捷键或粘贴分享要求。</p>${dialogActions('选择项目','project')}`)}
async function sources(){
 if(!project||paused)return toast('请先选择并恢复项目。')
 const config=await host.settings()
 if(config.platform==='win32')return modal('项目报告跟踪',`<p>Windows 支持本地文件变化和项目内的报告更新。选择项目内已有的 XML 报告，用“关联用例”登记下次验证。可在设置中按需开启选区快捷键。</p>${dialogActions('跟踪报告','watch')}`)
 if(!project)return
 modal('手动接收与配置',`<p>此处只调整本轮接收来源，不写项目文件。要自动配置，请返回工具列表。取消勾选将同时取消该来源的自动恢复。</p>
 ${Object.keys(names).map(k=>`<div class="row"><label class="checkline"><input type="checkbox" name="source" value="${k}" ${project.sources.includes(k)?'checked':''}>${names[k]}</label>${btn('guide','接入说明','book-open','tiny link',k)}</div>`).join('')}
 <p class="hint">客户端可传入新指令、结束状态和回复摘要，本机命令行还能登记受测范围和结果。材料留在当前会话，按来源接收。只在可信工作目录启用，其他同账户进程也可能提交本机事件。</p>
 <p class="hint">取消勾选并保存会停止接收。停用后请在原工具移除对应通知配置。暂停或退出将中断待接收的运行。</p>${btn('sources','返回工具列表','plug','tiny link')}${dialogActions('保存接收范围','allow')}`)
}
async function guide(k){
 const selected=$$('input[name=source]:checked').map(t=>t.value)
 const result=await host.instructions(k)
 if(!result.ok)return hint('当前无法生成说明。')
 const name={claude:'.claude/settings.local.json',qwen:'.qwen/settings.json',cursor:'.cursor/hooks.json',codex:'.codex/hooks.json'}[k]
 const limit=k==='cursor'?'仅适用本地桌面单根工作区，支持新指令和停止通知。':k==='codex'?'仅适用可信本地项目，需要在客户端里审核通知配置。':'' 
 const cmd=k==='manual'?result.config+' prompt --project .':result.config
 modal(names[k]+' 接入说明',`<p>${k==='manual'?'在项目目录通过标准输入分享本轮要求。下面只是一条命令模板，请先在接收范围启用命令行。':'在助手中保存接收范围后，请将下方事件配置手动合并到项目内的 '+name+'，不要覆盖已有设置。检查应用路径后在客户端确认。不要提交到仓库。'}</p>
 <p class="hint">${limit}</p><textarea id="configText" rows="8" readonly aria-label="本机配置内容">${safe(cmd)}</textarea>
 <p class="hint">发送一条没有敏感内容的要求，在“开发记录”检查是否收到。未收到时可改用主动粘贴。移动应用后要重新生成配置。</p>
 <div class="actions formActions">${btn('return','返回接收范围')}${btn('copySetup','复制配置','copy','primary')}</div>`)
 $('#panel [data-act=return]').onclick=async()=>{await sources();$$('input[name=source]').forEach(el=>el.checked=selected.includes(el.value))}
 $('#panel [data-act=copySetup]').onclick=()=>copy(cmd)
}
async function run(fn,msg){
 if(busy)return
 if(!host)return hint('请使用桌面程序访问本地项目。')
 busy=true
 try{
  const res=await fn()
  if(res?.cancel)return
  if(!res?.ok)return hint(res?.error||'操作没有完成，请重试。')
  close();draw()
  if(msg)toast(msg)
 }catch{hint('操作未完成，请重试。')}finally{busy=false}
}
// File-picker replies and tracker events travel on separate IPC channels.
// Continue only when the matching project/report has actually reached the view.
let selectionReady=null
function waitForSelection(matches){
 if(matches())return Promise.resolve(true)
 return new Promise(resolve=>{
  const finish=ok=>{clearTimeout(timer);selectionReady=null;resolve(ok)}
  const timer=setTimeout(()=>finish(false),4000)
  selectionReady=()=>{if(matches())finish(true)}
 })
}
function openProject(openConnections=false){
 if(!host)return toast('项目跟踪需要桌面应用。')
 const f=async()=>{
  let success=false
  await run(async()=>{
   const r=await host.chooseProject()
   if(!r?.ok)return r
   success=await waitForSelection(()=>!!project&&(!r.worktree||project.worktree===r.worktree))
   if(!success)return {ok:false,error:'未取得项目状态，请刷新项目后再接入。'}
   return r
  },openConnections?'':'已打开所选项目')
  if(success&&openConnections&&project){if(openConnections==='auto')await setupAuto();else await connectors()}
 }
 if(project)return ask('切换项目','切换后会停止当前跟踪并清空本轮要求与证据。','选择新项目',f)
 if(openConnections==='auto')return f()
 modal('打开项目',`<p>仅在你选择的项目内读取常用源码、配置与测试文件，计算本机内容快照。已知的凭据、链接和生成目录会排除。不要选择含机密的总目录。</p>
 <div class="inset">默认只读。已授权自动验收的项目会核对环境，按需运行工程测试。接入未变时会恢复接收。关闭项目会停止跟踪，可在项目设置中撤销长期授权。</div>${dialogActions('选择文件夹','continue')}`)
 $('#panel [data-act=continue]').onclick=f
}
function importLocal(file){
 if(!file||file.size>2097152||!/\.xml$/i.test(file.name))return hint('请选择小于 2 MB 的 JUnit XML 文件。')
 const list=reports
 file.text().then(xml=>{
  if(list!==reports)return
  if(panel.open)return hint('请先关闭对话框，重新打开报告。')
  addReport({path:file.name,xml,mtimeMs:file.lastModified},'单独导入')
  issueOnly=true;go('reports')
 }).catch(()=>hint('未能加载报告。请检查 XML 正确性和用例数量。'))
}
function act(a,k){
 const r=currentReq()
 switch(a){
 case 'cancel':host?.cancelModel();close();break
 case 'privacy':modal('本机处理范围','<p>默认只在本轮处理。选择开启本机留存后保留项目要求和复验摘要 30 天。一键接入时，会保存本项目的通知配置和本机接入记录，可在接入工具中停用或移除。未授权时不读取项目，不监听剪贴板，不执行导入记录中的命令。完全退出后清空未留存内容。</p><div class="inset">桌面设置可自愿开启全局选区快捷键、托盘和本机模型。启用模型只会在点击模型拆分时发送这次提供的指令。</div><p>请勿粘贴凭据。报告只显示用例名称、分组、状态和简短原因，不显示完整日志。此工具不能替代实际业务验收。</p>');break
 case 'usage':usage();break
 case 'projectInfo':if(project)modal('当前读取范围',`<p class="pre">${safe(project.root)}</p><div class="inset"><h3>${Object.keys(project.files).length} 个文件 · 本轮变更 ${project.changes.length} 个</h3><small>最后检查 ${stamp(project.checkedAt)} · ${paused?'已暂停':'按内容快照核对'}</small><small>报告　${safe(project.watchReports.join('、')||'未选择')}</small><small>事件　${safe(project.sources.map(k=>names[k]).join('、')||'未接收')}</small></div>
 <div class="scrollList">${project.changes.map(c=>`<div class="reportline">${safe(c.path)}<small>${safe(c.status)}</small></div>`).join('')||'<p class="hint">尚无本轮变更</p>'}</div><p class="hint">只对纳入范围的文件计算快照，外部依赖和运行环境需另行核对。</p><div class="actions formActions">${btn('project','切换项目','folder-open','soft')}${btn('cancel','返回')}</div>`);break
 case 'project':openProject();break
 case 'startAuto':openProject('auto');break
 case 'pause':run(()=>host.pause(!paused));break
 case 'chooseAndConnect':openProject(true);break
 case 'sources':connectors();break
 case 'advanced':sources();break
 case 'enableLink':connectTool(k,'enable');break
 case 'muteLink':connectTool(k,'disable');break
 case 'removeLink':connectTool(k,'remove');break
 case 'copyTrial':copy(testSentence);break
 case 'checkLink':nextSteps(k);break
 case 'reviewPrompt':close();go('events');break
 case 'guide':guide(k);break
 case 'allow':run(()=>host.sources($$('input[name=source]:checked').map(el=>el.value)),'接收范围已更新');break
 case 'refresh':run(()=>host.refresh(),'已刷新项目');break
 case 'returnPrompt':{
   const ev=events.find(e=>e.id===k)
   if(ev?.hiddenPrompt){ev.prompt=ev.hiddenPrompt;ev.hiddenPrompt=null;editPrompt(ev.prompt.raw,ev)}
   break
 }
 case 'batchReport':{
   if(paused)return
   void (async()=>{
    let proceed=false
    const tree=project?.worktree
    await run(async()=>{
     const answer=await host.chooseReport(false)
     if(!answer?.ok)return answer
     proceed=await waitForSelection(()=>project?.worktree===tree&&(answer.report?project.watchReports.includes(answer.report):!!watchedReport()))
     if(!proceed)return {ok:false,error:'未取得所选报告，请刷新项目后重新关联。'}
     return answer
    })
    if(proceed&&watchedReport())batch()
    else if(proceed)toast('未能读取该报告，请检查文件格式。')
   })();break
 }
 case 'batch':batch();break
 case 'relay':relayPanel();break
 case 'relayStart':void startRelay();break
 case 'relayInfo':relayInfo();break
 case 'relayCopy':if(relayActive())void copy(relay.guidance);break
 case 'relayOff':if(project){if(relay?.automatic)void host.autoControl(project.worktree,'cancel');else void host.closeReview(project.worktree)}break
 case 'autoSetup':void setupAuto();break
 case 'autoManage':manageAuto();break
 case 'comparison':{
  if(!projectMode||!project)break
  const tree=project.worktree,mode=projectMode.compare?'comparison-off':'comparison-on'
  void host.autoControl(tree,mode).then(r=>{
   if(tree!==project?.worktree||r.cancel)return
   if(r.ok){close();toast(mode==='comparison-on'?'本次允许核对旧会话。':'本次已停用旧会话核对。')}
   else hint(r.error)
  })
  break
 }
 case 'changeAuto':void setupAuto(true);break
 case 'memories':void showMemories();break
 case 'autoRetry':void host.autoControl(project.worktree,'rebuild').then(r=>{if(!r.ok)hint(r.error)});break
 case 'autoForget':ask('撤销这个项目的自动授权？','将停止执行，将清除本机项目记忆，今后要重新开启才能自动运行工程测试。','撤销授权',async()=>{
   const r=await host.autoControl(project.worktree,'forget')
   if(!r.ok)toast(r.error)
  });break
 case 'relayHide':if(!relayActive()){relay=null;draw()}break
 case 'inspect':void inspectProject();break
 case 'framework':frameworkPanel();break
 case 'conversation':conversationPanel();break
 case 'freshRound':freshRound();break
 case 'copyCases':copy(casePlan(requirements));break
 case 'copyProtocol':copy('当我的指令包含明确业务要求时，请在最终回复末尾用单独一行【验收要求】开头、单独一行【验收结束】收尾。中间每行一项，只列出我明确提出的要求，最多 12 项。没有新要求时省略。不要列入执行命令、脚本、凭据或你的猜测。');break
 case 'collect':conversation=true;collectExisting();close();go('tasks');afterAdding();break
 case 'disableCollect':takeBreak();break
 case 'browseRunner':void startSmart('browse');break
 case 'quickGrant':void startSmart('recommend');break
 case 'makeTests':void startSmart('generate');break
 case 'runSettings':settingsRun();break
 case 'runNow':void executeChecks();break
 case 'grant':case 'grantAuto':void chooseRunner(a==='grantAuto');break
 case 'offRun':{
   conversation=false;clearAuto();void host.stopRunner(project.worktree);close();draw();toast('已停止运行并撤销本轮授权。');break
 }
 case 'keepHistory':
   if(hasPrior)ask('替换已有本机记录？','将用本轮清单替换当前项目上次保存的摘要。原摘要将无法恢复。','替换并开启',enableHistory)
   else enableHistory()
   break
 case 'deleteHistory':
   ask('清除本项目的本机记录？','只删除助手保存的历史摘要。本轮清单仍可使用，退出后不会恢复。','确认清除',async()=>{
    const tree=project.worktree;retention=false
    const result=await host.reviewHistory(tree,'clear').catch(()=>({ok:false}))
    if(project?.worktree!==tree)return
    if(result.ok){lastSaved='';savingError='';hasPrior=false}
    else{retention=true;savingError='未能删除历史，留存仍然开启。请检查本机权限。'}
    draw();toast(result.ok?'已删除历史摘要并关闭留存。':savingError)
   });break
 case 'rearm':{
  const report=watchedReport(),bound=autoRows()
  if(!report||!bound.length)return batch()
  try{
   const n=armAll(requirements,bound.map(t=>[t.id,t.binding.test]),project,report,uuid,Date.now(),snap)
   push('一键登记复验',n+' 项已登记。');runText='等待已选报告更新，请在原工具里重跑。';draw()
  }catch(e){toast(e.message)}
  break
 }
 case 'watch':case 'unwatch':
  if(paused)return hint('请先恢复跟踪。')
  run(async()=>{
    const res=await host.chooseReport(a==='unwatch')
    if(res?.ok){for(const row of requirements)if(row.binding)row.binding.waiting=false;tab='reports'}
    return res
  },a==='watch'?'请回到清单关联用例。':'已停止跟踪这份报告。');break
 case 'clear':case 'disconnect':
  ask(project?'关闭项目并清空？':'清空本轮？','本轮内容将从内存清除，已留存的本机摘要和源文件不受影响。','确认清空',async()=>{
   if(project)await host.disconnect()
   reset();draw()
  });break
 case 'import':$('#file').click();break
 case 'parse':preview($('#quick').value);break
 case 'new':editPrompt(draftText);break
 case 'issues':issueOnly=true;draw();break
 case 'allCases':issueOnly=false;draw();break
 case 'open':case 'all':filter=a;draw();break
 case 'toReports':go('reports');break
 case 'focus':focused=k;draw();if(innerWidth<=800)$('#detail')?.scrollIntoView({block:'start'});break
 case 'bind':bind();break
 case 'note':
  modal('补充记录',`<p>${safe(r.title)}</p><textarea id="note" placeholder="记录你看到的结果，请勿粘贴凭据。"></textarea><p class="hint">手工记录不会使任务自动通过。</p>${dialogActions('加入记录','manual')}`)
  $('#panel [data-act=manual]').onclick=()=>{
   const note=sanitize($('#note').value,1000);if(!note)return hint('请填写实际观察。');if($('#note').value.length>1000)return hint('单次记录请控制在 1000 字符以内。')
   r.history.push({note,at:now()});push('补充手工记录',r.title);close();draw()
  };break
 case 'retire':
  if(r.retired&&requirements.some(v=>!v.retired&&v.title===r.title))return toast('当前已有相同要求。')
  ask(r.retired?'恢复这条要求？':'撤回这条要求？',r.retired?'恢复后需要重新核对证据。':'原来的记录仍可查看，这条要求不再纳入本轮待处理清单。',r.retired?'确认恢复':'确认撤回',()=>{
   r.retired=r.retired?'':'已由用户撤回。';if(!r.retired)r.at=now();r.binding=null;r.history.push({note:r.retired||'用户恢复了要求。',at:now()});push(r.retired?'撤回要求':'恢复要求',r.title);draw()
  });break
 case 'copyOne':copy(requestText([annotated().find(t=>t.id===focused)]));break
 case 'copyPending':copy(requestText(todo()));break
 case 'copySummary':copy(['编程验收记录 · '+(project?tLabel(project.root):'本轮任务')+(paused?'（跟踪已暂停）':''),...annotated().map((r,i)=>`${i+1}. ${r.title}（${r.state}）\n${r.reason}${r.binding?'\n用例　'+r.binding.test:''}`),'仅覆盖所列要求和关联用例，未发布项目。'].join('\n\n'));break
 case 'take':case 'dismiss':{
   const entry=events.find(e=>e.id===k)
   if(!entry?.prompt)return
   if(a==='take')preview(entry.prompt.raw,entry)
   else{entry.prompt=null;draw()}break
 }
 }
}
$('#logo').innerHTML=I('square-check-big')
$('#privacy').innerHTML=I('shield-check')+'本机处理'
document.addEventListener('click',e=>{
 const b=e.target.closest('button')
 if(!b||b.disabled)return
 if(b.dataset.tab)go(b.dataset.tab)
 else if(b.dataset.act)act(b.dataset.act,b.dataset.key)
})
$('#file').onchange=e=>{importLocal(e.target.files[0]);e.target.value=''}
window.addEventListener('dragover',e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault()})
window.addEventListener('drop',e=>{if(!e.dataTransfer.files.length)return;e.preventDefault();if(!panel.open){if(e.dataTransfer.files.length!==1)return toast('请一次只导入一份报告。');importLocal(e.dataTransfer.files[0])}})
area.addEventListener('input',e=>{if(e.target.id==='quick')draftText=e.target.value})
panel.addEventListener('input',()=>{if($('#formhint'))$('#formhint').textContent=''})
area.addEventListener('change',e=>{if(e.target.id==='reportPicker'){rid=e.target.value;draw()}})
panel.addEventListener('cancel',()=>host?.cancelModel())
host?.onUpdate(state=>{projectUpdate(state);selectionReady?.()})
host?.onReview?.(receiveReview)
host?.onAutomatic?.(automaticState)
host?.onControl(s=>{
 if(s==='disconnected')reset()
 if(s==='runner-off'){
  const wasActive=!!permit;clearAuto()
  if(wasActive)runText='入口、构建配置或报告已变化，测试授权已停止。请检查后重新授权。'
  for(const r of requirements)if(r.binding)r.binding.waiting=false
 }
 if(s==='paused'||s==='resumed'){if(s==='paused'){projectMode=null;relay=null}conversation=!!projectMode;turns.clear();clearAuto();arrivals.clear();close();paused=s==='paused';for(const r of requirements)if(r.binding)r.binding.waiting=false}
 if(s==='连接失败'){paused=!!project;toast('请重新选择项目。')}
 draw()
})
host?.onSelection(text=>{
 if(document.querySelector('dialog[open]'))return
 if(text?.trim()&&text.length<=4200)preview(text)
 else{editPrompt();hint(text?.length>4200?'选区过长，请分段提供。':'未取得选中文字，请手工粘贴。')}
})
draw()
