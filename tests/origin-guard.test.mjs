import {comparisonDigest} from '../tracker/bridge.mjs'
// Real project snapshots and dispatch logic, synthetic receipts. No session or model.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {automaticProject} from '../desktop/automatic.mjs'
import {projectRoot,scan} from '../tracker/project.mjs'

async function setup(t,{reopen=false,persistComparison=false}={}){
 const root=await mkdtemp(path.join(tmpdir(),'ir-origin-'))
 t.after(()=>rm(root,{recursive:true,force:true}))
 const write=(name,body)=>writeFile(path.join(root,name+'.py'),body+'\n')
 await write('cost','def total(n): return n')
 await write('test_old','from cost import total\ndef test_old(): assert total(3)==3')
 const project=await projectRoot(root)
 const refresh=()=>scan(project,new Map(),null,()=>{},()=>{})
 const before=await refresh()
 const report=(state,fail=false)=>{
  const extra=state.files['test_new.py']
  const xml='<testsuite tests="'+(extra?2:1)+'" failures="'+(fail?1:0)+'" errors="0" skipped="0"><testcase name="test_old" classname="test_old"/>'+
   (extra?'<testcase name="test_new" classname="test_new">'+(fail?'<failure/>':'')+'</testcase>':'')+'</testsuite>'
  return {...state,report:{xml,path:'验收助手-pytest.xml'},complete:true,confirmedVersion:true,ok:!fail,exitCode:fail?1:0}
 }
 let gate
 const reviews=[],runs=[]
 const {worktree}=project
 const mode=automaticProject({checked:{worktree,root,kind:'pytest',entry:'test_old.py',reportPath:'验收助手-pytest.xml'},
  source:'codex',allowRepair:true,memory:reopen,persistComparison,valid:()=>true,refresh,abort:()=>{},emit:()=>{},
  store:{memories:async()=>[],baseline:async()=>({...report(before),cached:true}),remember:async()=>true},
  run:async rev=>{runs.push(rev);return report(await refresh(),runs.length===1)},
  onReview:item=>reviews.push(item),checkConnection:()=>{const held=gate;gate=null;return held??true}})
 t.after(()=>mode.stop())
 const event=(type,text='',extra={})=>mode.feedback({source:'codex',sessionId:'session',taskId:'order',type,text,worktree,stopHookActive:false,...extra})
 const submit=(extra={})=>event('stop','验收用例 test_new 满百元减十元',extra)
 const origin=(text,extra={})=>event('origin',text,{probe:false,...extra})
 const probe=(extra={})=>event('origin','',{probe:true,...extra})
 const hold=()=>{
  let done
  gate=new Promise(resolve=>{done=resolve})
  return ()=>done(true)
 }
 const add=()=>write('test_new','from cost import total\ndef test_new(): assert total(100)==90')
 await mode.begin()
 if(!reopen)assert.ok(await event('session','',{taskId:'',sessionSource:'startup'}))
 return {worktree,mode,event,submit,probe,origin,hold,add,runs,reviews,write}
}
const readOnly='只解释金额，不要改文件。'

