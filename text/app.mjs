import { review, restore, lengthOf, LIMIT, stateNames } from './engine.mjs'

const $ = id => document.getElementById(id)
const escape = value => String(value).replace(/[&<>"']/gu, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const glyphs = {
  mark:'M4 19V5h9M20 5v14h-9M8 13l3 3 6-8',
  shield:'M5 5q5-1 7-3 2 2 7 3v7q0 5-7 10-7-5-7-10z M9 12l2 2 4-5',
  close:'m6 6 12 12M18 6 6 18',plus:'M12 4v16M4 12h16',
  copy:'M8 8h12v13H8z M16 5V3H4v13h1',undo:'M3 9h11a6 6 0 0 1 0 12h-2M9 3l-6 6 6 6',
  right:'m9 5 7 7-7 7',down:'m5 9 7 7 7-7',edit:'m5 15 11-11a3 3 0 0 1 4 4L9 19l-6 2zM14 6l4 4',
  arrow:'M3 12h18m-6-6 6 6-6 6',flag:'M6 21V4Q10 1 14 4T21 4V14Q17 17 14 14T6 14',
  swap:'M3 7h18l-4-4M21 17H3l4 4',book:'M12 6v15Q7 17 2 19V4q5-2 10 2 5-4 10-2v15q-5-2-10 2'
}
const icon = name => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+glyphs[name]+'"/></svg>'
document.querySelectorAll('[data-icon]').forEach(el=>el.insertAdjacentHTML('afterbegin',icon(el.dataset.icon)))

const samples = [
  { original:'您好，感谢您的耐心等待。\n收到预付款后 5 个工作日内发货。运费由我方承担。发货后提供单号。\n如需更改收货地址，请提前联系我们。',
    draft:'您好，感谢您的耐心等待。\n3 天内到货。运费由我方承担。发货后提供单号。\n如需更改收货地址，请提前联系我们。',
    instruction:'只把发货期限从 5 改为 3，其他条件不变。' },
  { original:'甲方拟于2027年6月30日前向乙方交付20套教材。\n含税总价为2万元。\n运输费由乙方承担。',
    draft:'甲方承诺于2027年6月30日前向乙方交付25套教材。\n含税总价为2元。\n运输费由甲方承担。',
    instruction:'只把20套改为25套，其他内容不变。' },
  { original:'本周调拨共 7 台设备。甲组配 2 台，乙组配 5 台。',draft:'本周共调拨 7 台设备。甲组配 5 台，乙组配 2 台。',instruction:'精简表达，分配数量不变。' },
  { original:'技术支持预计周五响应。建议每月巡检，服务费不超过 300 元。',draft:'技术支持保证周五响应。必须每月巡检，服务费为 300 元。',instruction:'' }
]
let version=0, modelVersion=0, active=null, history=[], toastTimer, confirmation
const dialog=$('textDialog')
const inputs = ['original','draft','instruction']
const read = () => Object.fromEntries(inputs.map(key=>[key,$(key).value]))
const write = doc => inputs.forEach(key=>{ $(key).value=doc[key] || '' })
const status = message => { $('feedback').textContent=message }

function toast(t) {
  clearTimeout(toastTimer)
  $('toast').textContent=t
  toastTimer=setTimeout(()=>{ $('toast').textContent='' },3200)
}
function showModal(title,html) {
  $('dialogTitle').textContent=title
  $('dialogBody').innerHTML=html
  if (!dialog.open) dialog.showModal()
}
function confirmLoss(action) {
  if (!active && !Object.values(read()).some(Boolean)) return action()
  confirmation=action
  showModal('开始新一轮校对？','<p>继续将清除本轮文稿、修改要求和处理记录。请先复制需要保留的改稿。</p><div class="actions"><button id="cancel">取消</button><button class="pri" id="confirm">清除并继续</button></div>')
  $('cancel').onclick=()=>dialog.close()
  $('confirm').onclick=()=>{
    const next=confirmation
    dialog.close()
    next?.()
  }
}
$('closeDialog').onclick=()=>dialog.close()
dialog.onclose=()=>{ confirmation=undefined; $('dialogBody').replaceChildren() }
$('scope').onclick=$('privacy').onclick=()=>showModal('核对范围与隐私',
  '<h3>先看原句</h3><p>每份材料最多 '+LIMIT+' 字符。两稿按文字对齐，提示常见数字、金额、时间单位、起算条件和承诺变化。选择有色文字可查看位置，竖线表示缺少的片段。</p>'+
  '<h3>明确目标才判断</h3><p>支持“只把20套改为25套”等具体替换和部分段落限定。重复内容、复杂指令或跨段重排可能误判或漏检。结果不能证明事实准确或判断法律效力。恢复仅替换选中的片段，复制前请通读整句。</p>'+
  '<h3>内容由你控制</h3><p>页面不读取剪贴板历史，不持久保存文稿。只有主动选择本机语义复核时才提交给已配置的本机模型。主动点击复制才写入剪贴板。新建校对或退出应用会清空文稿与处理记录，最小化或隐藏窗口会保留本轮。</p>')

function clearNotes() {
  modelVersion++
  if ($('language').dataset.busy==='yes') {
    Promise.resolve(window.desktop?.cancelModel?.()).catch(()=>{})
    $('language').dataset.busy='no'
  }
  $('notes').replaceChildren()
  $('language').textContent='使用本机模型复核'
  $('language').insertAdjacentHTML('afterbegin',icon('book'))
}
function showEditor() {
  version++
  clearNotes()
  $('result').hidden=$('edit').hidden=true
  $('editor').hidden=$('swap').hidden=false
  $('cancelEdit').hidden=!active
  $('title').textContent=active?'编辑文稿':'核对两份文稿'
  $('check').disabled=false
  $('check').innerHTML=(active?'重新核对':'开始核对')+icon('arrow')
  updateCounts()
  status('')
}
function updateCounts() {
  for (const key of ['original','draft']) $(key+'Count').textContent=lengthOf($(key).value)+' / '+LIMIT+' 字符'
  const {original,draft}=read()
  $('summary').textContent=active?'再次核对后，将按当前文稿与要求重新计算，清空旧处理记录。':
    original.trim() && !draft.trim()?'已收到原稿，请继续送入改稿。':
    !original.trim() && draft.trim()?'已收到改稿，请继续送入原稿。':
    '依次粘贴原稿与改稿，有具体的修改要求也可以一并填写。'
  $('swap').disabled=!(original||draft)
}
function start(doc={}) {
  active=null
  history=[]
  write(doc)
  for (const id of ['request','originalView','draftView','warnings','issues','toast']) $(id).replaceChildren()
  showEditor()
  if (doc.original && doc.draft) check()
  else $(doc.original?'draft':'original').focus()
}
$('reset').onclick=()=>confirmLoss(()=>start())
$('sample').onchange=e=>{
  const selected=samples[e.target.value]
  e.target.value=''
  if (selected) confirmLoss(()=>start(selected))
}
$('edit').onclick=()=>{
  write(active.doc)
  showEditor()
  $('draft').focus()
}
$('cancelEdit').onclick=()=>{
  version++
  write(active.doc)
  render()
}
$('swap').onclick=()=>{
  const doc=read()
  write({...doc,original:doc.draft,draft:doc.original})
  showEditor()
}
for (const key of inputs) {
  $(key).oninput=()=>{
    version++
    updateCounts()
    $('check').disabled=false
    status(lengthOf($(key).value)>LIMIT?'超过 '+LIMIT+' 字符，请分段核对。':'')
  }
}
// 只在明确向空原稿粘贴整段时移动焦点，支持连续粘贴。
$('original').onpaste=()=>{
  if (!$('original').value && !$('draft').value) requestAnimationFrame(()=>{
    if (!$('editor').hidden && $('original').value && document.activeElement===$('original')) $('draft').focus()
  })
}
function selection(value) {
  if (dialog.open) return
  const received=typeof value==='string' ? value : ''
  if (!received.trim() || lengthOf(received)>LIMIT) {
    if ($('editor').hidden) $('edit').click()
    status(received.trim()?'选区超过 '+LIMIT+' 字符，请分段选取或手动粘贴。':'未取得选区，请手动粘贴。')
    $(!$('original').value?'original':'draft').focus()
    return
  }
  if ($('editor').hidden || $('original').value.trim() && $('draft').value.trim()) {
    return confirmLoss(()=>start({original:received}))
  }
  const key=$('original').value.trim()?'draft':'original'
  $(key).value=received
  showEditor()
  if ($('original').value.trim() && $('draft').value.trim()) check()
  else $('draft').focus()
}
$('check').onclick=check
async function check() {
  const doc=read()
  if (!doc.original.trim() || !doc.draft.trim()) return status('请同时提供原稿和改稿。')
  if (Object.values(doc).some(t=>lengthOf(t)>LIMIT)) return status('每份材料最多 '+LIMIT+' 字符，请分段核对。')
  const current=++version
  $('check').disabled=true
  status('正在核对两份文稿…')
  try {
    // 等待输入与绘制完成，检查过程中切换稿件时废弃旧结果。
    await new Promise(resolve=>requestAnimationFrame(resolve))
    if (version!==current) return
    const result=await review(doc)
    if (version!==current) return
    active={ doc, ...result, processed:false, selected:null }
    history=[]
    chooseNext()
    render()
  } catch {
    if (version!==current) return
    status('核对未完成，材料已保留，请重试。')
    $('check').textContent='重新核对'
  } finally {
    if (version===current) $('check').disabled=false
  }
}

const done = item => item.state==='allowed' || Boolean(item.decision)
const priority = item => {
  if (item.state==='missed') return 0
  if (['amount','number','time','party','condition','promise','action','direction','negative','limit','unit'].includes(item.kind)) return 1
  return 2
}
const visible = () => active.items.filter(item=>done(item)===active.processed).sort((a,b)=>priority(a)-priority(b))
function chooseNext() {
  active.selected=visible()[0]?.id ?? null
}
function manuscript(key) {
  const raw=key==='x'?active.doc.original:active.doc.draft
  let cursor=0, html=''
  for (const item of active.items) {
    const start=key==='x'?item.left:item.right
    const text=item[key]
    const cls=['frag',done(item)?'done':'',item.id===active.selected?'active':'',text?'':'gap'].join(' ')
    html+=escape(raw.slice(cursor,start))+'<button class="'+cls+'" data-frag="'+item.id+'" aria-label="'+
      escape(item.title+' '+(text||'缺口'))+'">'+escape(text)+'</button>'
    cursor=start+text.length
  }
  return html+escape(raw.slice(cursor))
}
function position(loc,text) {
  if (!text) return '第'+loc.paragraph+'段第'+loc.offset+'字前的缺口'
  return '第'+loc.paragraph+'段第'+loc.offset+(lengthOf(text)>1?'–'+(loc.offset+lengthOf(text)-1):'')+'字'
}
function detail(item,index) {
  const {id,decision,title,state,x,y,a,b,note,restorable}=item
  const open=id===active.selected
  const heading='<button class="heading" data-item="'+id+'" aria-expanded="'+open+'"><span class="n">'+String(index+1).padStart(2,'0')+
    '</span><span class="topic">'+title+'</span><span class="badge '+(done(item)?'done':'')+'">'+(decision||stateNames[state])+'</span>'+icon('right')+'</button>'
  let body=''
  if (open) {
    const pair='<div class="pair"><strong>'+escape(x||'原稿未写')+'</strong>'+icon('arrow')+'<strong>'+escape(y||'已删除')+'</strong></div>'
    const loc='<span class="position">原稿 '+position(a,x)+'<br>改稿 '+position(b,y)+'</span>'
    const restoreButton=restorable?'<button class="tiny pri" id="restore">'+icon('undo')+(x?'恢复此处':'移除新增')+'</button>':''
    const keep=decision?'<button class="tiny" id="reopen">重新处理</button>':state==='allowed'?'':(
      '<button class="tiny" id="keep">保留改法</button><button class="tiny" id="ignore">忽略本次</button>')
    const adjust=state==='missed'?'<button class="tiny soft" id="adjust">修改此处</button>':''
    body='<div class="detail">'+pair+'<p>'+escape(note)+'</p>'+loc+'<div class="actions">'+restoreButton+adjust+keep+'</div></div>'
  }
  return '<div class="issue '+(open?'open':'')+'">'+heading+body+'</div>'
}
function render() {
  $('result').hidden=$('edit').hidden=false
  $('editor').hidden=$('swap').hidden=true
  const {doc,items,warnings,processed}=active
  const pending=items.filter(i=>!done(i)).length
  const changed=items.filter(i=>i.changed).length
  const allowed=items.filter(i=>i.state==='allowed').length
  $('title').textContent=doc.instruction.trim()?'按要求核对':'两稿对比'
  $('summary').textContent=(changed?'发现 '+changed+' 处文本差异':'未发现文本差异')+'，'+pending+' 处待处理'+(allowed?'，'+allowed+' 处按要求修改':'')+'。'
  $('request').textContent=doc.instruction.trim() || '未提供要求，仅对照两稿变化。'
  $('warnings').innerHTML=warnings.map(s=>'<p>'+escape(s)+'</p>').join('')
  $('leftCount').textContent=lengthOf(doc.original)+' 字符'
  $('rightCount').textContent=lengthOf(doc.draft)+' 字符'
  $('originalView').innerHTML=manuscript('x')
  $('draftView').innerHTML=manuscript('y')
  $('undo').disabled=!history.length
  $('total').textContent='共 '+items.length+' 项'
  $('pending').textContent='待处理 '+pending
  $('processed').textContent='已处理 '+(items.length-pending)
  $('pending').setAttribute('aria-pressed',String(!processed))
  $('processed').setAttribute('aria-pressed',String(processed))
  const rows=visible()
  const empty=processed?'还没有已处理的项目。':pending===0 && !changed?'没有待处理的文字差异，请对照原稿确认。':'当前没有待处理项，请通读改稿。'
  $('issues').innerHTML=rows.length?rows.map(detail).join(''):'<p class="empty">'+empty+'</p>'
  $('languagePanel').hidden=!window.desktop?.language
}
function selectItem(id,fromText) {
  active.processed=done(active.items[id])
  active.selected=!fromText && active.selected===id?null:id
  render()
  if (active.selected===null) return
  for (const view of ['originalView','draftView']) {
    const mark=$(view).querySelector('.active')
    if (mark) $(view).scrollTop+=mark.getBoundingClientRect().top-$(view).getBoundingClientRect().top-48
  }
  const dest=fromText?$('issues').querySelector('.open'):$('draftView').querySelector('.active')
  if (dest && (fromText || innerWidth>900)) dest.scrollIntoView({block:'nearest'})
}
function tab(processed) {
  active.processed=processed
  chooseNext()
  render()
  $('issues').scrollTop=0
}
$('pending').onclick=()=>tab(false)
$('processed').onclick=()=>tab(true)
function snapshot() {
  history.push(structuredClone(active))
  if (history.length>24) history.shift()
}
function mutate(action) {
  const item=active.items[active.selected]
  if (!item) return
  if (action==='adjust') {
    $('edit').click()
    $('draft').setSelectionRange(item.right,item.right+item.y.length)
    return
  }
  if (action==='restore') {
    try {
      const draft=restore(active.doc.draft,item)
      const doc={...active.doc,draft}
      const next=review(doc)
      // 根据原稿坐标与本次替换造成的位移检查决定是否还对应同一处。
      for (const old of active.items.filter(i=>i.decision && i.id!==item.id)) {
        const right=old.right+(old.id>item.id?item.x.length-item.y.length:0)
        const match=next.items.find(i=>i.left===old.left && i.right===right && i.x===old.x && i.y===old.y && i.state===old.state)
        if (match) match.decision=old.decision
      }
      snapshot()
      active={doc,...next,processed:false,selected:null}
      write(doc)
      clearNotes()
      toast('已恢复这一处，其他文字保持不变。')
    } catch (error) {
      toast(error.message || '无法恢复，请手动编辑。')
      return
    }
  } else {
    snapshot()
    item.decision=({keep:'已保留',ignore:'已忽略',reopen:null})[action]
    if (action==='reopen') active.processed=false
    toast(item.decision==='已忽略'?'仅忽略本次提醒，文字未改动。':item.decision || '已移回待处理。')
  }
  chooseNext()
  render()
}
$('result').addEventListener('click',event=>{
  const button=event.target.closest('button')
  if (!button) return
  if (button.hasAttribute('data-frag')) selectItem(Number(button.dataset.frag),true)
  else if (button.hasAttribute('data-item')) selectItem(Number(button.dataset.item),false)
  else if (['restore','adjust','keep','ignore','reopen'].includes(button.id)) mutate(button.id)
})
$('undo').onclick=()=>{
  if (!history.length) return
  const prev=history.pop()
  if (prev.doc.draft!==active.doc.draft) clearNotes()
  active=prev
  write(active.doc)
  render()
  toast('已撤销上一步。')
}
$('copy').onclick=async()=>{
  const draft=active.doc.draft
  const current=version
  let ok=false
  try {
    if (window.desktop?.copy) ok=await window.desktop.copy(draft)
    else { await navigator.clipboard.writeText(draft); ok=true }
  } catch { /* 没有写入权限时允许手动复制。 */ }
  if (current!==version || active?.doc.draft!==draft) return
  if (ok) return toast('已复制当前改稿。')
  showModal('手动复制','<p>无法直接写入剪贴板，请手动复制下方文字。</p><textarea readonly rows="6" id="copyArea" aria-label="复制内容"></textarea>')
  $('copyArea').value=draft
  $('copyArea').select()
}

$('language').onclick=async()=>{
  if ($('language').dataset.busy==='yes') {
    clearNotes()
    $('language').dataset.busy='no'
    return
  }
  if ($('notes').hasChildNodes()) {
    clearNotes()
    return
  }
  const current=++modelVersion
  const {original,draft,instruction}=active.doc
  $('language').dataset.busy='yes'
  $('language').textContent='取消复核'
  $('notes').textContent='正在等待本机模型，可随时取消。'
  let response
  try { response=await window.desktop.language({original,revision:draft,instruction}) }
  catch { response={ok:false} }
  if (current!==modelVersion) return
  $('language').dataset.busy='no'
  $('language').textContent='收起建议'
  $('notes').replaceChildren()
  const add=t=>{
    const p=document.createElement('p')
    p.textContent=t
    $('notes').appendChild(p)
  }
  if (!response?.ok || !Array.isArray(response.notes)) {
    add(typeof response?.error==='string' && response.error ? response.error.slice(0,200) : '本机模型不可用，请在设置中启用并选择模型。')
    return
  }
  const notes=response.notes.filter(n=>typeof n?.reason==='string' && n.reason.trim() && typeof n.before==='string' && typeof n.after==='string' && (n.before || n.after) && original.includes(n.before) && draft.includes(n.after))
  if (!notes.length) return add(response.notes.length?'建议格式无法识别，请重新复核。':'本机模型没有提供附加建议，仍请人工确认。')
  for (const n of notes.slice(0,8)) add('原稿　'+(n.before.slice(0,180)||'未提及')+'\n改稿　'+(n.after.slice(0,180)||'未提及')+'\n'+n.reason.slice(0,260))
  if (notes.length>8) add('仅显示前 8 条建议。')
}
start()
window.desktop?.onSelection?.(selection)
