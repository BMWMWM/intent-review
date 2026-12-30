// Only explicit associations and versioned receipts can verify a requirement.
export function sanitize(v, limit=300) {
  return String(v??'').replace(/(口令|密码|密钥|secret|token|password|api[-_]?key|authorization)\s*[=:：]\s*(?:Bearer\s+)?[^\s,，;；]+/gi,'$1 已隐藏')
    .replace(/(?:sk-[a-zA-Z0-9_-]{12,}|gh[pousr]_[a-zA-Z0-9_]{10,}|Bearer\s+\S+)/gi,'已隐藏').replace(/\p{Cc}/gu,' ').trim().slice(0,limit)
}
export function segments(raw){return raw.split(/[\n。；;]+|[，,](?=同时|还要|新增|另外|再加|请|取消|撤回|保留|不要|导出|搜索|支持|打印|并且|空列表|禁止|空结果|列表|另加|还需|无数据|增加|如果)/u).filter(t=>t.trim())}
export function splitPrompt(raw){
  if(!raw?.trim())return []
  return [...new Set(segments(raw)
    .map(line=>sanitize(line.replace(/^\s*(?:[-*•]|\d+[.、])\s*/u,''),420)).filter(Boolean))].slice(0,40)
}
export function interpret(raw,requirements,custom){
 return (custom??splitPrompt(raw)).map(title=>{
   const withdrawal=/(?:先)?(?:撤回|取消|去掉|暂缓|这次不做|先不做|不要做)/.test(title)
   const edit=/改成|改为|调整为|换成/.test(title)
   let previous=''
   if(edit||withdrawal){
     const keywords=title.replace(/撤回|取消|去掉|暂缓|先不做|这次不做|暂时|不要做|功能|先|请|入口|改为.*|改成.*|调整为.*|换成.*/g,'')
     const chosen=requirements.filter(r=>!r.retired&&keywords.length>=2&&r.title.includes(keywords))
     if(chosen.length===1)previous=chosen[0].id
   }
   return {title,previous,action:withdrawal?'撤回':edit?'替换':'新增'}
 })
}
export function parseJUnit(xml,Parser=globalThis.DOMParser) {
 if(!xml||xml.length>2097152||/<!DOCTYPE|<!ENTITY/i.test(xml))throw Error('只支持不含实体声明的普通 XML 报告，最大 2 MB。')
 const doc=new Parser().parseFromString(xml,'application/xml')
 const root=doc.documentElement
 if(!['testsuite','testsuites'].includes(root.localName)||doc.getElementsByTagNameNS('*','parsererror').length)
   throw Error('无法识别这份 JUnit XML，请检查内容是否完整。')
 const all=Array.from(doc.getElementsByTagNameNS('*','testcase'))
 if(!all.length||all.length>12000)throw Error('需要 1 至 12000 个用例明细，不能只导入汇总。')
 if(all.some(c=>c.parentElement?.localName!=='testsuite'))throw Error('用例未包含在测试套件中。')
 const cases=all.map((el,i)=>{
  const children=Array.from(el.children,c=>c.localName)
  const attr=(el.getAttribute('status')||'').toLowerCase(),result=(el.getAttribute('result')||'').toLowerCase()
  const bad=children.includes('failure')||/fail/.test(attr+result),error=children.includes('error')||/error/.test(attr+result)
  const skip=children.includes('skipped')||/skip|ignore|disabled|notrun|pending|notexecute/.test(attr+result)
  const unknown=children.some(t=>!['failure','error','skipped','system-out','system-err','properties'].includes(t))||
    !['','pass','passed','success','run','completed','done'].includes(attr)||!['','passed','completed','success','pass'].includes(result)
  const state=error?'执行错误':bad?'未通过':skip?'已跳过':unknown?'待确认':'无失败标记'
  const raw=el.getAttribute('name')||'',name=sanitize(raw,512)||'未命名用例 '+(i+1)
  const detail=Array.from(el.children).find(c=>['failure','error','skipped'].includes(c.localName))
  const summary=sanitize(detail?.getAttribute?.('message')||'',180)
  return {name,summary,group:sanitize(el.getAttribute('classname')||el.parentElement.getAttribute('name')||'',180),state,eligible:!!raw&&raw===name}
 })
 const counts=new Map()
 cases.forEach(c=>counts.set(c.name,(counts.get(c.name)||0)+1))
 cases.forEach(c=>{c.eligible=c.eligible&&counts.get(c.name)===1})
 const suites=Array.from(doc.getElementsByTagNameNS('*','testsuite'))
 if(suites.length>2000)throw Error('测试分组过多，请按模块导入。')
 const totals=(node,items)=>[['tests',items.length],['failures',items.filter(c=>c.state==='未通过').length],
  ['errors',items.filter(c=>c.state==='执行错误').length],['skipped',items.filter(c=>c.state==='已跳过').length]]
  .some(([key,num])=>node.hasAttribute(key)&&Number(node.getAttribute(key))!==num)
 let conflict=totals(root,cases)
 const partitions=new Map()
 all.forEach((el,i)=>{if(!partitions.has(el.parentElement))partitions.set(el.parentElement,[]);partitions.get(el.parentElement).push(cases[i])})
 for(const [suite,items] of partitions)if(totals(suite,items))conflict=true
 return {cases,conflict}
}
export function fresh(ref,now,paths=[]){
 if(!ref?.complete||!now?.complete||!ref.snapshot||!now.snapshot||!now.worktree||now.worktree!==ref.worktree)return false
 if(paths.length)return paths.every(p=>Object.hasOwn(now.files,p)&&Object.hasOwn(ref.files,p)&&now.files[p]===ref.files[p])
 return now.snapshot===ref.snapshot
}
export function snap(s,paths=[]){
 return {worktree:s.worktree,snapshot:s.snapshot,complete:s.complete,files:Object.fromEntries(paths.map(p=>[p,s.files[p]]))}
}
export function linkResult(req,report,ref,runId,at){
 if(!req.binding||req.retired||req.history.some(item=>item.runId===runId))return false
 const hits=report.cases.filter(t=>t.name===req.binding.test)
 if(!hits.length)return false
 let state='待补证',reason='未找到绑定用例。'
 if(!ref.complete){reason='报告只能证明过去的执行情况，受测版本未确认。'}
 else if(hits.length>1||hits.some(x=>!x.eligible)){state='待确认';reason='用例重名或名称不完整，无法唯一核对。'}
 else if(hits.length){
  const one=hits[0]
  if(['未通过','执行错误'].includes(one.state)){state='未通过';reason=one.state==='执行错误'?'执行出错，请先核对环境和测试日志。':'绑定用例失败，需排查预期和实际结果。'}
  else if(one.state==='已跳过'){reason='该用例已跳过，没有执行结果。'}
  else if(report.conflict||one.state==='待确认'){state='待确认';reason='汇总与明细不符或结果格式不明确。'}
  else{state='已验证';reason='受测范围一致，所绑定的用例无失败或跳过标记。'}
 }
 req.history.push({runId,at,ref,state,reason,test:req.binding.test,paths:[...req.binding.paths],generation:req.binding.id})
 return true
}
export function statusOf(req,now,paused=false){
 if(req.retired)return {state:'已撤回',reason:req.retired}
 const notes=req.history.filter(h=>h.note)
 if(!req.binding)return notes.length?{state:'待确认',reason:'已补充手工记录，仍需独立核实。'}:{state:'待补证',reason:'尚未关联能证明这条要求的测试。'}
 const matching=req.history.filter(h=>h.generation===req.binding.id&&!h.note)
 const last=matching.filter(h=>h.ref.complete).at(-1)??matching.at(-1)
 if(!last)return {state:'待补证',reason:req.binding.waiting?'等待绑定报告更新，请在原工具中执行测试。':'等待新的运行记录。'}
 if(paused)return {state:'待确认',reason:'已暂停跟踪，仅展示此前的运行结果。'}
 if(!now||now.worktree!==last.ref.worktree)return {state:'待补证',reason:'受测工作目录与当前项目不同。'}
 if(last.ref.complete&&!fresh(last.ref,now,last.paths)){
  let paths=last.paths.filter(p=>last.ref.files[p]!==now.files[p])
  return {state:'需复验',reason:paths.length?'关联文件有变化，需重测。变动文件 '+paths.slice(0,2).join('、'):'现有结果对应旧版本或当前快照不完整。'}
 }
 if(last.state==='待补证'){
  const fail=matching.filter(h=>h.ref.complete&&['未通过','已验证'].includes(h.state)&&fresh(h.ref,now,h.paths)).at(-1)
  if(fail?.state==='未通过')return {state:'未通过',reason:'原失败还没有成功的同项复验记录。'}
 }
 return {state:last.state,reason:last.reason}
}
export function suggested(r){
 const t=r.title
 if(/空|零条|无数据/.test(t))return '在无匹配记录时检查按钮、请求及实际结果。'
 if(/导出|下载/.test(t))return '用含非目标数据的样本实际生成文件，核对范围、条数和字段。'
 if(/权限|角色|登录/.test(t))return '用允许与不允许的两种身份核对实际行为。'
 return '核对实际运行的用例和可观察结果，并提供当前版本的依据。'
}
export function requestText(rows){
 return ['请按当前版本复核以下要求，说明执行条件、预期和实际结果。没有证据的明确列出，不要自动修改或发布。',...rows.map((r,i)=>`${i+1}. ${r.title}（${r.state}）\n${r.reason}\n${r.binding?'复验已关联的用例“'+r.binding.test+'”。':''}${suggested(r)}`)].join('\n\n')
}

