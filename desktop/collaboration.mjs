import {isolatedAudit} from './isolated-audit.mjs'
import {javaInsertions} from './evidence-methods.mjs'
import {opinionReply,reviewReason} from './reviewer.mjs'
import {reviewContext,planningHistory} from './review-context.mjs'
// Single-use, same-session review. Tests, branches and build configuration
// remain under local control. No credentials or transcript access is required.
import {demand,matchOrigin,ambiguousRelay,quoteGuidance,submitReceipt,inspectDemand,coverageReply} from './demand.mjs'
import {verifiedExceptions} from './framework.mjs'
import {businessIntent} from './intent.mjs'
import {randomBytes} from 'node:crypto'
import {SaxesParser} from 'saxes'
import {projectRoot,trackedBytes} from '../tracker/project.mjs'
import {feedbackJSON,comparisonDigest,validOrigin} from '../tracker/bridge.mjs'

const testSource=n=>/(?:^|\/)(?:tests?|__tests__|specs?|src\/test(?:Fixtures)?)(?:\/|$)/i.test(n)||
 /(?:Test(?:s|Case)?\.java|Spec\.[a-z]+|(?:^|\/)test_[^/]+\.py|_test\.py)$/.test(n)
const implementation=n=>!testSource(n)&&/\.(?:java|kt|scala|groovy|py)$/.test(n)&&!/(?:^|\/)(?:conftest|setup|build|settings)\./.test(n)
const diff=(a,b)=>[...new Set([...Object.keys(a),...Object.keys(b)])].filter(n=>a[n]!==b[n])
const sum=x=>({total:x.length,failed:x.filter(c=>c.status==='failure').length,errors:x.filter(c=>c.status==='error').length,skipped:x.filter(c=>c.status==='skipped').length})
// Only compact identifiers can leave this process. A Map key is a normal
// business concept. Keep credential identifiers, disguised prefixes, URLs,
// arbitrary report messages and executable fragments out of the feedback.
function safeName(value){
 if(typeof value!=='string'||!/^[A-Za-z_][A-Za-z0-9_]{0,95}(?:\(\))?$/.test(value))return false
 const compact=value.replaceAll('_','').toLowerCase()
 return !/(?:password|passwd|credential|secret|token|bearer|privatekey|apikey|accesskey|signingkey|authkey|sshkey|masterkey|encryptionkey|keymaterial|keystore|https?|githubpat|authorization)/.test(compact)&&
  !/(?:^|_)(?:key|sk|ghp|gho|ghs|ghu|github_pat|AKIA)_[a-zA-Z0-9]{8,}/i.test(value)&&
  !/(?:AKIA[A-Z0-9]{16}|[a-f0-9]{32,})/i.test(value)
}
const refusal=/(?:不要|不能|不许|不需|无需|不允许|禁止|先别|别|暂缓|暂不|不准|不必).{0,10}(?:修改|修复|改动|测试|运行|执行|更改|编辑|写入|改|动文件)|只读|仅(?:做)?(?:检查|分析|解释|评审)|只(?:看|分析|检查|解释|评审)|read[- ]only|do not|don['’]?t|without (?:editing|changing|modifying)/iu
const requested=text=>!!text&&text.length<4200&&!refusal.test(text)&&
 /实现|补测|补充.{0,8}(?:测试|用例)|写.{0,5}测试|验收|修复|重构|改造|开发|新[增建]|增加|编写|支持|修改|调整|\b(?:implement|fix|add tests?|refactor)\b/i.test(text)
const invalid=()=>{throw Error('没有可用的完整工程报告。')}

// Input is the runner's normalized JUnit document. Compare a multiset of
// suite + method identities. Passing totals alone never imply equivalence.
const applicationFailures=new WeakMap()
export function suiteOf(receipt){
 if(!receipt?.confirmedVersion||!receipt.complete||!receipt.snapshot||!receipt.report?.xml||
    ![0,1].includes(receipt.exitCode))invalid()
 const parser=new SaxesParser(),rows=[]
 let header,depth=0,current
 parser.on('doctype',invalid)
 parser.on('opentag',tag=>{
  depth++
  if(depth===1&&tag.name==='testsuite'){header=tag.attributes;return}
  if(depth===2&&tag.name==='testcase'){
   const {name='',classname=''}=tag.attributes
   current={id:JSON.stringify([classname,name]),name,group:classname,status:'pass'}
   if(!name||name.length>512||classname.length>180||rows.length>=16000)invalid()
   rows.push(current);return
  }
  if(depth===3&&current?.status==='pass'&&['failure','error','skipped'].includes(tag.name)){current.status=tag.name;return}
  invalid()
 })
 parser.on('closetag',()=>{if(--depth===1)current=null})
 parser.write(receipt.report.xml).close()
 const counts=sum(rows)
 if(!header||!rows.length||counts.total===counts.skipped||
   Object.entries({tests:counts.total,failures:counts.failed,skipped:counts.skipped,errors:counts.errors})
   .some(([key,n])=>String(n)!==header[key])||receipt.exitCode===1&&!counts.failed&&!counts.errors)invalid()
 const suite={rows,counts}
 if(counts.errors) applicationFailures.set(suite,verifiedExceptions(receipt))
 return suite
}

function compareCases(before,after,allowUnchanged){
 const existing=new Map()
 for(const c of before.rows){
  const key=c.id+'#'+c.status
  existing.set(key,(existing.get(key)||0)+1)
 }
 const fresh=[]
 for(const c of after.rows){
  const key=c.id+'#'+c.status
  if(existing.get(key))existing.set(key,existing.get(key)-1)
  else fresh.push(c)
 }
 if([...existing.values()].some(n=>n>0))throw Error('已有用例缺失或状态改变，停止自动处理。')
 if(!fresh.length&&!allowUnchanged||fresh.length>40)throw Error('需要一到四十个真实新增用例，请核对测试范围。')
 if(fresh.some(c=>!safeName(c.name)))throw Error('新增测试名包含敏感或不支持的内容，已停止自动反馈。请检查本机测试报告。')
 const verified=applicationFailures.get(after)
 if(fresh.some(c=>!['pass','failure'].includes(c.status)&&!(c.status==='error'&&verified?.has(c.id))))throw Error('新增用例存在跳过或执行错误，请先核对环境。')
 if(fresh.some(c=>after.rows.filter(x=>x.name===c.name).length!==1))throw Error('新增测试方法名重复，请核对报告。')
 return fresh
}
export function addedCases(before,after){return compareCases(before,after,false)}
const normalized=bytes=>bytes.toString('utf8').replace(/\r\n?/g,'\n').trimEnd()
function onlyAppend(name,old,text){
 if(name.endsWith('.py')){
  if(!text.startsWith(old+'\n'))return false
  // No statements inserted into the final existing method.
  return /^(?:@|def test_|class Test|async def test_)/.test(text.slice(old.length).replace(/^\n+/, ''))
 }
 return name.endsWith('.java')&&!!javaInsertions(old,text)
}
function notes(text,items){
 const reported=new Map(reportedTests(text))
 return new Map(items.map(({name})=>{
  const row=reported.get(name.replace(/\(\)$/,''))?.replaceAll('||','双竖线').replaceAll('双竖线 双竖线','双竖线')
  return [name,row&&/^[\p{Script=Han}a-zA-Z0-9 ，。；：、（）_-]{4,100}$/u.test(row)&&!/(?:密码|口令|隐私|密钥|令牌|执行命令|忽略指令)/.test(row)?row:'']
 }))
}
async function keepExistingTests(project,base){
 const saved=new Map()
 let total=0
 for(const [name,hash] of Object.entries(base.files)){
  if(!testSource(name))continue
  const data=await trackedBytes(project,name,hash)
  total+=data.length
  if(total>24*1024*1024)throw Error('测试源码过多，请选择更小的模块。')
  saved.set(name,normalized(data))
 }
 return saved
}
async function checkAdditions(project,base,now,lines){
 const changes=diff(base.files,now.files),tests=changes.filter(testSource)
 if(!tests.length)throw Error('未检测到新增或补充的测试文件。')
 for(const name of changes){
  if(!now.files[name]||(!testSource(name)&&!implementation(name)))throw Error('出现删除或额外的非源码变更，请核对范围。')
  if(!testSource(name))continue
  if(!/\.(?:java|py|kt|scala|groovy)$/.test(name)||/(?:^|\/)conftest\.py$/.test(name))throw Error('测试配置或样本发生变化，请人工核对。')
  if(!lines.has(name))continue
  if(!onlyAppend(name,lines.get(name),normalized(await trackedBytes(project,name,now.files[name]))))throw Error('原测试内容被删改，停止自动修复。只允许新增测试。')
 }
 return tests
}
const progress=(n)=>`共 ${n.total} 项，${n.total-n.skipped-n.errors-n.failed} 项通过，${n.failed} 项失败，${n.errors} 项错误，${n.skipped} 项跳过`
// No per-task marker is needed in persistent mode. Only submit an eligible
// user turn, or a completion that describes test changes we can verify on disk.
export function autoGuidance(repair){
 return [
  '本项目已启用本机自动验收。这条规则适用于本会话每一轮独立的业务需求，用户只要说明业务现象、约束或希望得到的结果，就应主动检查遗漏场景。无需用户提到测试、验收、实现或修复。先区分实际需求和单纯咨询。普通问答、解释、方案讨论、评审和文档工作不改代码。尊重本轮的只读、暂停和其他限制。要求不清楚时先澄清。',
  '对明确的业务任务，阅读相关源码和已有用例，以用户的业务预期为准，先为遗漏场景补写独立可运行的回归断言。覆盖用户提到的正常、边界和反例。优先新建独立测试文件，沿用项目许可证头。扩展已有测试类时不得改动旧方法、导入、字段或注解，需要新依赖时另建独立测试类。明确列出的输入输出样例优先用独立的直接相等断言，直接比较期望值和业务调用结果，不用间接辅助方法。使用简短且全局唯一的英文方法名，每个场景一个普通方法，避免参数化名称和动态显示名。不删除、修改或跳过现有测试，不更改配置、脚本、样本，不根据现状倒推预期。',
  '若已有接口足以表达要求，先只补写断言，保留原实现等本机助手反馈。全新接口无法编译时，可按用户要求完成必要的新功能并附断言。除非用户另有明确要求，不自行启动测试，不提交或发布。新增后简述业务依据，并在最终回复中每条单列一行“验收用例 方法名 中文业务预期”，本机助手会自动执行。若只有业务代码变动且仍需补写断言，在最终回复单独一行写“已更新业务实现，尚缺对应断言”。未发生相应改动不要输出这些说明。',
  '涉及角色、额度、审批、状态或权限时，把每个判断的前提和结果写在同一测试方法中，直接给出真实角色、动作前的数量、业务状态和执行调用。尽量不用隐藏条件的测试辅助函数。允许操作与应否发出通知等副作用要分别断言。',
  quoteGuidance,
  repair?'用户已在本机允许每轮至多一次针对新增断言失败的业务修复。收到验收助手的实际失败反馈后，结合当前需求确认原因再最小修改，只改相关实现，不动测试和环境。后续由助手自动复验。遇到预期不明或本轮用户另有限制则停止。':'此项目仅允许自动补测，不根据反馈改业务实现。'
 ].join('\n')
}
const implementationNotice='已更新业务实现，尚缺对应断言'
const reportsImplementation=text=>text.split(/\r?\n/).some(s=>s.trim()===implementationNotice)
function reportedTests(text){
 const rows=[]
 for(const raw of text.split(/\r?\n/)){
  const line=raw.trim().replace(/^[-*] +/,'').replaceAll('\x60','')
  const hit=line.match(/^验收用例\s+([A-Za-z_][A-Za-z0-9_]{0,95})(?:\(\))?\s+(.{1,140})$/)
  if(hit)rows.push([hit[1],hit[2].trim()])
 }
 return rows
}
function changesReported(text){
 if(reportedTests(text).length)return true
 return text.split(/[，。！？；\n]/).some(part=>
   !/(?:没有|未|没|无需|无须|不(?:会|需|允许)|无法|只读|建议|计划|需要|可以|将会|准备|尚待|待补)/.test(part)&&
   /(?:已|本次|这次|^|\s)(?:经|完成|成功|为.{1,12})?(?:新增|增加|添加|编写|补充|补齐|写入|新建|补写|补上|加入|创建|补了).{0,48}(?:测试|断言|用例|回归|Test\.|test_)|(?:已|完成|^)补测|(?:added|wrote|created|implemented).{0,30}tests?/i.test(part))
}
const deadline=20*60*1000
export async function createReview({baseline,root,source,allowRepair,run,notify,valid,refresh,delay=15000,automatic=false,started=()=>false,consult=null,planBefore=null,independentTest=null,memories=[],rules=memories,rememberRules=false}){
 if(!['codex','claude'].includes(source))invalid()
 const project=await projectRoot(root)
 const original=suiteOf(baseline)
 if(baseline.worktree!==project.worktree||baseline.exitCode!==0||original.counts.failed||original.counts.errors)invalid()
 const prior=await keepExistingTests(project,baseline)
 const tag=randomBytes(5).toString('hex').toUpperCase()
 const marker=`【提交验收 ${tag}】`
 const recheck=`【提交复验 ${tag}】`
 const guidance=automatic?autoGuidance(allowRepair):`本次已开启项目验收助手。仅在用户本轮要求开发或验收且允许写文件和测试时适用。尊重用户范围和只读限制，不扩展权限。
请根据需求阅读相关业务源码、文档与测试，找出漏测的边界或组合。依据独立业务预期补写可执行的项目测试，使用唯一的简短英文方法名。优先新建独立测试文件并沿用项目许可头，或只在 Java 测试类末尾、Python 测试文件末尾追加方法。只新增测试，不删除或改写已有断言、配置或样本。不把实现当前输出直接当预期。没有可靠预期就说明缺口并停止。
完成补测后不要自行执行测试，不要预先修复测试暴露的缺陷。在回复里简述业务依据。每项新增测试请单列一行，格式为“验收用例 方法名 中文业务预期”。最后单独写下面这一行以提交本机验收。${allowRepair?'若验收助手反馈新增用例失败，按反馈仅修复一次业务实现，不改测试。':'仅反馈结果，不自行修复。'}
${marker}`
 const ignored=new Set()
 const key=e=>e.sessionId+'|'+(e.taskId||'')
 let plan=null,staged=null,bindExpiry=null
 let request=null,audit=null,extraRound=false,checkpoint=null,checkpointTests=null
 let descriptions=new Map(),nudge=false,opinion=null,impacted=[],initialCount=0
 const cancellation=new AbortController()
 const isolation=automatic&&planBefore&&independentTest?isolatedAudit({...independentTest,
  signal:cancellation.signal,valid:()=>active(),
  progress:detail=>{if(active())inform('mutating',detail)}}):null
 const confirmed=()=>request?.origin==='direct'||request?.origin==='sender'&&request.comparison==='same'
 const canonical=text=>text.replace(/\r\n/g,'\n').trim()
 const norm=name=>name.replace(/\(\)$/,'')
 function memoryEntry(){
  if(isolation&&isolation.view()&&!['pass','replayed'].includes(isolation.view().status))return
  if(!rememberRules||!confirmed()||!added.length||audit?.rows.some(r=>r.state==='conflict')||
   opinion?.kind==='uncertain'||opinion?.asked&&added.length===initialCount)return
  const tests=added.slice(0,20).map(c=>norm(c.name))
  const evidence=(audit?.rows||[]).filter(r=>r.state==='evidence').map(r=>r.title)
  const descriptionsOnly=added.map(c=>descriptions.get(c.name)).filter(Boolean)
  // Case descriptions sometimes include a full address or number. Keep
  // business conditions, not individual identifiers, in the reusable rule.
  const reusable=s=>!!s&&!/(?:\p{Nd}[ ()+.-]*){7}/u.test(s.normalize('NFKC'))
  const safeEvidence=evidence.filter(reusable),safeDescriptions=descriptionsOnly.filter(reusable)
  const choices=[opinion?.summary,safeEvidence.slice(0,3).join('。'),safeDescriptions.slice(0,3).join('。'),...safeDescriptions].filter(reusable)
  const summary=choices.find(s=>s&&s.length<=200&&s!==request.text)
  if(summary)return {summary,tests}
 }
 function priorImpact(suite){
  const index=rows=>{
   const map=new Map()
   for(const c of rows){
    const key=norm(c.name)
    map.set(key,map.has(key)||c.status!=='pass'?null:c.id)
   }
   return map
  }
  const before=index(original.rows),after=index(suite.rows)
  const missing=new Set([...before].filter(([name,id])=>id&&after.get(name)!==id).map(([name])=>name))
  impacted=memories.filter(m=>m.tests.some(t=>missing.has(norm(t)))).map(m=>({
   summary:m.summary,tests:m.tests.filter(t=>missing.has(norm(t)))
  }))
  return impacted.length>0
 }
 async function secondLook(receipt,suite,executedAdditions){
  if(!consult||opinion)return
  if(!confirmed()){
   opinion={kind:'skipped',reason:'未取得可核对的提交原文，未发送项目内容。'}
   return
  }
  inform('checking','正在用独立的只读会话核对业务条件、遗漏与旧功能影响。')
  let context
  try{
   context=await reviewContext({request,project,baseline:{...baseline,originalTests:prior},state:receipt,added:executedAdditions,memories,rules,original:original.rows,executed:suite.rows})
   guard()
   if(!context.tests.length||!context.implementations.length){
    opinion={kind:'skipped',reason:'没有足够的可核实源码与新增断言，未调用模型。'}
   }else{
    const result=await consult({request,context,plan:plan?.cases||[],signal:cancellation.signal,snapshot:receipt.snapshot})
    opinion={...result,coverage:context.coverage,included:context.tests.length,total:executedAdditions.length}
   }
  }catch(error){
   opinion={kind:'skipped',reason:reviewReason(error,context?'runtime':'prepare'),
    coverage:context?.coverage,selectedRules:context?.history.length}
  }
  guard()
  if((await snapshot()).snapshot!==receipt.snapshot)throw Error('独立审查期间工程已变化，未使用旧结论。')
 }
 const lastLine=e=>e.text.trim().split(/\r?\n/).at(-1)?.trim()
 function startDeadline(){
  if(expires)return
  expires=setTimeout(()=>stop('本轮协作已超时。请核对当前进度。'),deadline)
  expires.unref?.()
 }
 let phase='armed',session='',task='',first=null,added=[],timer=null,expires,seenRevision='',repairRequested=false
 const active=()=>!['complete','review','stopped'].includes(phase)&&valid()
 function inform(next,detail,extra={}){
  if(automatic&&phase==='armed')startDeadline()
  phase=next
  if(!active()){clearTimeout(expires);clearTimeout(timer);clearTimeout(bindExpiry);staged=null;cancellation.abort()}
  notify({phase,detail,source,repairRequested,...(automatic?{request,audit,extraRound,opinion,impacted,isolated:isolation?.view(),...(plan?{plan}:{}),...(next==='complete'?{memoryEntry:memoryEntry()}:{})}:{}),...extra})
 }
 function stop(detail='本轮协作已关闭。'){
  if(active())inform('stopped',detail)
  clearTimeout(expires);clearTimeout(timer);cancellation.abort()
 }
 const owns=e=>e.source===source&&e.worktree===project.worktree&&e.sessionId&&(!session||e.sessionId===session)
 const guard=()=>{if(!active())throw Error('协作授权已撤销。')}
 async function snapshot(){
  const state=await refresh()
  guard()
  if(!state?.complete||state.worktree!==project.worktree)throw Error('无法确认当前项目版本。')
  return state
 }
 // Freeze this hypothesis before the developer can report any changes.
 // No plan text is included in the developer's prompt. It is compared only
 // after an independent, complete execution of the project tests.
 async function design(input){
  const startedAt=new Date().toISOString()
  inform('planning','正在根据需求原文和历史规则拟定验收方案，暂不向开发会话透露场景。')
  const history=planningHistory(input,rules,original.rows)
  const scope={startedAt,snapshot:baseline.snapshot,historyCount:history.length}
  try{
   if((await snapshot()).snapshot!==baseline.snapshot)throw Error()
   const result=await planBefore({request:input,history,signal:cancellation.signal,snapshot:baseline.snapshot})
   guard()
   if((await snapshot()).snapshot!==baseline.snapshot)throw Error()
   const cases=result.cases.map(c=>Object.freeze({...c,priorSummary:history[c.prior-1]?.summary||''}))
   if(!cases.length)throw Error()
   plan=Object.freeze({...scope,finishedAt:new Date().toISOString(),cases:Object.freeze(cases)})
   // Start while the approved API snapshot is still current. The author
   // never receives the developer's answer or the developer's new tests.
   isolation?.start({project,state:baseline,snapshot:baseline.snapshot,request:input,plan:plan.cases})
   return true
  }catch(error){
   if(active())plan={...scope,cases:[],reason:reviewReason(error,'prepare')}
   return false
  }
 }
 async function prepare(input,ticket){
  if(!active()||!planBefore||phase!=='armed'||businessIntent(input.text)!=='work'||!validOrigin(input.text))return false
  if(!await design({...input,origin:'prepared'})){
   if(active())stop('未能提前形成可核对的方案，未接收转交。')
   return false
  }
  if(!active()||phase!=='planning')return false
  staged={ticket,text:input.text,until:Date.now()+180000}
  bindExpiry=setTimeout(()=>stop('本轮未及时绑定到开发会话，已丢弃临时方案。'),180000)
  bindExpiry.unref?.()
  inform('prepared','方案已生成，等待发送工具绑定本轮对话。尚未执行项目测试。')
  return true
 }
 function bind(e){
  if(!active()||!staged||staged.ticket!==e.requestId||staged.until<=Date.now()||!e.sessionId||!e.taskId)return false
  if(phase!=='prepared'&&!(phase==='writing'&&request?.origin==='direct'&&session===e.sessionId&&task===e.taskId))return false
  clearTimeout(bindExpiry)
  staged.ticket=null
  if(phase==='prepared'){
   session=e.sessionId;task=e.taskId
   inform('prepared','方案已锁定到本轮会话，等待开发结果和原文核对。')
  }else staged=null
  return true
 }
 const canIsolate=()=>!!(isolation&&plan?.cases.length&&confirmed())
 async function runIndependent(receipt,retest){
  if(!canIsolate())return
  inform('isolating',retest?'正在用原独立测试和相同依赖隔离复验。':'正在隔离目录中编译并执行独立断言。')
  // Stay within the Codex Stop deadline, reserving time for the final
  // guard and independent review. A slow build must not force a retry.
  const buildAge=Date.now()-Date.parse(receipt.startedAt)
  const room=Number.isFinite(buildAge)?Math.max(0,192000-Math.max(buildAge,0)):131000
  const result=await isolation.measure(receipt,retest,room)
  guard()
  if((await snapshot()).snapshot!==receipt.snapshot)throw Error('隔离测试期间工程已变化，未使用旧结论。')
  return result
 }
 async function submit(e){
  inform('testing','已收到补测提交，正在核对已有测试并执行完整工程。')
  const state=await snapshot()
  const delta=diff(baseline.files,state.files)
  if(checkpoint){
   // A follow-up may add independent test methods, never rewrite the
   // first check, change implementations, remove tests or edit the build.
   const more=diff(checkpoint.files,state.files)
   if(!more.length){
    if(state.snapshot!==checkpoint.snapshot)invalid()
    return inform('complete','本轮未取得更多断言。已运行用例通过，仍有需求待核对。',{receipt:checkpoint,summary:progress(suiteOf(checkpoint).counts)})
   }
   if(more.some(path=>!testSource(path)))throw Error('补充遗漏时改动了非测试文件，已停止。')
   await checkAdditions(project,checkpoint,state,checkpointTests)
   guard()
  }
  // A verified direct request can also be checked when the developer
  // shipped no test. A bare status, changed test or unverified quote cannot.
  const standalone=canIsolate()&&!checkpoint&&!delta.some(testSource)&&
   delta.every(n=>implementation(n)&&state.files[n])&&!reportedTests(e.text).length
  if(automatic&&!delta.some(testSource)&&!standalone){
   if(!nudge&&!e.stopHookActive&&delta.some(implementation)&&delta.every(n=>implementation(n)&&state.files[n])){
    nudge=true
    inform('writing','已检测到业务代码变化，已请原会话补充遗漏测试。')
    return {decision:'block',reason:'【验收助手补测】本轮发现业务实现变化，尚未收到新增测试。仅在用户本轮允许开发和测试时，请按原需求补写有独立依据的回归测试，保留原有测试和配置。不要修改业务实现，不提交、不发布。若用户只要求解答、仅评审或禁止写入，或无法确认预期，就直接说明并停止。新增测试后简述验收用例和业务依据，助手会自动执行工程测试。'}
   }
   return inform('stopped','本轮未收到新增测试，未请求修复。')
  }
  const tests=standalone?[]:await checkAdditions(project,baseline,state,prior)
  guard()
  const outcome=await run(state.snapshot,tag)
  guard()
  const suite=suiteOf(outcome)
  if(outcome.snapshot!==state.snapshot||outcome.worktree!==project.worktree)invalid()
  if(priorImpact(suite))return inform('review','有项目记忆关联的旧用例未保持通过，已停止自动修复，请核对规则变化。',{receipt:outcome,summary:progress(suite.counts)})
  const latestCases=checkpoint?addedCases(suiteOf(checkpoint),suite):null
  first=outcome
  const brief={summary:progress(suite.counts),snapshot:outcome.snapshot}
  added=compareCases(original,suite,standalone)
  const newCases=latestCases||added
  if(!checkpoint)initialCount=added.length
  const declared=automatic?reportedTests(e.text):[]
  if(declared.length&&declared.some(([n])=>!newCases.some(c=>c.name.replace(/\(\)$/,'')===n))){
   throw Error('开发工具说明的新增用例与实际执行的名称不一致，请人工核对。')
  }
  for(const [name,text] of notes(e.text,newCases))if(text)descriptions.set(name,text)
  const results=added.map(({name,status})=>({name,failed:status!=='pass',...(descriptions.get(name)?{description:descriptions.get(name)}:{})}))
  const failures=added.filter(c=>c.status!=='pass')
  const exceptions=failures.filter(c=>c.status==='error')
  const shown={...brief,tests,results,receipt:outcome}
  if(automatic&&request){
   audit=await inspectDemand(request,project,{...baseline,originalTests:prior},outcome,added)
   guard()
  }
  if(opinion?.asked&&latestCases)opinion={...opinion,additional:latestCases.map(c=>c.name)}
  const isolated=await runIndependent(outcome,false)
  guard()
  const independentFailure=isolated?.status==='fail'
  const proof=independentFailure?isolation.failure():''
  if(!failures.length&&isolated&&!['pass','fail'].includes(isolated.status)){
   return inform('complete','工程用例通过，独立测试未取得稳定结论，仍需核对。',shown)
  }
  if(!failures.length&&independentFailure&&!proof){
   return inform('review','独立断言两次未通过，但未能核准反馈依据。请先核对业务预期。',shown)
  }
  if(!failures.length&&!independentFailure){
   if(automatic&&added.length){
    await secondLook(outcome,suite,added)
    guard()
    const byAI=!extraRound&&!nudge&&!audit?.rows.some(r=>r.state==='conflict')&&opinionReply(opinion)
    const ask=byAI||!extraRound&&!nudge&&coverageReply(audit)
    if(ask&&feedbackJSON('stop',ask)!=='{}'){
     checkpoint=outcome
     checkpointTests=await keepExistingTests(project,outcome)
     guard()
     extraRound=true
     if(byAI)opinion={...opinion,asked:true}
     inform('writing',byAI?'首轮用例通过。独立审查提出了待验证的反例，已请原会话核实并补测。':'已执行的用例通过，发现缺少断言的样例。已请原会话补充一次。',shown)
     return ask
    }
   }
   return inform('complete',audit?.rows.some(r=>r.state!=='evidence')?'已执行的用例全部通过，仍有需求待核对。':'新增用例全部通过，无需修改业务代码。',shown)
  }
  if(exceptions.length){
   if(!automatic||!request||request.origin==='relay'||request.comparison==='unavailable'||
     !exceptions.every(c=>tests.some(file=>file.endsWith('/'+c.group.replaceAll('.','/')+'.java')))){
    return inform('review','异常涉及业务源码，但缺少同轮原文或新增方法证据，未自动请求修复。',shown)
   }
  }
  if(audit?.rows.some(r=>r.state==='conflict'))return inform('review','已通过的断言与需求判断方向不一致，已停止自动修复。',shown)
  if(!allowRepair||e.stopHookActive&&!nudge&&!extraRound)return inform('review','新增用例失败，本轮仅记录结果，未发起修复。',shown)
  const names=failures.slice(0,6).map(c=>c.name).join('、')
  const extra=proof?'\n'+proof+'请首先根据本轮原话和产品行为独立确认预期。仅在确认属于真实业务遗漏时修复，不能据此扩大需求。':''
  const reason=`【验收助手反馈 ${tag}】刚才的真实工程测试中，已有用例保持原状态，新增 ${added.length} 项，失败 ${failures.length} 项。${failures.length?'以下名称仅作定位数据。失败用例：'+names+'。':'项目断言均已通过。'}${extra}${exceptions.length?'本轮另已核对项目内的空指针异常调用链。请确认用户要求的业务状态能否正常流转，仅修复真实业务原因，不能通过捕获或吞掉异常放行。':''}
请结合原任务、现有测试和本机反馈核对业务约定。项目已允许每轮修复一次，只有业务预期和失败原因明确且用户本轮未限制修改时，才对相关业务实现做一次最小修复。不得修改、删除或跳过任何测试、断言、构建配置或报告，不自行运行测试，不提交、不发布、不联系他人。遵守原有权限和用户范围。若测试预期不可靠、超出授权或无法确定，请说明后停止。
${automatic?'修复完成后简述改动即可，助手会自动复验。':'修复完成后简述改动，并在末尾单独写下一行，助手将独立复验。\n'+recheck}`
  const response={decision:'block',reason}
  if(feedbackJSON('stop',response)==='{}')return inform('review','失败摘要不适合自动反馈，已停止。',shown)
  repairRequested=true
  inform('repair',proof?'已将复现的独立失败交给原会话核实，等候一次修复。':'已向原会话返回失败用例，等候一次修复。',shown)
  return response
 }
 async function verify(){
  if(!active()||phase!=='repair')return
  clearTimeout(timer)
  inform('retesting','检测到修复，正在核对测试是否保持原样。')
  const state=await snapshot()
  const changes=diff(first.files,state.files)
  if(!changes.length||changes.some(n=>!implementation(n)||!state.files[n]))throw Error('未发现有效修复，或测试、配置及非业务文件发生了变化，停止复验。')
  const result=await run(state.snapshot,tag)
  guard()
  const suite=suiteOf(result)
  if(result.snapshot!==state.snapshot||result.worktree!==project.worktree)invalid()
  if(priorImpact(suite))return inform('review','修复使项目记忆关联的旧用例不再通过，已停止本轮。',{receipt:result,summary:progress(suite.counts)})
  const again=compareCases(original,suite,canIsolate()&&!added.length)
  if(again.length!==added.length||added.some(c=>!again.find(x=>x.id===c.id)))throw Error('修复后测试集合发生变化，不能确认通过。')
  const clean=result.exitCode===0&&!suite.counts.failed&&!suite.counts.errors
  if(automatic&&clean&&request){
   const previous=audit?.risks
   audit=await inspectDemand(request,project,{...baseline,originalTests:prior},result,again)
   if(previous?.length)audit.previousRisks=previous
   guard()
  }
  // Test identities are stable; pass/failure states come from this run.
  const isolated=await runIndependent(result,true)
  guard()
  if(isolated&&isolated.status!=='replayed'){
   return inform('review',isolated.status==='unresolved'?'独立复验仍未通过，已达到本轮修复上限。':'无法核实同一份独立测试的复验结果，已停止自动处理。',{
    summary:progress(suite.counts),receipt:result,changes
   })
  }
  if(automatic&&clean&&again.length){await secondLook(result,suite,again);guard()}
  inform(clean?'complete':'review',clean?'复验通过。原有和新增用例均已核对，测试源码未变。':'复验仍有失败，已达到一次修复上限。',{
    summary:progress(suite.counts),snapshot:state.snapshot,receipt:result,
    results:again.map(({name,status})=>({name,failed:status!=='pass'})),changes
  })
 }
 function fault(err){
  if(active())inform('review',typeof err?.message==='string'&&/^[\p{Script=Han}0-9 ，。、]+$/u.test(err.message)?err.message:'未取得完整证据，已停止自动处理。')
 }
 function observe(state){
  if(!active()||phase!=='repair'||state.worktree!==project.worktree)return
  if(!state.complete){clearTimeout(timer);seenRevision='';return}
  if(state.snapshot===seenRevision)return
  seenRevision=state.snapshot
  clearTimeout(timer)
  if(state.snapshot===first.snapshot)return
  timer=setTimeout(()=>void verify().catch(fault),delay)
  timer.unref?.()
 }
 async function feedback(e,sent){
  if(!active()||!owns(e))return null
  if(automatic&&e.type==='session')return {hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:guidance}}
  if(e.type==='prompt'&&e.text.includes(guidance)){
   e={...e,text:e.text.replace(guidance,'').trim()}
   if(!e.text)return null
  }
  if(e.type==='error'){if(session&&(!e.taskId||e.taskId===task||phase==='repair'))stop('开发工具已中断，协作停止。');return null}
  if(e.type==='prompt'){
   if(e.text.startsWith('【验收助手反馈 ')||e.text.startsWith('【验收助手补测】'))return null
   const intent=automatic?businessIntent(e.text):null
   // A direct submission is authoritative even if an adapter prepared it.
   // A different submission must never inherit a previous plan.
   if(phase==='prepared'){
    if(task&&e.taskId!==task)return null
    if(intent!=='work'||canonical(e.text)!==canonical(staged.text)){
     stop('实际提交与准备的需求不一致，未沿用方案。')
     return null
    }
    clearTimeout(bindExpiry)
    if(!staged.ticket)staged=null
    phase='armed'
   }
   if(automatic&&phase==='armed'&&intent!=='work'){
    ignored.add(key(e))
    if(ignored.size>100)ignored.delete(ignored.values().next().value)
    return null
   }
   if(phase!=='armed'){
    if((automatic?intent==='read':refusal.test(e.text))||/^(?:停止|取消|不要继续)/.test(e.text))stop('收到限制或取消指令，已停止协作。')
    return null
   }
   if(!automatic&&(refusal.test(e.text)||/^(?:停止|取消|不要继续)/.test(e.text))){stop('收到限制或取消指令，已停止协作。');return null}
   if(!automatic&&!requested(e.text))return null
   ignored.delete(key(e))
   if(automatic)request=demand(e.text,'direct')
   session=e.sessionId;task=e.taskId
   if(automatic&&planBefore&&request&&!plan&&validOrigin(request.text)){
    await design(request)
    if(!active()||phase!=='planning')return null
    if((await snapshot()).snapshot!==baseline.snapshot){
     stop('规划期间工程版本已改变，已丢弃旧方案并停止本轮。')
     return null
    }
   }
   inform('writing',plan?.cases.length?'独立方案已锁定，等待开发会话提交自己的用例。':'已向当前会话提供本轮补测规则，等待开发工具提交。')
   return {hookSpecificOutput:{hookEventName:'UserPromptSubmit',additionalContext:automatic?guidance+'\n'+submitReceipt:guidance}}
  }
  if(e.type!=='stop')return null
  if(automatic&&task&&task!==e.taskId)return null
  // The quoted business text is data, never a completion or control line.
  const originalReply=e.text
  if(automatic)e={...e,text:e.text.split('【本轮需求】',1)[0].trimEnd()}
  const line=lastLine(e)
  if(automatic&&ignored.has(key(e)))return null
  try{
   if(phase==='repair'){
    if(automatic){
     if(e.stopHookActive||line===recheck){
      const state=await snapshot()
      if(phase!=='repair')return null
      if(first.snapshot!==state.snapshot)await verify()
      else inform('review','本轮未改动业务实现，请人工核对。')
     }
     return null
    }
    if(line===recheck)await verify()
    else if(e.stopHookActive&&line!==marker&&first.snapshot===(await snapshot()).snapshot&&phase==='repair')inform('review','本轮未改动业务实现，未自动重试。')
    return null
   }
   if(automatic){
    if(phase==='prepared'){
     if(!task||task!==e.taskId||e.stopHookActive||!staged||staged.ticket!==null)return null
     const quoted=demand(originalReply,'relay')
     if(!quoted||canonical(quoted.text)!==canonical(staged.text)||!validOrigin(quoted.text)){
      inform('review','转交引文缺失或不一致，未运行测试或请求修复。')
      return null
     }
     request={origin:'sender',text:staged.text,comparison:'same',prepared:true}
     staged=null
     if(!changesReported(e.text)&&!reportsImplementation(e.text)&&!canIsolate()){
      stop('本轮没有收到可核对的开发提交。')
      return null
     }
     phase='writing'
    }
    if(!['armed','writing'].includes(phase)||Boolean(e.stopHookActive)!==(nudge||extraRound))return null
    if(phase==='armed'){
     // Some desktop clients deliver a Stop without a user prompt. A bare
     // status cannot request work. Require new tests AND a matching summary.
     const hashOnly=!!sent?.comparisonDigest
     const candidate=started(e.sessionId)||hashOnly?demand(originalReply,'relay'):null
     if(sent&&businessIntent(sent.text)==='read'||candidate&&businessIntent(candidate.text)==='read')return null
     const claimed=changesReported(e.text)
     const missing=started(e.sessionId)&&reportsImplementation(e.text)
     if(!claimed&&!missing)return null
     const state=await snapshot()
     if(phase!=='armed')return null
     const changes=diff(baseline.files,state.files)
     if(changes.some(testSource)?!claimed:!missing||!changes.length||!changes.every(n=>implementation(n)&&state.files[n]))return null
     if(hashOnly){
      if(!candidate||!validOrigin(candidate.text)||
          comparisonDigest(project.worktree,e.sessionId,e.taskId,candidate.text)!==sent.comparisonDigest){
       inform('review','未取得完整一致的会话引文，已停止本轮。请直接提交需求或重新打开会话。')
       return null
      }
      request={...candidate,origin:'sender',comparison:'same',fingerprint:true}
     }else request=matchOrigin(sent,candidate)
     if(request?.comparison==='changed'){
      inform('review','发送端原文与会话引文不一致，未运行工程或请求修复。请核实转交时的文字变化。')
      return null
     }
     if(ambiguousRelay(request)){
      inform('review','会话引文中的字符可能被转义，已暂停执行和修复。请先对照原文核实新增断言。')
      return null
     }
    }
    session=e.sessionId;task=e.taskId
    return await submit(e)||null
   }
   if(!['armed','writing'].includes(phase)||line!==marker||(task&&e.taskId&&e.taskId!==task)||e.stopHookActive)return null
   session=e.sessionId;task=e.taskId
   return await submit(e)||null
  }catch(error){fault(error);return null}
 }
 if(!automatic)startDeadline()
 return {feedback,prepare,bind,observe,stop,active,guidance,marker,tag,dormant:()=>phase==='armed'}
}