test('先收到正文后到达结束通知，已接受的只读限制不能在等候接入检查时消失',async t=>{
 const f=await setup(t)
 await f.add()
 assert.ok(await f.probe())
 const release=f.hold()
 const writing=f.origin(readOnly)
 const stopping=f.submit()
 release()
 assert.equal(await writing,true)
 assert.equal(await stopping,null)
 assert.equal(f.runs.length,0)
 assert.equal(await f.probe(),false)
})
test('同轮并发结束通知即使末尾文字不同也不能绕过只读回执',async t=>{
 const f=await setup(t)
 await f.add()
 assert.ok(await f.probe())
 assert.ok(await f.origin(readOnly))
 const release=f.hold()
 const stopping=f.submit()
 const duplicate=await f.submit({text:'新增测试。\n验收用例 test_new 已完成临界值核对'})
 release()
 assert.equal(await stopping,null)
 assert.equal(duplicate,null)
 assert.equal(f.runs.length,0)
})
test('结束通知已受理时拒绝迟到回执，仍能处理原任务的真实修复通知',async t=>{
 const f=await setup(t)
 await f.add()
 assert.ok(await f.probe())
 const release=f.hold()
 const stopping=f.submit()
 const late=await f.origin('订单金额 100 元应收 90 元。')
 release()
 assert.equal(late,false)
 assert.equal((await stopping).decision,'block')
 await f.write('cost','def total(n): return n-10 if n>=100 else n')
 assert.equal(await f.submit({stopHookActive:true,text:'实际业务逻辑已调整。'}),null)
 assert.equal(f.runs.length,2)
 assert.equal(f.reviews.at(-1).phase,'complete')
})
test('切换基准时清理旧回执并拒绝它的迟到结束通知，另一个任务仍可提交',async t=>{
 const f=await setup(t)
 assert.ok(await f.probe())
 assert.ok(await f.origin('订单金额 100 元应收 90 元。'))
 await f.mode.begin()
 await f.add()
 assert.equal(await f.submit(),null)
 assert.equal(f.runs.length,0)
 assert.ok(await f.probe({taskId:'next'}))
})
test('撤销任务及时释放等候中的正文与结束通知，不接收旧审核结果',async t=>{
 const f=await setup(t)
 assert.ok(await f.probe())
 const release=f.hold()
 const writing=f.origin('订单金额 100 元应收 90 元。')
 const stopping=f.submit()
 f.mode.stop()
 let timer
 try{
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('撤销后仍在等候原检查')),1000)})
  assert.deepEqual(await Promise.race([Promise.all([writing,stopping]),timeout]),[false,null])
  assert.equal(f.runs.length,0)
 }finally{clearTimeout(timer);release()}
})
test('旧基准的空探测、重复和错会话的正文不进入新基准',async t=>{
 const f=await setup(t)
 assert.equal(await f.origin(readOnly),false)
 assert.ok(await f.probe())
 await f.mode.begin()
 assert.equal(await f.origin(readOnly),false)
 assert.ok(await f.probe())
 assert.equal(await f.origin(readOnly,{sessionId:'another'}),false)
 assert.equal(await f.origin(readOnly,{taskId:'another'}),false)
 assert.equal(await f.origin(readOnly,{worktree:'unrelated'}),null)
 assert.equal(await f.origin('密码：临时样例'),false)
 assert.equal(await f.origin(readOnly),false)
 assert.ok(await f.probe())
 assert.ok(await f.origin(readOnly))
 assert.equal(await f.probe(),false)
 assert.equal(await f.origin('订单需要计算费用。'),false)
 await f.add()
 assert.equal(await f.submit(),null)
 assert.equal(f.runs.length,0)
})
test('已核对的发送端文本与会话引文不同会阻止执行，相同轮次的直接输入始终优先',async t=>{
 for(const direct of [false,true]){
  const f=await setup(t)
  assert.ok(await f.probe())
  assert.ok(await f.origin('订单 100 元应收 90 元。'))
  if(direct)assert.ok(await f.event('prompt','订单 100 元应收 88 元。'))
  await f.add()
  const response=await f.submit({text:'验收用例 test_new 满百元减十元\n【本轮需求】\n订单 100 元应收 99 元。\n【需求结束】'})
  if(direct){
   assert.equal(f.reviews.at(-1).request.origin,'direct')
   assert.equal(response.decision,'block')
  }else{
   assert.equal(response,null)
   assert.equal(f.reviews.at(-1).request.comparison,'changed')
   assert.equal(f.runs.length,0)
  }
 }
})

test('重启后原始正文仍被拒收，必须本次启用比对且同一轮的指纹和完整引文都一致',async t=>{
 const original='订单刚好一百元时应当优惠十元。'
 for(const variant of ['same','wrong-session','wrong-task','other-tree','changed','absent','disabled','read']){
  const f=await setup(t,{reopen:true})
  const probe=()=>f.event('compare','',{probe:true})
  assert.equal(await probe(),false)
  assert.ok(f.mode.setComparison(true))
  assert.equal(await f.probe(),false)
  assert.ok(await probe())
  const text=variant==='read'?'只解释，别改文件。':original
  const digest=comparisonDigest(variant==='other-tree'?'X':f.worktree,variant==='wrong-session'?'X':'session',
   variant==='wrong-task'?'X':'order',text)
  assert.equal(await f.origin(original),false)
  assert.ok(await f.event('compare',digest,{probe:false}))
  assert.equal(await f.event('compare',digest,{probe:false}),false)
  assert.equal(f.runs.length,0)
  if(variant==='disabled')assert.ok(f.mode.setComparison(false))
  await f.add()
  const quote=variant==='absent'?'':'\n【本轮需求】\n'+(variant==='changed'?text+'另一个限定':text)+'\n【需求结束】'
  const result=await f.submit({text:'验收用例 test_new 满额减免十元'+quote})
  if(variant==='same'){
   assert.equal(result.decision,'block')
   assert.equal(f.runs.length,1)
   assert.equal(f.reviews.at(-1).request.fingerprint,true)
   assert.equal(f.reviews.at(-1).request.text,original)
  }else{
   assert.equal(result,null)
   assert.equal(f.runs.length,0,variant)
   assert.equal(f.reviews.some(x=>x.request?.text),false)
  }
 }
})

test('仅授权的项目可跨会话自动恢复指纹核对，不扩大原文权限且可当次暂停',async t=>{
 const prior=await setup(t,{persistComparison:true})
 assert.equal(prior.mode.status().compare,false)
 for(const sessionId of ['earlier','newer']){
  const f=await setup(t,{reopen:true,persistComparison:true})
  assert.equal(f.mode.status().compare,true)
  assert.equal(f.mode.status().persistComparison,true)
  assert.equal(await f.probe({sessionId}),false)
  assert.equal(await f.event('compare','',{probe:true,sessionId}),true)
  const text='订单刚好一百元时应当优惠十元。'
  const hash=comparisonDigest(f.worktree,sessionId,'order',text)
  assert.equal(await f.event('compare',hash,{sessionId,probe:false}),true)
  assert.equal(f.runs.length,0)
  if(sessionId==='earlier')assert.ok(f.mode.setComparison(false))
  await f.add()
  const reply=await f.submit({sessionId,text:'验收用例 test_new 满额减免十元\n【本轮需求】\n'+text+'\n【需求结束】'})
  assert.equal(reply?.decision,sessionId==='earlier'?undefined:'block')
  assert.equal(f.runs.length,sessionId==='earlier'?0:1)
 }
})
