import {icon as I} from '../shared/icons.js'
import {sanitize,segments,interpret,fresh,snap,parseJUnit,linkResult,statusOf,suggested,requestText} from './engine.mjs'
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
function hint(s){if(panel.open)$('#formhint').textContent=s;else toast(s)}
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
    if(r.binding&&(r.binding.test!==binding.test||JSON.stringify([...r.binding.paths].sort())!==JSON.stringify(binding.paths))){
     push('证据范围不同',r.title+' 的用例或关联文件不同，请核对来源。');continue
    }
    if(!r.binding)r.binding={test:binding.test,paths:binding.paths,id:uuid(),path:e.report.path}
    const ref=snap({...e,complete:e.confirmedVersion},binding.paths)
    newReceipt(r,report,ref,JSON.stringify([e.worktree,e.sessionId,e.taskId,e.runId]),e.at)
   }
  }catch{push('报告无法解析','保留原验收结论，请检查报告结构。')}
 }else if(e.type==='prompt'){
  const orig=String(e.text||'')
  if(orig)push(label,orig,'prompt',e.at,{raw:orig,source:src})
 }else push(label,e.type==='change'?e.paths.join('、'):e.type==='stop'?'已收到本轮结束通知。验收结论仍以运行证据为准。':'请核实最近的执行情况。',e.type,e.at)
}
function projectUpdate(state){
 if(project&&project.worktree!==state.worktree)reset()
 const old=project
 if(old)for(const k of old.sources)if(!state.sources.includes(k))arrivals.delete(k)
 project={...state,events:[],reports:state.reports.map(({hash,path,mtimeMs})=>({hash,path,mtimeMs}))}
 if(!old)push('项目已打开',tLabel(state.root)+' · 开始跟踪本轮变化。')
 else if(old.snapshot!==project.snapshot){
  const files=[...new Set([...Object.keys(old.files),...Object.keys(project.files)])].filter(p=>old.files[p]!==project.files[p])
  push('项目有新的变化',files.length+' 个文件发生变化。'+files.slice(0,5).join('、'))
 }
 for(const event of state.events)applyEvent(event)
 for(const input of state.reports){
  const key='watch:'+JSON.stringify([input.path,input.hash,input.mtimeMs])
  if(seen.has(key))continue
  try{
   const rep=addReport(input,'项目报告')
   for(const r of requirements){
    const b=r.binding,base=b?.baseline
    if(r.retired||!base||!b.waiting||b.path!==rep.path||base.hash===rep.hash&&base.mtimeMs===rep.mtimeMs)continue
    const confirmed=rep.mtimeMs>=base.time-1&&rep.mtimeMs<=Date.now()+1000&&base.ref.snapshot===project.snapshot&&fresh(base.ref,project)
    newReceipt(r,rep,{...base.ref,complete:confirmed},key,now())
   }
   seen.add(key)
  }catch(err){push('未能读取报告',err.message);seen.add(key)}
 }
 const next=new Set(annotated().filter(r=>['需复验','未通过'].includes(r.state)).map(r=>r.id+r.state))
 const count=[...next].filter(key=>!prevAlerts.has(key)).length;if(!paused)prevAlerts=next
 if(count&&!paused)host?.notify(count)
 draw()
}
const startView=()=>`<div class="welcome">
 <div class="intro"><div><div class="art"><span>${I('folder-git-2')}</span><i class="steps"></i><span>${I('flask-conical')}</span><i class="steps"></i><span>${I('circle-check')}</span></div><h2>打开一个项目<br>核对每个要求的验证依据</h2>
 <p>跟踪文件变化，对照测试结果。上次通过后又改过的代码，会提示你重新验证。</p>
 <div class="actions">${btn('project','选择项目','folder-open','primary')}${btn('chooseAndConnect','接入开发工具','plug','link')}</div></div>
 <small>先选目录再读取，不执行项目命令。接入配置需另行确认。</small></div>
 <div class="quick"><h2>先从一段要求开始</h2><p class="hint">粘贴你交给任意编程工具的指令，可以继续补充或撤回。</p>
 <textarea id="quick" placeholder="例如，导出订单要保留部门筛选。&#10;没有结果时，禁用导出按钮。" aria-label="本轮要求"></textarea>
 <div class="actions">${btn('parse','整理要求','arrow-right','primary')}</div></div>
 </div>
 <div class="standalone row"><div><h3>已经有测试报告？</h3><small>直接打开或拖入 JUnit XML，查看失败、跳过和执行错误。无需选择项目。</small></div>${btn('import','打开测试报告','file-up','soft')}</div>`
