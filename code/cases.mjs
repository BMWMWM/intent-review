import {sanitize} from './engine.mjs'
import {analyzePrompt,suggestBindings} from './requirements.mjs'
import {contract} from './contracts.mjs'

const uncertain=/[?？]|(?:吗|嘛|呢|吧)$|能否|可否|是否|怎么|怎样|如何|什么|为何|何时|哪个|多少|要不要|可不可以|能不能|或者|也许|可能|考虑|建议|最好|暂定|暂时|不确定|待确认|待定|待讨论|看情况|似乎|例如|比如|假设|据说|听说/
const hidden=/已隐藏|已遮盖|未命名用例/
const empty=/空结果|(?:没有|无)(?:匹配的?)?(?:记录|结果|数据|订单)|无匹配项|空列表|(?:结果|列表|查询)为空|零条|(?:^|[^\d.])0\s*条(?:时|记录时)/
const permission=/权限|角色|管理员|访客|未登录|未授权|有权|无权|仅限.+(?:操作|使用)|只有.+(?:才|可)/
const filter=/筛选|过滤|所选|选中|查询条件|其他部门|当前部门/
const input=/必填|为空|空值|空白|不能为空|格式|校验|非法|有效|输入|手机号|邮箱|身份证|密码/
const outcome=/显示|可见|隐藏|启用|禁用|禁止|允许|支持|保留|继承|沿用|仅限|不应|不能|不可|不得|自动|默认|包含|必填|提示|返回|校验|跳转|排序|清空|重置|保存为|变为|变成|切换到|更新为|进入|拒绝|限制|一致|生效/
const measurement=/(?:[<>≤≥]=?|至少|至多|最[少多低高短长]|大于(?:等于)?|小于(?:等于)?|超过|少于|多于|低于|高于|上限|下限|范围)\s*(?:导出|查询|输入|上传|返回|选择|保存|显示|为|是)?\s*-?\d/
const interval=/(?<![\d.-])(-?\d+(?:\.\d+)?)\s*(?:[-~～—–]|至|到)\s*(-?\d+(?:\.\d+)?)(?![\d.-])/
const clause=(name,setup,action,expected)=>({name,setup,action,expected})

// Acceptance steps describe observations. They never authorize execution or
// count as a receipt. Do not infer a converse from a one-sided condition.
function boundary(title,range,count){
  if(range){
    if(/不含(?:两端|端点|边界|首尾)/.test(title))return '两个端点都不在要求的范围内。'
    if(/含(?:两端|端点|边界|首尾)/.test(title))return '两个端点都在要求的范围内。'
  }else{
    const inclusive=title.match(/不(?:得|能|应|可)?(?:超过|低于|高于|少于|多于|大于|小于)|至少|至多|最[少多低高短长]|大于等于|小于等于|[≤≥]|[<>]=/g)
    if(inclusive?.length===count)return '等于边界值符合这一数值限制。'
    if(count===1&&/小于|大于|少于|多于|低于|高于|超过|[<>]/.test(title))return '等于边界值不满足该严格比较条件。'
  }
  return '逐个核对边界。原要求未说明是否包含端点时，判定待确认。'
}

function numericCases(title) {
  const range=title.match(interval)
  const values=range?range.slice(1):title.match(/-?\d+(?:\.\d+)?/g)
  const ends=values.join('、')
  return [
    clause('范围内取值','按原要求确定计量单位和适用条件。','选择范围内的数值，记录实际结果。',title),
    clause('恰好到达边界','保持其余条件不变。','按原单位核对边界值 '+ends+'。',boundary(title,range,values.length)),
    clause('越过边界','准备刚好越过规定界限的样本。','按相同方式操作，记录实际数值和处理结果。','按原限制判断。超出范围后的处理方式未写明时待确认。')
  ]
}

function exportCases(title) {
  const field=title.match(/部门|日期|时间|状态|地区|分类|组织|门店/)?.[0]??''
  const criteria=field+'筛选条件'
  const retains=/(?:保留|继承|沿用).{0,8}筛选/.test(title)&&!/(?:不|禁|忽略|无需|取消)/.test(title)
  return [
    clause('筛选后导出','准备能区分命中与未命中的记录。','设置'+criteria+'，导出并逐条对照。',title),
    clause('切换筛选后再导出','准备命中记录不同的两组条件。','先后使用不同的'+criteria+'导出，核对两次结果。',
      retains?'本次导出只包含符合新'+criteria+'的记录。':title)
  ]
}

