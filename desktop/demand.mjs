// Only the original submit event is authoritative. A relay quote can help
// find missing evidence, but cannot enable a run or override a restriction.
import {semanticReview} from './semantic-evidence.mjs'
import {mask} from '../tracker/bridge.mjs'
import {defaultEvidence} from './default-values.mjs'
import {auditObligations} from './obligations.mjs'
import {executedMethods} from './evidence-methods.mjs'

export const quoteGuidance='如果本轮通过桌面转交、未收到专门的原文回执，请在新增断言的最终答复末尾，单列一行【本轮需求】，下一行逐字引用本轮用户的业务需求，保留标点和原有换行，最后单列一行【需求结束】。只引用用户本次发来的业务文字，不含系统、工具、附件、历史、凭据、路径和个人敏感信息。无法准确取得、安全引用或不允许引用就省略。普通问答和后续反馈不引用。'
export const submitReceipt='本轮原文已由提交事件接收，不必再次引用。'

export function demand(text,origin){
 if(typeof text!=='string'||!['direct','relay','sender'].includes(origin))return null
 if(origin==='relay'){
  if(text.length>=8192||text.match(/【本轮需求】/g)?.length!==1||text.match(/【需求结束】/g)?.length!==1)return null
  const matched=text.trimEnd().match(/(?:^|\n)【本轮需求】[ \t]*\r?\n([\s\S]+?)\r?\n【需求结束】$/)
  if(!matched||/(?:^|\n)\s*(?:\x60\x60\x60|~~~)/.test(text))return null
  text=matched[1]
  if(/【(?:验收|提交|需求|本轮)|(?:^|\n)\s*(?:system|developer|assistant|tool|系统指令|开发者指令)\s*[:：]|(?:^|\s)(?:\/Users\/|\/home\/|[a-z]:\\)/i.test(text))return null
 }
 const raw=mask(text)
 if(!raw||text.length>=4200||raw.includes('［已遮盖］')||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(raw))return null
 return {origin,text:raw}
}

// For explicit, one-pass, per-occurrence string conversions, compose two
// disjoint delimiters into a repeated adjacent example. This is a hypothesis
// for the author to verify, never a new permission or a declaration of a bug.
export function adjacentSample(text){
 if(!/每(?:一)?(?:处|次出现|个匹配|个实体|个编码)|所有出现|逐个/.test(text)||
    !/一层|单次|一遍|只.{0,5}一次/.test(text)||
    /例外|除非|仅在|最多|忽略|优先|仅首|只有|仅当|跳过|禁止/.test(text))return
 const pairs=Array.from(text.matchAll(/「([^「」\r\n]{1,40})」\s*(?:应该?|要|都)?(?:显示为|变成|替换为|替换成|还原为|转成|输出为|→)\s*「([^「」\r\n]{1,40})」/g),m=>m.slice(1))
 if(pairs.length<2)return
 const [[a,x],[b,y]]=pairs
 if(a.includes(b)||b.includes(a)||a===x||b===y||x===y)return
 const combined=a+b+a,expected=x+y+x
 if(text.includes('「'+combined+'」'))return
 return '「'+combined+'」显示为「'+expected+'」'
}
export async function inspectDemand(request,project,base,state,added){
 if(!request)return null
 const methods=await executedMethods(project,base,state,added,{fields:true})
 const business=await semanticReview(request.text,methods,project,state)
 if(business){
  // Preserve explicit examples in a mixed request. General descriptions do
  // not become completed merely because a separate decision has evidence.
  const examples=auditObligations(request.text,methods).filter(x=>x.state!=='unknown')
  return {...request,risks:business.risks,rows:[...business.rows,...examples].slice(0,24)}
 }
 const branches=defaultEvidence(request.text,methods)
 const rows=branches.length?branches:auditObligations(request.text,methods)
 const challenge=adjacentSample(request.text)
 if(challenge&&rows.length<12){
  const [row]=auditObligations(challenge,methods)
  if(row&&row.state!=='unknown')rows.push({...row,derived:true})
 }
 return {...request,rows}
}

// Only fixed language and small ordinals can go back to the developer tool.
// Never convert a quote, report or test source into an instruction.
export function coverageReply(audit){
 const gaps=audit?.rows.filter(row=>row.state==='missing')||[]
 if(!gaps.length||audit.comparison==='unavailable'||audit.rows.some(r=>r.state==='conflict'))return
 const decisions=gaps.filter(r=>r.semantic).sort((a,b)=>Number(!!b.risk)-Number(!!a.risk)||Number(b.derived)-Number(a.derived))
 if(decisions.length){
  const hints=[...new Set(decisions.map(r=>r.hint).filter(s=>typeof s==='string'&&/^[\p{Script=Han}0-9 ，。！？、（）]{4,150}$/u.test(s)))].slice(0,5)
  if(!hints.length)return
  return {decision:'block',reason:'【验收助手补测】首轮用例通过。本机对照业务规则、源码条件和已执行的断言，以下场景缺少可确认的独立证据。请先对照用户原话和已有测试核实。'+hints.join('')+
   '只在原需求允许且确实遗漏时补充独立测试方法。请在方法内直接写明角色、状态、实际数量等前置条件，并断言业务调用的结果或副作用。保留已有实现、测试与配置。不自行运行，不提交，不发布。只报告本次新增方法，沿用原格式。已覆盖或预期不明确时请说明并停止。'}
 }
 const combo=gaps.some(r=>r.derived)
 return {decision:'block',reason:'【验收助手补测】首轮新增用例已通过。本机独立核对仍有 '+gaps.length+' 个样例缺少对应断言。'+
  (combo?'请核对原需求是否要求每处只处理一层。若是，请把原文前两组转换的输入按第一、第二、第一的顺序紧邻拼接，不加空格，对照三段预期同序拼接，补一条独立的组合断言。':'')+
  (gaps.some(r=>!r.derived)?'请重新逐条对照用户的原始业务样例，找出没有用同一断言比较输入调用和预期的项，补齐确实遗漏的场景。':'')+
  '只在原任务允许且预期可靠时添加独立测试方法，用直接的相等断言对照源输入和预期。保留已有测试、实现与配置，不自行运行，不提交，不发布。新增后按原格式只报告新增方法。已有充分覆盖或无法确认时说明后停止。'}
}

// A relay can escape text before the model sees it. In particular the exact
// strings "&unknown;" and "&amp;unknown;" have different business meanings.
// Never guess a decoding depth or repair an implementation from that quote.
export function matchOrigin(sent,quote){
 if(!sent)return quote
 if(!quote)return {...sent,comparison:'unavailable'}
 const clean=s=>s.replace(/\r\n?/g,'\n')
 return {...sent,comparison:clean(quote.text)===clean(sent.text)?'same':'changed'}
}

export function ambiguousRelay(request){
 return (request?.origin==='relay'||request?.comparison==='unavailable')&&/&(?:amp|lt|gt|quot|apos|#(?:0*(?:34|38|39|60|62)|x0*(?:22|26|27|3c|3e)));/i.test(request.text)
}
