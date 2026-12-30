import {interpret, sanitize} from './engine.mjs'

// Only discard identifiable work instructions. Unknown language stays reviewable.
const edit=/^(?:改动?|修改|更改|变更|新增|编辑|动|修复|替换|调整|写入|保存|碰)(?:任何|其他|其它|别的|这个|这两个|原有的?|原来的?|相关的?)?(.+)$/
const artifact=/^(?:源?文件|源?代码|源码|测试(?:代码|文件|用例)?|(?:运行|测试)?脚本|实现|这一?行|第\d+行|[^\s，,]+\.[a-z0-9]{1,8})$/i
const acknowledgement=/^(?:你[们]?好|您好|在吗|嗯+|哦+|收到|好的?|行|可以|谢谢|辛苦了|明白了?|继续|继续吧|开始吧|先这样|知道了|就这样|没问题|没错|对|好吧|ok)[.!！]*$/i
const reply=/^(?:结果只需)?(?:用|以|给我)?(?:一句话|一行|中文|简短|简要|简洁地?)?(?:告诉我|说|回答|回复|汇报|报告|说明|指出|列出|给出|输出|返回)(?:一下)?(.+?)(?:即可|就好)?$/
const summary=/^(?:一行|简短|简要)?(?:哪一?项(?:不符合要求|失败|有问题)|是否通过|修?改了(?:什么|哪里|哪一?行)|改动|修改(?:位置|内容)|文件名|行号|(?:执行|运行|测试|修改)?(?:结果|摘要)|退出码|命令|错误信息|失败项|结论|原因|失败|成功|测试条数|失败数)$/
const directions = [
  // Read-only review, changes to implementation details.
  /^(?:只读|阅读|查看|检查|核对|分析)(?:检查|核对|查看|分析|阅读)?(?:一下)?(?:当前|这个|本地)?(?:[^，,]*\.[a-z0-9]{1,8}|代码|项目|文件|实现|原测试|测试结果|这两个文件|改动|原因)$/i,
  /^(?:修复|修正|修改|调整)[\p{L}\p{N}_./-]+\.[a-z0-9]{1,8}(?:中|里)?的?[\p{L}\p{N}_]{0,16}(?:逻辑|代码|实现|函数|方法)$/iu,
  /^(?:将|把)?(?:(?:const|let|var)[\w$]+=|return)[\x20-\x7e]+(?:改成|改为|换成|替换为)[\x20-\x7e]+$/,
  /^(?:修复|修正|修好|解决|改好)(?:刚才|上面|上述|之前|刚刚|上一轮)?(?:发现|指出|提到)?的?(?:这个|该|这处|唯一的?)?(?:问题|错误|缺陷|一处|这一?项|失败项|失败的用例|bug)$/i,
  /^(?:保持)?(?:[^\s，,]+\.[a-z0-9]{1,8}(?:和|及)?|测试|代码)(?:其[他它]文件)?不变$/i,
  // Running existing tests.
  /^(?:复验|验证)(?:刚才的?|本次的?|这次的?)?(?:修改|改动|修复|修复结果|是否通过)$/,
  /^(?:原来的?|原有的?|原|现有的?|已有的?|原先的?|刚才的?|任何|本地|全部|所有|相关的?)?(?:测试|复验|回归测试|单测|单元测试|测试脚本|测试用例|验证)(?:一次|一遍|一下|脚本|命令|用例|代码|进行复验|来?复验|验证修复结果)?$/,
  /^(?:(?:原有?|现有|已有)?测试(?:命令)?[:：]?)?['"“（(]?(?:(?:node|python3?|deno|bun)\S*\.(?:[cm]?[jt]s|py)|(?:npm|yarn|pnpm)(?:run)?test|pytest|gotest|cargotest)['"”）)]?(?:验证修复(?:效果|结果))?$/i,
  // Acknowledgements, output format, other working instructions.
  /^(?:回复|回答|说|回|答|返回)[“「'"‘]?(?:收到|好的|明白|已收到|ok)[”」'"’]?$/i,
  /^(?:把|将)(?:执行|测试|运行)?(?:结果|退出码|结论)(?:告诉我|发给我|回复给我)$/,
  /^(?:回复|回答|输出|返回)(?:的)?格式[:：为是].+/,
  /^(?:用|以|按)?(?:一句话|一行|中文|简短|简要|简洁地?|JSON|Markdown|表格)(?:回复|回答|说明|汇报|返回|输出|总结)(?:即可|就好)?$/i,
  /^(?:解释|多说|展开|提交(?:代码)?|推送|发布|部署|命令|(?:其他|任何)(?:事|操作|修改|改动))$/
]

const prefix=/^(?:请|麻烦|帮我|直接|然后|接着|并且|并|也|先|再|暂时|只需|仅需|仅|只(?!读)|勿|不要|无需|不必|不|别)+/
function direction(part) {
  const command=part.replace(prefix,'')
    .replace(/^(?:等|收到|接到)(?:我|用户)?(?:的)?(?:下一条|下一步|后续)?(?:修改|修复|确认|执行)(?:指令|消息|通知)?(?:时|后)/,'')
    .replace(prefix,'')
    .replace(/^(?:(?:修复|修好|修改|完成|运行|执行|测试)后|在(?:当前|项目)根?目录[中下]?|在[^，,]+\.[a-z0-9]{1,8}[中里])/i,'')
    .replace(prefix,'')
    .replace(/^(改动?|修改|修复|替换)[^，,]+\.[a-z0-9]{1,8}[中里]?的?(?=这一?行|第\d+行|刚才|刚刚|上述)/i,'$1')
    .replace(/^(?:执行|运行|重跑|跑|重新运行|重新执行|重做|做|进行)(?:一次|一遍|一下)?(?=.+)/,'')
  const files=command.match(edit)?.[1]
  if(files&&files.split(/以及|[、和与或]/).every(item=>artifact.test(item)))return true
  const fields=command.match(reply)?.[1]
  if(fields&&fields.replace(/[“”"‘’]/g,'').split(/以及|[、和与或]/)
    .every(item=>summary.test(item.replace(/^[^，,]+\.xml中的?/i,''))))return true
  return directions.some(rule=>rule.test(command))
}

function operation(text) {
  if(acknowledgement.test(text))return true
  // Unqualified response values can be API requirements.
  if(/^(?:不要|不应|不得|禁止)?返回(?:成功|失败|结果|错误信息)$/.test(text))return false
  return text.replace(/[\s*\x60]+/g,'').replace(prefix,'')
    .split(/(?:并且|然后|并|或|也)(?=不要|不改|不动|不运行|执行|修改|运行|重跑|复验|改文件)/)
    .every(direction)
}

function clean(text) {
  return text.trim().replace(/^(?:-(?!\d)|[*•]|\d+(?:\.(?!\d)|[、)])|[（(]\d+[）)])\s*/u,'')
}

function extract(text) {
  const explicit=text.match(/^(?:请)?(?:把|将)?[“「"‘'](.+)[”」"’'](?:记为|作为|记作|登记为)(?:一条)?(?:验收)?(?:要求|需求)$/)
  return explicit?.[1]??text.replace(/^(?:请|同时|另外|还要|并且|还需)*(?:验收要求|要求|需求|验收标准|本轮需求)[:：]\s*/,'')
}

// Skip complete quoted spans, including their punctuation. An unmatched quote
// cannot swallow later instructions. Preserve the consequence of a condition.
const punctuation=/“[^“”\r\n]*”|「[^「」\r\n]*」|‘[^‘’\r\n]*’|"(?:\\[^\r\n]|[^"\\\r\n])*"|\x60[^\x60\r\n]*\x60|([，,。；;！？\r\n])/gu
const condition=/^(?:如果|若|当(?!前)|除非|只要|一旦|即使|对于|只在).+|(?:时|后|前|情况下|的话)$/
const newItem=/^(?:同时|还要|新增|另外|再加|请|取消|撤回|保留|不要|导出|搜索|支持|打印|并且|空列表|禁止|空结果|列表|另加|还需|无数据|增加|如果)/
function clauses(raw) {
  const input=String(raw??'')+'\n'
  const result=[]
  let start=0,current='',op=false,previous='',separator=''
  function finish(){
    if(current)result.push({text:current,op})
    current=''
  }
  for(const hit of input.matchAll(punctuation)){
    if(!hit[1])continue
    const part=input.slice(start,hit.index)
    start=hit.index+1
    const next=current?part.trim():clean(part)
    if(next){
      const nextOp=operation(next)
      if(current&&(op!==nextOp||newItem.test(next))&&(op||!condition.test(previous)))finish()
      if(!current)op=nextOp
      // Preserve spaces after commas inside data, e.g. add(2, 3).
      current+=current?separator+part:next
      previous=next
    }
    separator=hit[1]
    if(!/[，,]/.test(separator))finish()
  }
  return result
}

function normalize(title) {
  return title.trim().replace(/^(?:请(?!求|假|款)|同时|另外|还要|并且|还需)\s*/,'').replace(/[。！]+$/,'')
    .replace(/"(?:\\.|[^"\\])*"|\s+/g,part=>part.startsWith('"')?part:' ')
}

function proposal(title,active) {
  const [item]=interpret('',active,[title])
  if(item.action==='新增')return item
  const subject=normalize(title).replace(/^(?:先|暂时|请|把|将)+/,'')
  const withdrawal=/^(?:撤回|取消|去掉|暂缓|先不做|这次不做|不要做|不做)/
  // Do not turn a prohibition or a description of product behaviour into a change.
  const quotedChange=/^(?:撤回|取消|去掉|暂缓)[“「"‘']/.test(subject)
  const behavior=/^(?:取消|撤回)(?:按钮|后|时)|(?:时|后|前)[，,]|(?:订单|申请|消息)(?:时|后|前)|(?:不可|不得|应当|需要|必须|可以|仍)/
  if(/^(?:不要(?!做)|不应|不得|禁止|不能|无需)/.test(subject)||
    (item.action==='撤回'&&(!withdrawal.test(subject)||(!quotedChange&&behavior.test(subject))))){
    return {title,action:'新增',previous:''}
  }
  const target=subject.replace(withdrawal,'').split(/改为|改成|调整为|换成/)[0].trim().replace(/^[“「"‘']|[”」"’']$/g,'')
  const matches=active.filter(r=>normalize(r.title)===target)
  if(matches.length===1)item.previous=matches[0].id
  return item
}

export function analyzePrompt(raw,requirements=[]) {
  const active=requirements.filter(r=>!r.retired)
  const seen=new Set(active.map(r=>normalize(r.title)))
  const proposals=[],ignored=[]
  for(const clause of clauses(raw)){
    // The caller enforces item and prompt limits. Never silently lose a
    // consequence or negation near the end of an overlong candidate.
    const text=sanitize(clause.text,Infinity)
    if(!text)continue
    const title=extract(text),key=normalize(title)
    if(clause.op||!key||seen.has(key)){
      ignored.push(text)
      continue
    }
    seen.add(key)
    proposals.push(proposal(title,active))
  }
  return {proposals,ignored}
}

// Matching deliberately preserves numbers, operators and negation. Only familiar
// test wrappers and a few equivalent phrases can qualify for a manual suggestion.
function comparisonKey(title) {
  return normalize(title).replace(/^(?:测试|验证|校验|检查)(?:用例)?[\s:：-]*/,'')
    .replace(/[\s:：-]*(?:测试用例|测试|用例)$/,'')
    .replace(/导出时(?=保留|继承)/g,'导出')
    .replace(/(?:空列表|无数据|空结果)(?:时)?/g,'空结果')
    .replace(/(?:禁止|不可|不允许|不能)导出/g,'禁用导出')
    .replace(/([\p{Script=Han}])\s+(?=\p{Script=Han})/gu,'$1')
}

function generic(key) {
  return (key.match(/[\p{L}\p{N}]/gu)??[]).length<4||
    /^(?:(?:基础|基本|核心|通用|全部|所有|默认|正常|主要|完整|功能|自动化|冒烟|集成|单元|回归|接口|业务|订单|导出|登录|列表|场景|模块|流程|成功|通过|检查|验证|用例|测试|正常运行)|[\s_-]|\d)+$/.test(key)||
    /^(?:test|case|pass|success|ok|default|smoke|basic|all|unit|suite|check|example|sample|should|works?|[\s_.-]|\d)+$/i.test(key)||
    /未命名用例|已隐藏/.test(key)
}

function groupByKey(items,field) {
  const groups=new Map()
  for(const item of items){
    const key=comparisonKey(item[field]??'')
    if(!groups.has(key))groups.set(key,[])
    groups.get(key).push(item)
  }
  return groups
}

export function suggestBindings(requirements=[],cases=[]) {
  const active=requirements.filter(r=>!r.retired)
  const used=new Set(active.map(r=>r.binding?.test).filter(Boolean))
  const byRequirement=groupByKey(active,'title'),byCase=groupByKey(cases,'name')
  return requirements.map(({id,title,retired,binding})=>{
    const none=reason=>({id,test:'',level:'none',reason})
    if(retired)return none('要求已撤回。')
    if(binding)return none('已有关联用例，保留原选择。')
    const key=comparisonKey(title)
    if(generic(key))return none('名称过于笼统，请核对具体用例。')
    if(byRequirement.get(key).length!==1)return none('多条要求含义相近，请分别核对。')
    const matches=byCase.get(key)??[]
    if(!matches.length)return none('没有找到对应的用例。')
    if(matches.length>1)return none('存在重名或相似用例，请手动选择。')
    const [{name,eligible}]=matches
    if(eligible!==true)return none('用例名称不完整或不唯一。')
    if(used.has(name))return none('此用例已关联其他要求。')
    return name===title
      ?{id,test:name,level:'exact',reason:'用例名称与要求完全一致且唯一。'}
      :{id,test:name,level:'suggested',reason:'名称相近，请核对测试条件和预期结果。'}
  })
}