function accessCases(title) {
  const verb=title.match(/导出|下载|查看|编辑|修改|删除|审批|提交|访问/)?.[0]
  const action=verb?'尝试'+verb+'，核对实际结果。':'按要求操作，核对实际可见内容与操作结果。'
  const only=!/不|禁止|拒绝/.test(title)&&title.match(/^(?:仅允许|仅限|仅|只有)(.{1,16}?)(?:才)?(?:可(?:以)?|能)(.+)$/)
  return [
    clause('指定身份操作',only?'准备符合“'+only[1]+'”条件的身份。':'准备符合要求中身份或权限条件的会话。',action,title),
    clause('其他身份对照','保持业务数据一致，换用不符合上述身份条件的会话。',action,
      only?'该身份不能'+only[2]+'。':'另一种身份的处理结果待确认。')
  ]
}

function validationCases(title) {
  const blank=/必填|为空|空值|留空/.test(title)
  const invalid=/格式(?:有误|错误|不对|不正确)|不合法|不符合|非法|无效/.test(title)
  const action=blank?'将目标字段留空':invalid?'输入不符合要求的内容':'输入原要求涉及的内容'
  const check=/保存/.test(title)?'尝试保存。':/提交/.test(title)?'尝试提交。':'触发校验并核对结果。'
  return [
    clause(blank?'空值检查':'输入校验','使用目标输入项，保持其他条件有效。',action+'，'+check,title),
    clause(blank?'纯空格输入':'更换输入内容','使用相同表单，保持其他条件不变。',
      blank?'仅输入空格，再次触发校验。':'更换为对照值，重新触发校验。',blank?'是否将纯空格视为空值待确认。':'其他输入的判定及提示方式待确认。')
  ]
}

export function generateCases(raw) {
  const title=sanitize(raw,Infinity).replace(/。$/,'')
  if(!title)return []
  const spec=contract(title)
  if(spec){
    const args=spec.args.map(v=>JSON.stringify(v)).join(', ')
    const value=typeof spec.expected==='boolean'?(spec.expected?'布尔值真':'布尔值假'):JSON.stringify(spec.expected)
    const call=spec.fn+'('+args+')'
    return [clause('指定输入与返回值','使用项目中的 '+spec.file+'。',call.length<=96?'调用 '+call+'。':'按原参数顺序调用 '+spec.fn+'。',
      value.length<=96?'返回 '+value+'。':'返回与要求中给定的完整文本一致的字符串。')]
  }
  if(title.length>100||uncertain.test(title)||hidden.test(title)){
    return [clause('确认验收口径','保留原要求及适用条件。','逐项确认操作和可观察的结果。','具体通过标准待确认。')]
  }
  if(permission.test(title))return accessCases(title)
  if(/非空(?:结果|列表)|(?:结果|列表)不为空/.test(title)){
    return [
      clause('有匹配记录','准备符合查询条件的记录。','执行查询，核对有结果时的操作状态。',title),
      clause('无结果对照','准备没有匹配记录的条件。','重新查询，核对操作状态。','无结果时的处理方式待确认。')
    ]
  }
  if(empty.test(title)){
    const check=/导出/.test(title)?'检查导出操作及其可用状态。':'核对当前页面或返回内容。'
    return [
      clause('无匹配记录','准备没有匹配记录的查询条件。','执行查询，'+check,title),
      clause('从有结果切换为空','先查询到匹配记录。','改用无匹配记录的条件，等待完成后'+check,title)
    ]
  }
  if(measurement.test(title)||interval.test(title))return numericCases(title)
  if(/导出|下载/.test(title)&&filter.test(title))return exportCases(title)
  const list=title.match(/(?:列表|查询结果)(?:只|仅)(?:显示|包含|展示)(.+)$/)
  if(list){
    return [
      clause('混合记录筛选','准备符合和不符合“'+list[1]+'”条件的记录。','打开列表，逐项核对可见记录。',title),
      clause('仅有不匹配记录','准备均不符合该条件的记录。','按相同条件查看列表。','列表不展示不匹配的记录。空白提示待确认。')
    ]
  }
  const states=title.match(/(?:状态)?(?:从|由)(.{1,30}?)(?:变为|变成|转为|转到|切换到|更新为|进入|→)(.+)$/)
  if(states&&!/不|禁止|拒绝|无法|不得/.test(title)){
    return [
      clause('状态转换','准备处于“'+states[1]+'”的记录。','按业务流程触发转换，核对同一条记录。','状态变为“'+states[2]+'”。'),
      clause('其他起始状态','选择另一种已有状态的记录。','核对是否允许相同的转换。','其他起始状态的转换规则待确认。')
    ]
  }
  const transition=title.match(/^(.+?)(?:之后|以后|后|时(?!间))[，,]?\s*(.+)$/)
  if(transition&&/状态|变为|变成|进入|切换为|更新为|转为|转到|跳转|成功|失败|完成|通过|驳回/.test(title)){
    return [
      clause('满足触发条件','准备可观察初始状态的记录。','触发“'+transition[1]+'”，核对同一条记录。',transition[2]),
      clause('未触发时对照','准备相同初始状态的另一条记录。','不触发上述条件，观察状态。','未满足条件时的状态规则待确认。')
    ]
  }
  if(input.test(title))return validationCases(title)
  const operation=title.match(/打印|导出|下载|上传|保存|编辑|查看|提交|登录|搜索|查询|刷新|重置|排序|分享|复制/)?.[0]
  if(!operation&&!outcome.test(title))return [clause('明确预期','核对“'+title+'”的使用场景。','确认可执行的操作和可观察的结果。','通过标准待确认。')]
  return [
    clause('正常操作','准备符合要求所述条件的样本。',operation?'执行'+operation+'操作，核对实际结果。':'进入对应功能，按原要求操作并核对结果。',title),
    clause('更换样本复核','准备另一个满足相同条件的样本。','只更换样本，重复相同操作。',title)
  ]
}

