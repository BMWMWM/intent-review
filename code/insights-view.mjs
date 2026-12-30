// All source-derived text is rendered as data, including method names and examples.
export const frameworks={pytest:'pytest',maven:'Maven',gradle:'Gradle'}
export function detectFrameworks(files={}){
 const names=Object.keys(files)
 return [
  ...names.some(n=>/^(?:pytest\.ini|pytest\.toml|pyproject\.toml|tox\.ini|setup\.cfg|conftest\.py)$|(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$/.test(n))?['pytest']:[],
  ...names.includes('pom.xml')?['maven']:[],
  ...names.some(n=>/^(?:settings|build)\.gradle(?:\.kts)?$/.test(n))?['gradle']:[]
 ]
}

export function reviewSource(view,ui){
 const {safe,modal,btn,pick,submit,hint,copy,panel}=ui
 const $=q=>panel.querySelector(q)
 const open=view.examples.filter(t=>!t.evidence)
 const files=[...new Set([...open,...view.examples,...view.rules].map(r=>r.file))]
 const missing=view.rules.flatMap(r=>r.scenarios.filter(s=>!s.covered))
 let mode=open.length?'cases':'review',file=files[0]||''
 const selected=new Set()
 const initial=()=>{
  selected.clear()
  const rows=open.filter(t=>t.file===file)
  const inferred=rows.filter(t=>t.relation)
  for(const row of (inferred.length?inferred:rows).slice(0,30))selected.add(row.id)
 }
 initial()
 modal('源码分析',`<div id="insight">
 <div class="inset insightSummary"><div><strong>${view.scanned}</strong><small>已分析文件</small></div><div><strong>${open.length}</strong><small>可补充断言</small></div><div><strong>${missing.length}</strong><small>待核对场景</small></div></div>
 <p class="hint">对照函数分支、文档约定和已有测试。静态检查可能漏掉间接调用，实际覆盖情况以运行结果为准。</p>
 ${view.truncated||view.skipped?`<p class="hint">扫描有范围限制，部分内容未纳入。跳过 ${view.skipped} 个文件。</p>`:''}
 ${view.warning?`<p class="hint">${safe(view.warning)}</p>`:''}
 ${files.length?`<label class="field" for="sourceFile">来源文件</label>${pick('sourceFile',files.map(n=>[n,n]),file,'来源文件')}
 <div class="insightModes tabs"><button type="button" id="showCases">可生成测试</button><button type="button" id="showRules">待核对场景</button></div>
 <input type="search" id="ruleFilter" aria-label="搜索方法或场景" placeholder="搜索方法、参数或场景">
 <div id="sourceList"></div>
 <div class="row sourceFoot" id="sourceFoot"></div>`:'<p>本次未找到可识别的业务分支或有明确预期的文档示例。可先在清单中添加要求。</p>'+btn('cancel','返回清单','','soft')}
 </div>`)
 if(!files.length)return
 const chosen=()=>open.filter(t=>t.file===file&&selected.has(t.id))
 const label=t=>t.relation?'参数组合':t.kind==='pytest'?'文档示例':'方法示例'
 let current=[]
 function footer(){
  const footer=$('#sourceFoot')
  const hiddenCount=selected.size-panel.querySelectorAll('.sourceToggle:checked').length
  footer.innerHTML=mode==='cases'?
   `<div class="fill"><b>已选 ${selected.size} 条</b><small>${hiddenCount?hiddenCount+' 条已选项未显示，请清除搜索后核对':'每次限同一文件，最多 30 条'}</small></div>${btn('cancel','返回','','soft')}${btn('writePlans','生成并测试','flask-conical','primary')}`:
   `<small class="fill">先确认预期，再加入验收。</small>${btn('cancel','返回','','soft')}${btn('copyGaps','复制核对清单','copy','primary')}`
  if(mode==='cases'){
   const b=$('[data-act=writePlans]')
   b.disabled=!selected.size||hiddenCount>0
   b.onclick=()=>submit(chosen().map(t=>t.id))
  }else{
   const b=$('[data-act=copyGaps]')
   b.disabled=!current.length
   b.onclick=()=>copy(['请核对以下场景的业务预期和已有断言，未找到明确依据时先列为待确认。',...current.map(r=>r.file+' 第 '+r.line+' 行 · '+r.symbol+'\n'+r.summary+'\n'+r.scenarios.filter(s=>!s.covered).map(s=>s.name+' '+(s.example||'')).join('\n'))].join('\n\n'))
  }
 }
 function render(){
  const keyword=$('#ruleFilter').value.trim().toLowerCase()
  const match=r=>file===r.file&&(!keyword||JSON.stringify(r).toLowerCase().includes(keyword))
  const buckets=view.examples.filter(t=>t.file===file)
  const rules=view.rules.filter(r=>r.file===file&&r.scenarios.some(s=>!s.covered))
  const count=buckets.filter(t=>!t.evidence).length
  $('#showCases').textContent='可生成测试 '+count
  $('#showRules').textContent='待核对场景 '+rules.reduce((sum,r)=>sum+r.scenarios.filter(s=>!s.covered).length,0)
  $('#showCases').classList.toggle('active',mode==='cases')
  $('#showRules').classList.toggle('active',mode==='review')
  const list=$('#sourceList')
  if(mode==='cases'){
   const items=buckets.filter(match),rows=items.filter(t=>!t.evidence)
   const covered=items.filter(t=>t.evidence)
   list.innerHTML=`<p class="hint">${buckets.some(t=>t.relation)?'优先勾选从明确参数约定推导的新组合。':'根据明确的输入和预期生成独立断言。'}运行前请核对预期值。</p>
   ${rows.length?rows.map(t=>`<label class="sourceCase">
    <input class="sourceToggle" type="checkbox" data-id="${safe(t.id)}" ${selected.has(t.id)?'checked':''}>
    <span><small>${label(t)} · 第 ${t.line} 行${t.relation?' · 参考第 '+t.exampleLine+' 行':''}</small><b>${safe(t.title)}</b>
    ${t.relation?' <span>'+safe(t.reason)+'</span>':''}</span></label>`).join(''):'<p class="paneTip">没有可自动补充的断言。可切换到待核对场景。</p>'}
    ${covered.length?`<details class="casePlan"><summary>已找到相同输入 · ${covered.length} 条</summary>${covered.map(t=>`<p>${safe(t.title)}</p><small>${safe(t.evidence)}</small>`).join('')}</details>`:''}`
   list.onchange=event=>{
    const c=event.target
    if(!c.matches('.sourceToggle'))return
    if(c.checked&&selected.size>=30){c.checked=false;return hint('一次最多选择 30 条。')}
    if(c.checked)selected.add(c.dataset.id)
    else selected.delete(c.dataset.id)
    footer()
   }
  }else{
   current=rules.filter(match)
   list.innerHTML=current.length?current.map(r=>`<section class="caseSteps">
    <small>第 ${r.line} 行 · ${safe(r.symbol)}</small><b>${safe(r.summary)}</b>
    ${r.scenarios.filter(s=>!s.covered).map(s=>`<p>${safe(s.name)} ${safe(s.example||'')}</p><small>${safe(s.reason)}</small>`).join('')}</section>`).join(''):'<p class="paneTip">该范围内未发现其他待核对的分支。这不代表所有场景都已覆盖。</p>'
  }
  list.scrollTop=0
  footer()
 }
 $('#ruleFilter').oninput=render
 $('#sourceFile').onchange=()=>{
  file=$('#sourceFile').value;$('#ruleFilter').value='';initial()
  mode=selected.size?'cases':'review';render()
 }
 $('#showRules').onclick=()=>{mode='review';render()}
 $('#showCases').onclick=()=>{mode='cases';render()}
 render()
}