function header(){
 const rows=annotated(),active=rows.filter(r=>!r.retired),verified=active.filter(r=>!need(r))
 const summary=active.length?`${active.length} 项有效要求，${verified.length} 项已验证，${active.length-verified.length} 项待处理。${rows.length-active.length?'另有 '+(rows.length-active.length)+' 项已撤回。':''}`:project?project.sources.length?'接收新指令后，请核对候选要求。只有关联的测试证据才能用于验收。':'可接入开发工具接收新指令，也可以直接添加要求。':'支持来自任意工具的任务说明与运行结果。'
 const name=project?tLabel(project.root):rows.length?'本轮任务':tab==='reports'?'测试报告':tab==='events'?'开发记录':'开始验收'
 const buttons=project||rows.length||tab!=='tasks'?`<div class="actions">${!project?btn('project','选择项目','folder-open','paper'):btn('sources','接入工具','plug','paper')}${btn('import','导入报告','file-up','paper')}${btn('new','添加要求','plus','primary')}</div>`:''
 head.innerHTML=`<div class="row mast"><div><div class="caption">${I(project?'git-branch':'shield-check')}${project?'项目验收':'本机工作区'}</div><h1>${safe(name)}</h1><p class="sub">${summary}</p></div>${buttons}</div>`+
 (project?`<div class="section"><span class="minor">${I('folder-git-2')}</span><div class="fill"><b>${paused?'已暂停':project.complete?'正在跟踪':'读取受限'} · ${safe(project.branch||'本机目录')}</b><p class="meta">${Object.keys(project.files).length} 个文件 · 本轮变更 ${project.changes.length} 个 · ${project.sources.length} 个事件来源</p></div>
 <div class="actions">${btn('projectInfo','查看范围','eye','tiny')}${paused?'':btn('refresh','刷新','rotate-cw','tiny')}${btn('pause',paused?'恢复':'暂停',paused?'play':'pause','tiny')}${btn('disconnect','关闭项目','unplug','tiny')}</div></div>`:'')
 if(project&&!paused&&project.listening!==false&&project.sources.some(k=>k!=='manual')){
  const shown=project.sources.filter(k=>k!=='manual')
  const arrived=shown.filter(k=>arrivals.get(k)?.prompt)
  const label=arrived.length?'已收到 '+arrived.map(k=>names[k]).join('、')+' 指令':shown.map(k=>names[k]).join('、')+' · 等待首条指令'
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
 if(!rows.length)return `<div class="surface empty">${I('clipboard-list')}<h3>还没有本轮要求</h3><p>${events.some(e=>e.prompt)?'收到新的开发指令，确认提取内容后生成清单。':'可以只查看执行结果。要判断需求是否满足，请先添加要求。'}</p>${btn('new','添加要求','plus','primary')} ${btn('toReports','查看报告','flask-conical','soft')}</div>`
 const view=filter==='open'?pending:rows
 const choice=view.find(t=>t.id===focused)||view[0];focused=choice?.id||''
 return `<div class="pair"><div class="surface"><div class="listhead"><div class="row"><h2>验收清单</h2>${btn('clear','清空本轮','','tiny')}</div>
 <div class="tabs">${btn('all','全部 '+rows.length,'',filter==='all'?'active':'')}${btn('open','待处理 '+pending.length,'',filter==='open'?'active':'')}</div></div>
 <div class="listing">${view.map(r=>`<button data-act="focus" data-key="${r.id}" class="item ${choice?.id===r.id?'active':''}"><span class="item-text"><strong>${safe(r.title)}</strong><small>${safe(r.reason)}</small></span>${badge(r.state)}${I('chevron-right')}</button>`).join('')||'<div class="empty">没有待处理项</div>'}</div>
 <div class="row below">${btn('copySummary','复制记录','copy','tiny')}${pending.length?btn('copyPending','复制补验清单','clipboard-list','soft tiny'):''}</div></div>
 ${choice?renderDetail(choice):''}</div>`
}
function renderDetail(r){
 const h=r.history.slice().reverse()
 return `<div class="surface" id="detail"><div class="pad"><div class="titleLine"><h2>${safe(r.title)}</h2>${badge(r.state)}</div>
 <div class="inset"><small>${safe(r.source)} · ${stamp(r.at)}</small><p>${safe(r.orig)}</p></div>
 <div class="row"><h3>判断依据</h3><div class="actions">${!r.retired?btn('note','补充记录','plus','tiny link'):''}${btn('retire',r.retired?'恢复要求':'撤回要求','','tiny')}</div></div>
 ${r.binding?`<p class="hint">关联用例　${safe(r.binding.test)}<br>受测范围　${safe(r.binding.paths.join('、')||'项目内全部跟踪文件')}</p>`:''}
 ${h.length?h.map(e=>`<div class="line"><div class="row"><b>${safe(e.note?'手工补充':e.state)}</b><time>${stamp(e.at)}</time></div><p>${safe(e.note||e.reason)}</p>${e.note?'':`<small>${safe(e.test)} · ${e.ref.complete?'受测快照 '+safe(e.ref.snapshot.slice(0,9)):'未确认受测版本'}</small>`}</div>`).join(''):'<p class="paneTip">暂无运行证据。添加要求、修改文件或手工说明都不会自动判为通过。</p>'}</div>
 <div class="next"><h3>${r.retired?'已移出本轮':need(r)?'下一步':'已覆盖范围'}</h3><p>${safe(r.retired||(!need(r)?'本结论仅覆盖已关联的用例和范围，不代表其他场景也通过。':r.binding?.waiting?'在原工具中执行对应测试并更新所选报告。助手会自动核对结果。':suggested(r)))}</p>
 <div class="actions">${r.retired?'':btn('bind',r.binding?'登记复验':'关联用例','flask-conical','primary')}${need(r)?btn('copyOne','复制补验要求','copy','tiny'):''}</div></div></div>`
}

function reportsView(){
 const r=currentReport()
 const top=`<div class="surface pad"><div class="row"><div><h2>运行结果</h2><small>只有版本和用例可核对时，才更新需求的验证状态。</small></div>${project?`<div class="actions">${btn('watch',project.watchReports.length?'更换跟踪报告':'跟踪项目报告','file-search','soft')}${project.watchReports.length?btn('unwatch','停止跟踪','','tiny'):''}</div>`:''}</div>`
 if(!r)return top+`<div class="empty">${I('flask-conical')}<h3>还没有报告</h3><p>选择已有的 JUnit XML 文件，或直接拖入。每份不超过 2 MB，最多 1000 条用例。${project?'要复验，请先选择“跟踪项目报告”。':''}</p>${btn('import','选择本地报告','file-up','primary')}</div></div>`
 const issues=r.cases.filter(c=>c.state!=='无失败标记'),failed=r.cases.filter(c=>['未通过','执行错误'].includes(c.state))
 const list=issueOnly?issues:r.cases
 return top+`<div class="row sheethead"><div class="fill"><b>${safe(tLabel(r.path))}</b><small>${safe(r.kind)} · ${stamp(r.mtimeMs)} · ${r.cases.length} 条记录，${failed.length} 条失败或出错。</small></div>${pick('reportPicker',reports.slice().reverse().map(x=>[x.id,tLabel(x.path)+' · '+stamp(x.mtimeMs)]),r.id,'切换运行报告')}</div>
 ${r.conflict?'<p class="inset warn">报告汇总与明细不一致，不能据此自动判定通过。</p>':''}
 <p class="hint">报告中的无失败标记只说明当前记录没有失败标签，不代表本轮所有要求都满足。未关联的文件只用于查看。</p>
 <div class="tabs">${btn('issues','需关注 '+issues.length,'',issueOnly?'active':'')}${btn('allCases','全部 '+r.cases.length,'',issueOnly?'':'active')}</div>
 ${list.map(c=>`<div class="reportline"><div><b>${safe(c.name)}</b><small>${safe(c.group)}${c.eligible?'':' · 不可单独绑定'}</small>${c.summary?'<small>报告摘要　'+safe(c.summary)+'</small>':''}</div>${badge(c.state)}</div>`).join('')||'<div class="empty">没有需要关注的用例明细。</div>'}</div>`
}
function eventView(){
 return `<div class="surface pad"><div class="row"><div><h2>本轮开发记录</h2><small>新指令先整理为候选项，任务停止不会自动宣布通过。</small></div>${btn(project?'sources':'usage','如何接入','plug','soft tiny')}</div>
 ${events.map(e=>`<div class="line"><div class="row"><b>${safe(e.title)}</b><time>${stamp(e.at)}</time></div><p>${safe(e.body)}</p>${e.prompt?`<div class="actions">${btn('take','核对候选要求','list-checks','soft tiny',e.id)}${btn('dismiss','忽略','','tiny',e.id)}</div>`:''}</div>`).join('')||'<div class="empty">选择一个项目，或者在清单中新增要求，即可看到本轮变化。</div>'}</div>`
}
function draw(){
 const quick=draftText
 header()
 const waiting=events.filter(e=>e.prompt)
 const candidates=waiting.length?interpret(waiting[0].prompt.raw,requirements):[]
 const glimpse=candidates.slice(0,3).map(t=>t.action+' · '+t.title.slice(0,52)+(t.title.length>52?'…':'')).join('　/　')
 area.innerHTML=(waiting.length&&tab==='tasks'?`<div class="section"><div class="fill"><b>收到 ${waiting.length} 条开发指令</b> · ${safe(waiting[0].prompt.source)}<small>${safe(glimpse||"指令需要人工确认。")}</small></div>${btn('take','核对新要求','arrow-right','paper tiny',waiting[0].id)}</div>`:'')+
  (tab==='tasks'?tasksView():tab==='reports'?reportsView():eventView())
 if(quick&&$('#quick'))$('#quick').value=quick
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
 const parts=interpret(raw,requirements,override)
 if(!parts.length)return editPrompt(raw,evt)
 const prior=requirements.filter(r=>!r.retired).map(r=>[r.id,r.title])
 modal('核对候选要求',`<p class="hint">逐项确认后加入清单。替换会保留旧记录，新要求需要重新核实。最多处理 40 项。</p>
 ${parts.map((r,i)=>`<div class="formitem"><div class="actions"><input type="text" value="${safe(r.title)}" aria-label="要求 ${i+1}">${pick('action'+i,[['新增','新增'],['撤回','撤回'],['替换','替换'],['忽略','忽略']],r.action,'第 '+(i+1)+' 项操作')}</div>
 <div class="prior" ${['新增','忽略'].includes(r.action)?'hidden':''}><label class="field" for="old${i}">原来的要求</label>${pick('old'+i,[['','选择要调整的要求'],...prior],r.previous,'选择原要求')}</div></div>`).join('')}
 <div class="actions formActions">${btn('backEdit','返回原文')}${btn('apply','确认更新清单','check','primary')}</div>`)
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
  const records=additions.map(a=>requirement(a.title,sanitize(raw,4200),evt?.prompt?.source||'用户输入'))
  requirements.push(...records)
  if(evt)evt.prompt=null;else draftText=''
  push('用户确认清单',`新增 ${records.length} 项，停用 ${oldIds.length} 项。`)
  focused=records[0]?.id||'';filter='all';close();go('tasks')
 }
}
function bind(){
 const r=currentReq()
 if(!project||paused)return modal('先连接本机项目',`<p>关联用例需要核对受测版本。请先选择或恢复项目，然后跟踪项目内的一份现有 JUnit XML 报告。</p><div class="actions formActions">${btn(project?'pause':'project',project?'恢复跟踪':'选择项目','folder-open','primary')}</div>`)
 const report=reports.slice().reverse().find(d=>d.path===project.reports[0]?.path&&d.hash===project.reports[0]?.hash&&d.kind==='项目报告')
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
   if(!project?.complete||paused||project.reports[0]?.hash!==report.hash)return hint('项目或报告已变化，请重新登记。')
   if(paths.some(p=>!Object.hasOwn(project.files,p)))return hint('部分文件未包含在跟踪范围，请核对相对路径。')
   const same=r.binding&&test===r.binding.test&&JSON.stringify(paths)===JSON.stringify([...r.binding.paths].sort())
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
 el.textContent=paused?'项目已暂停':signal?.prompt?'已收到 '+names[k]+' 的新指令 · '+stamp(signal.prompt):signal?.event?'已收到状态，仍在等候新指令':'等待首条指令'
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


function usage(){modal('选择你的接入方式',`<h3>用自己的工具继续开发</h3><p class="hint">任何客户端都可以粘贴要求、打开报告。当前应用不会读取聊天历史或自动执行项目命令。</p>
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
function openProject(openConnections=false){
 if(!host)return toast('项目跟踪需要桌面应用。')
 const f=async()=>{
  let success=false
  await run(async()=>{const r=await host.chooseProject();success=r?.ok;return r},openConnections?'':'已打开所选项目')
  if(success&&openConnections&&project)await connectors()
 }
 if(project)return ask('切换项目','切换后会停止当前跟踪并清空本轮要求与证据。','选择新项目',f)
 modal('只读打开项目',`<p>仅在你选择的项目内读取常用源码、配置与测试文件，计算本机内容快照。已知的凭据、链接和生成目录会排除。不要选择含机密的总目录。</p>
 <div class="inset">不会改代码或执行测试。同一目录中已确认且未变的接入会恢复接收。关闭项目即停止，想永久停用请在接入工具中操作。</div>${dialogActions('选择文件夹','continue')}`)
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
 case 'privacy':modal('本机处理范围','<p>要求与测试结果只在这次会话中保存。一键接入时，会保存本项目的通知配置和本机接入记录，可在接入工具中停用或移除。未授权时不读取项目，不监听剪贴板，不执行导入记录中的命令。完全退出后清空。</p><div class="inset">桌面设置可自愿开启全局选区快捷键、托盘和本机模型。启用模型只会在点击模型拆分时发送这次提供的指令。</div><p>请勿粘贴凭据。报告只显示用例名称、分组、状态和简短原因，不显示完整日志。此工具不能替代实际业务验收。</p>');break
 case 'usage':usage();break
 case 'projectInfo':if(project)modal('当前读取范围',`<p class="pre">${safe(project.root)}</p><div class="inset"><h3>${Object.keys(project.files).length} 个文件 · 本轮变更 ${project.changes.length} 个</h3><small>最后检查 ${stamp(project.checkedAt)} · ${paused?'已暂停':'按内容快照核对'}</small><small>报告　${safe(project.watchReports.join('、')||'未选择')}</small><small>事件　${safe(project.sources.map(k=>names[k]).join('、')||'未接收')}</small></div>
 <div class="scrollList">${project.changes.map(c=>`<div class="reportline">${safe(c.path)}<small>${safe(c.status)}</small></div>`).join('')||'<p class="hint">尚无本轮变更</p>'}</div><p class="hint">只对纳入范围的文件计算快照，外部依赖和运行环境需另行核对。</p><div class="actions formActions">${btn('project','切换项目','folder-open','soft')}${btn('cancel','返回')}</div>`);break
 case 'project':openProject();break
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
 case 'watch':case 'unwatch':
  if(paused)return hint('请先恢复跟踪。')
  run(async()=>{
    const res=await host.chooseReport(a==='unwatch')
    if(res?.ok){for(const row of requirements)if(row.binding)row.binding.waiting=false;tab='reports'}
    return res
  },a==='watch'?'请回到清单关联用例。':'已停止跟踪这份报告。');break
 case 'clear':case 'disconnect':
  ask(project?'关闭项目并清空？':'清空本轮？','本轮要求、记录和证据将从内存清除，不影响源文件。','确认清空',async()=>{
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
 case 'copySummary':copy(['编程验收记录 · '+(project?tLabel(project.root):'本轮任务')+(paused?'（跟踪已暂停）':''),...annotated().map((r,i)=>`${i+1}. ${r.title}（${r.state}）\n${r.reason}${r.binding?'\n用例　'+r.binding.test:''}`),'只覆盖所列要求和已关联的测试，未自动执行或发布。'].join('\n\n'));break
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
host?.onUpdate(projectUpdate)
host?.onControl(s=>{
 if(s==='disconnected')reset()
 if(s==='paused'||s==='resumed'){arrivals.clear();close();paused=s==='paused';for(const r of requirements)if(r.binding)r.binding.waiting=false}
 if(s==='连接失败'){paused=!!project;toast('请重新选择项目。')}
 draw()
})
host?.onSelection(text=>{
 if(document.querySelector('dialog[open]'))return
 if(text?.trim()&&text.length<=4200)preview(text)
 else{editPrompt();hint(text?.length>4200?'选区过长，请分段提供。':'未取得选中文字，请手工粘贴。')}
})
draw()