// A name is not evidence of a pass. Keep a real assertion failure eligible
// for association, so that a failing requirement remains visible.
export function matchCases(rows=[],cases=[]) {
  const current=rows.filter(r=>r&&!r.retired&&typeof r.title==='string')
  const tests=cases.filter(c=>c&&typeof c.name==='string')
  const byName=new Map(tests.map(c=>[c.name,c]))
  const ids=new Set(),duplicates=new Set()
  for(const {id} of current){
    if(ids.has(id))duplicates.add(id)
    ids.add(id)
  }
  const pairs=[],ambiguous=conflicting(current)
  for(const {id,level,test} of suggestBindings(current,tests)){
    if(level!=='exact'||id==null||id===''||duplicates.has(id))continue
    if(ambiguous.has(test))continue
    if(hidden.test(test)||(!contract(test)&&uncertain.test(test))||test!==sanitize(test,420))continue
    const {state}=byName.get(test)
    if(state!==undefined&&!['无失败标记','未通过'].includes(state))continue
    pairs.push([id,test])
  }
  return pairs
}

const task=/^(?:请|帮我|麻烦|现在|然后|先|再|只|仅|继续|直接|暂时|不用|不必|不要|别|用一句话)*(?:读一下|只读检查|看一下|看看|检查一下|帮我看看|分析一下|跑一下|运行|执行|重跑|复验|提交代码|构建|部署|发版|发布|推送|写个测试|改这|改那|回复|回答|告诉我|解释一下|总结一下|确认一下|给我看看)/
const doubtful=/^(?:请)?(?:修复|修正|调整|改进|修改|优化|取消|撤回|撤销|暂缓|更正|去掉|删除需求|检查|验证|测试|分析|排查|帮我|麻烦|你|我们|我觉得|先|不要改|别改)|(?:改为|换成|替换|改成|暂不|先不|上面|刚才|之前的|原来的|不做|保持原样|有问题|不对|出错了|再看看|优化一下|实现一下|不符合要求|一下$|之类的?$)/

function concrete(title) {
  if(title.length<4||title.length>100||hidden.test(title)||uncertain.test(title)||doubtful.test(title))return false
  if(/[\x60{}]|(?:^|\s)(?:npm|node|git|python3?|curl|bash)\s|\.(?:[cm]?[jt]sx?|py|java|xml|json|sh)\b|\w+\(.+\)\s*(?:应|必须|预期|返回)/i.test(title))return false
  if(/(?:时|后|如果|允许|禁止|支持|应当|必须|不得|需要|保留|显示|包含|改为)$/.test(title))return false
  if(/^(?:这个|那个|这里|那里|它|你|我觉得|刚才|好像|不确定|能否|看起来)|(?:帮我|先别|先不|别动|上一步|刚刚|再改|继续优化|做好了|已经完成|有点|差不多)/.test(title))return false
  if(/(?:必须|需要|应当|可以)(?:登录|打印|查看|提交|保存|编辑|审批|审核|导出|上传|下载|重试|查询|搜索|选择|填写)/.test(title))return true
  return outcome.test(title)||measurement.test(title)||interval.test(title)||(permission.test(title)&&/(?:可|不能|禁止|允许|不得).+/.test(title))||
    /(?:导出|下载|列表|搜索|查询).+(?:筛选|过滤|日期|范围)|(?:之后|后|时).+(?:转换|转为|转到)|(?:不能为空|无权|只读)$/.test(title)
}

// Hold conflicting values for review. Do not use one as an implicit edit
// of the other, whether the previous value came from this turn or the list.
function comparison(title) {
  const spec=contract(title)
  if(spec)return [JSON.stringify([spec.file,spec.fn,spec.args]),JSON.stringify(spec.expected)]
  const text=title.replace(/\s|[，,]/g,'').replace(/^(?:空列表|空结果|无数据)(?:时)?/,'空结果')
  const direction=text.match(/^(.*?)(不允许|禁止|不能|不可|不得|禁用|不保留|允许|启用|可以|保留)(.+)$/)
  if(direction){
    const [,subject,verb,object]=direction
    return [JSON.stringify([subject,verb.endsWith('保留')?'保留':'允许',object]),/^(?:不|禁)/.test(verb)]
  }
  const fixed=text.match(/^(.+?(?:只显示|仅显示|状态变为|状态更新为))(.+)$/)
  if(fixed)return [fixed[1],fixed[2]]
  if(measurement.test(text)||interval.test(text))return [text.replace(/-?\d+(?:\.\d+)?/g,'#'),text]
}

function conflicting(rows){
  const values=new Map(),conflicts=new Set()
  for(const {title} of rows){
    const pair=comparison(title)
    if(!pair)continue
    const [key,value]=pair
    if(!values.has(key))values.set(key,{titles:[],variants:new Set()})
    const record=values.get(key)
    record.titles.push(title)
    record.variants.add(value)
  }
  for(const {titles,variants} of values.values())if(variants.size>1)for(const title of titles)conflicts.add(title)
  return conflicts
}

export function draftFromPrompt(text,rows=[]) {
  const raw=String(text??'')
  const {proposals}=analyzePrompt(raw,rows)
  const accepted=[],pending=[]
  const active=rows.filter(r=>!r.retired)
  const oversized=raw.length>4200||proposals.length>40||proposals.length+active.length>120
  // analyzePrompt splits on Chinese question marks and strips punctuation.
  const questions=new Set()
  for(const sentence of raw.split(/[。；;\r\n]+/)){
    if(!/[?？]/.test(sentence)||contract(sentence))continue
    for(const part of sentence.split(/[？?]/).slice(0,-1)){
      for(const {title} of analyzePrompt(part).proposals)questions.add(title)
    }
  }
  const conflicts=conflicting([...active,...proposals])
  const changes=proposals.filter(r=>r.action!=='新增'&&!contract(r.title)).map(r=>r.title
    .replace(/^(?:请|把|将|先|撤回|取消|去掉|暂缓|不要做|不做|这次不做|先不做)+/,'')
    .replace(/改为.*|改成.*|调整为.*|换成.*|[“”「」"‘’]/g,'').trim()).filter(t=>t.length>=2)
  for(const {title,action} of proposals){
    const spec=contract(title)
    const instruction=!spec&&task.test(title)
    if(instruction&&!outcome.test(title))continue
    const review=!spec&&(action!=='新增'||instruction||!concrete(title))
    if(oversized||questions.has(title)||conflicts.has(title)||changes.some(t=>title.includes(t))||review)pending.push(title)
    else accepted.push(title)
  }
  return {accepted,pending}
}
