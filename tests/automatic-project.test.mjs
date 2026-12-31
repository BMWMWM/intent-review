// Only temporary Python source and synthetic, normalized JUnit receipts.
// Run the real state machines and snapshot reader without launching clients.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,writeFile,appendFile,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import {submitReceipt} from '../desktop/demand.mjs'
import {automaticProject} from '../desktop/automatic.mjs'
import {autoGuidance,createReview} from '../desktop/collaboration.mjs'
import {feedbackJSON} from '../tracker/bridge.mjs'
import {openTracker} from '../tracker/index.mjs'
import {send} from '../tracker/bridge.mjs'
import {planningHistory} from '../desktop/review-context.mjs'
import {projectRoot,scan} from '../tracker/project.mjs'

const task='请补充配送费临界值测试，核对确有问题后修复。'
const summary=name=>'新增了边界测试。\n验收用例 '+name+' 满五十元免配送费'
const addCase=name=>'\ndef '+name+'():\n    assert shipping.fee(50) == 0\n'
const base=['test_base'],first=[...base,'test_first'],both=[...first,'test_second']
const failed=names=>({names,fail:names.at(-1)})
const receipt=(state,{names=base,fail,skip,patch,byFile=false}={})=>{
  const cases=names.map(n=>'<testcase classname="'+(byFile&&n!=='test_base'?n:'shipping')+'" name="'+n+'">'+
    (n===fail?'<failure/>':n===skip?'<skipped/>':'')+'</testcase>')
  const xml='<testsuite tests="'+names.length+'" failures="'+(fail?1:0)+'" skipped="'+(skip?1:0)+'" errors="0">'+cases.join('')+'</testsuite>'
  return {...state,report:{xml,path:'验收助手-pytest.xml'},complete:true,confirmedVersion:true,
    ok:!fail,exitCode:fail?1:0,...patch}
}
const deferred=()=>{
  let release
  const promise=new Promise(resolve=>{release=resolve})
  return {promise,release}
}
async function until(check){
  const deadline=Date.now()+3000
  while(!check()){
    if(Date.now()>=deadline)throw Error('自动协作未到达预期状态。')
    await delay(10)
  }
}
async function fixture(t,{cached=true,allowRepair=true,prior={},storeResult=true,steps=[],direct=false,opinion=null,memory=false,planner=null,persistComparison=false}={}){
  const root=await mkdtemp(join(tmpdir(),'intent-auto-project-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const target=join(root,'shipping.py')
  const file=name=>join(root,name+'.py')
  const change=text=>writeFile(target,'def fee(n):\n    return '+text+'\n')
  const add=name=>writeFile(file(name),'import shipping\n'+addCase(name))
  await change('0 if n > 50 else 6')
  await writeFile(file('test_base'),'import shipping\ndef test_base():\n    assert shipping.fee(80) == 0\n')
  const project=await projectRoot(root)
  const {worktree}=project
  const refresh=()=>scan(project,new Map(),null,()=>{},()=>{})
  const baseline=receipt(await refresh(),prior)
  const checked={root,worktree,entry:'test_base.py',kind:'pytest',reportPath:'验收助手-pytest.xml',runtimeLabel:'pytest'}
  const calls=[],updates=[],review=[],saved=[],aborts=[]
  let connected=true,valid=true
  const run=async (revision,owner,roundId)=>{
    const state=await refresh()
    calls.push({revision,roundId,snapshot:state.snapshot})
    const response=steps[calls.length-1]
    return typeof response==='function'?response(state):receipt(state,response)
  }
  const history=[]
  const options={checked,root,independent:!!opinion,reviewer:opinion,planner,planning:!!planner,persistComparison,memory,source:'codex',allowRepair,refresh,run,delay:40,
    checkConnection:async()=>connected,valid:()=>valid,
    store:{reviewer:async()=>'/mock/codex',memories:async()=>history.slice(),
      clearMemories:async()=>{history.length=0;return true},
      record:async(_,data,entry)=>{assert.equal(saved.at(-1),data);history.unshift(entry);return true},
      baseline:async()=>cached?{...baseline,cached:true}:null,
      remember:async(_,data)=>{saved.push(data);return typeof storeResult==='function'?storeResult(data):storeResult}},
    emit:data=>updates.push(data),onReview:data=>review.push(data),abort:()=>aborts.push(true)}
  const mode=direct?await createReview({...options,automatic:true,baseline,notify:options.onReview}):automaticProject(options)
  t.after(()=>mode.stop())
  const event=(type,text='',options={})=>mode.feedback(Object.freeze({
    source:'codex',sessionId:'same',worktree,type,text,taskId:'one',stopHookActive:false,...options
  }))
  const start=(data={})=>event('session','',{taskId:'',sessionSource:'startup',...data})
  const prompt=(text=task,meta)=>event('prompt',text,meta)
  const submit=(name='test_first',meta)=>event('stop',summary(name),meta)
  const finish=meta=>event('stop','已按原规则修复业务实现。',{stopHookActive:true,...meta})
  const ready=()=>until(()=>mode.status()?.phase==='ready'&&!mode.busy())
  return {mode,project,add,change,file,refresh,calls,updates,review,saved,aborts,event,start,prompt,submit,finish,ready,history,
    revoke:()=>{valid=false},disconnect:()=>{connected=false}}
}

test('会话启动只发固定说明，开发任务无需提交码，连续两轮独立修复并按成功结果建立新基准',async t=>{
  const f=await fixture(t,{cached:false,steps:[{names:base},failed(first),{names:first},failed(both),{names:both}]})
  await f.mode.begin()
  assert.equal(f.calls.length,1)
  assert.equal(f.mode.status().phase,'ready')
  assert.equal(f.mode.status().total,1)
  assert.equal(await f.start({source:'claude'}),null)
  assert.equal(await f.start({worktree:'other'}),null)
  const context=await f.start()
  assert.deepEqual(context,{hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:autoGuidance(true)}})
  assert.deepEqual(JSON.parse(feedbackJSON('session',context)),context)
  assert.doesNotMatch(context.hookSpecificOutput.additionalContext,/【提交/)
  assert.equal(f.mode.busy(),false)
  for(const [i,name] of ['test_first','test_second'].entries()){
    const meta={taskId:'task'+i,sessionId:'session'+i}
    const response=await f.prompt(task,meta)
    assert.deepEqual(JSON.parse(feedbackJSON('prompt',response)),response)
    assert.equal(response.hookSpecificOutput.additionalContext,autoGuidance(true)+'\n'+submitReceipt)
    assert.equal(await f.prompt(task,meta),null)
    await f.add(name)
    assert.equal(await f.submit(name,{...meta,sessionId:'another'}),null)
    assert.equal(await f.submit(name,{...meta,taskId:'unrelated'}),null)
    assert.equal(await f.submit(name,{...meta,source:'claude'}),null)
    assert.equal(await f.submit(name,{...meta,worktree:'other'}),null)
    const replies=await Promise.all([f.submit(name,meta),f.submit(name,meta)])
    assert.equal(replies.filter(Boolean).length,1)
    const block=replies.find(Boolean)
    assert.equal(block.decision,'block')
    assert.deepEqual(JSON.parse(feedbackJSON('stop',block)),block)
    assert.ok(block.reason.includes(name))
    assert.doesNotMatch(block.reason,/【提交复验|满五十元免配送费/)
    assert.equal(f.review.at(-1).phase,'repair')
    assert.equal(await f.prompt(block.reason,meta),null)
    assert.equal(await f.submit(name,meta),null)
    await f.change(i===0?'0 if n >= 50 else 6':'6 if n < 50 else 0')
    assert.equal(await f.finish({...meta,sessionId:'another'}),null)
    assert.equal(f.calls.length,2+i*2)
    assert.equal(await f.finish(meta),null)
    await f.ready()
    assert.equal(await f.finish(meta),null)
    assert.equal(f.mode.status().total,2+i)
    assert.equal(f.review.at(-1).phase,'complete')
    assert.deepEqual(f.review.at(-1).changes,['shipping.py'])
    assert.equal(f.calls.length,3+i*2)
  }
  const repairs=f.review.filter(v=>v.phase==='repair')
  assert.equal(repairs.length,2)
  assert.notEqual(repairs[0].tag,repairs[1].tag)
  assert.ok(repairs.every(item=>item.automatic&&item.results[0].description==='满五十元免配送费'))
  assert.ok(f.calls.every(call=>call.revision===call.snapshot))
  assert.equal(f.saved.length,3)
  assert.ok(f.saved.every(item=>item.ok&&item.confirmedVersion))
})

test('自动模式只读与普通问答不加任务，不因该轮末条回复描述新增测试而误受理',async t=>{
  const f=await fixture(t,{direct:true,steps:[{names:first}]})
  await f.add('test_first')
  for(const [i,text] of ['你好','如何修复这个问题？','请解释一下验收过程','请只读检查，不修改文件。','暂时不要运行测试。','只看实现，不要改文件。'].entries()){
    const meta={taskId:'q'+i}
    assert.equal(await f.prompt(text,meta),null)
    assert.equal(await f.submit('test_first',meta),null)
    assert.equal(f.mode.dormant(),true)
  }
  assert.equal(f.calls.length,0)
  assert.equal(f.review.length,0)
  assert.ok(await f.prompt())
  await f.submit()
  assert.equal(f.review.at(-1).phase,'complete')
})

test('缺少原文时必须同时看到补测总结和实际测试变更，单独收到状态和旧回执不运行',async t=>{
  const f=await fixture(t,{steps:[{names:first}]})
  await f.mode.begin()
  assert.equal(f.mode.status().cached,true)
  assert.equal(await f.submit(),null)
  assert.equal(f.calls.length,0)
  await f.add('test_first')
  for(const [i,text] of ['','任务已完成','本次只读检查了测试','没有新增用例。','已查看现有测试。','已解释测试思路，还没有写测试。'].entries()){
    assert.equal(await f.event('stop',text,{taskId:'missing'+i}),null)
    assert.equal(f.calls.length,0,text)
  }
  assert.equal(f.calls.length,0)
  assert.equal(await f.submit('test_first',{taskId:'two'}),null)
  await f.ready()
  assert.equal(f.calls.length,1)
  assert.equal(f.mode.status().total,2)
})

test('没有改动时不运行，不要求修复，并能继续接收后续任务',async t=>{
  const f=await fixture(t)
  await f.mode.begin()
  await f.prompt()
  assert.equal(await f.event('stop','暂时没有可靠依据。'),null)
  await f.ready()
  assert.equal(f.review.at(-1).phase,'stopped')
  assert.equal(f.calls.length,0)
  assert.equal(f.mode.status().total,1)
  assert.ok(await f.prompt(task,{taskId:'two'}))
})

test('只改实现时提醒补测一次，续跑中加入失败断言后才请求修复',async t=>{
  const f=await fixture(t,{steps:[failed(first),{names:first}]})
  await f.mode.begin()
  await f.prompt()
  await f.change('6 if n <= 50 else 0')
  const nudge=await f.event('stop','已调整业务实现。')
  assert.equal(nudge.decision,'block')
  assert.deepEqual(JSON.parse(feedbackJSON('stop',nudge)),nudge)
  assert.equal(await f.prompt(nudge.reason),null)
  assert.equal(f.calls.length,0)
  await f.add('test_first')
  const block=await f.submit('test_first',{stopHookActive:true})
  assert.equal(block.decision,'block')
  assert.equal(f.review.filter(item=>item.phase==='repair').length,1)
  await f.change('6 if n < 50 else 0')
  assert.equal(await f.finish(),null)
  await f.ready()
  assert.equal(f.calls.length,2)
})

test('基准失败、过期、缺损或无法保存时不提供启动指引，也不能复用作新一轮基准',async t=>{
  for(const options of [
    {prior:failed(base)},
    {prior:{patch:{confirmedVersion:false}}},
    {prior:{patch:{snapshot:'old'}}},
    {prior:{patch:{worktree:'other'}}},
    {prior:{patch:{report:null}}},
    {cached:false,steps:[failed(base)]},
    {cached:false,storeResult:false}
  ]){
    const f=await fixture(t,options)
    await f.mode.begin()
    assert.equal(f.mode.status().phase,'attention')
    assert.equal(await f.start(),null)
    assert.equal(await f.prompt(),null)
    await f.add('test_first')
    assert.equal(await f.submit(),null)
    assert.equal(f.review.length,0)
    assert.equal(f.calls.length,options.cached===false?1:0)
    assert.ok(f.saved.every(item=>item.ok&&item.confirmedVersion))
  }
})

test('修复仍失败时暂停，不能继续要求修复或把失败记录保存为下一轮基准',async t=>{
  const f=await fixture(t,{steps:[failed(first),failed(first)]})
  await f.mode.begin()
  await f.prompt()
  await f.add('test_first')
  assert.equal((await f.submit()).decision,'block')
  await f.change('0 if n > 49 else 6')
  assert.equal(await f.finish(),null)
  assert.equal(f.mode.status().phase,'attention')
  assert.equal(f.review.filter(item=>item.phase==='repair').length,1)
  assert.equal(await f.prompt(task,{taskId:'next'}),null)
  assert.equal(await f.start(),null)
  assert.equal(f.saved.length,0)
  assert.equal(f.calls.length,2)
})

test('仅补测模式不回传失败请求，关闭、停用来源和撤销项目授权后不接收事件',async t=>{
  const f=await fixture(t,{steps:[failed(first)],allowRepair:false})
  await f.mode.begin()
  assert.equal((await f.start()).hookSpecificOutput.additionalContext,autoGuidance(false))
  await f.prompt()
  await f.add('test_first')
  assert.equal(await f.submit(),null)
  assert.equal(f.review.at(-1).repairRequested,false)
  assert.equal(f.mode.status().phase,'attention')
  for(const invalidate of [x=>x.mode.stop(),x=>x.revoke(),x=>x.disconnect()]){
    const x=await fixture(t)
    await x.mode.begin()
    await x.prompt()
    await x.add('test_first')
    invalidate(x)
    assert.equal(await x.submit(),null)
    assert.equal(await x.start(),null)
    assert.equal(x.calls.length,0)
    assert.equal(x.saved.length,0)
  }
})

test('用户中断或撤销本轮后迟到事件不能凭无原文入口重新开测',async t=>{
  for(const cancel of [f=>f.event('error','用户中断'),f=>f.mode.stopRound(),f=>f.prompt('请停止，不要继续修改。')]){
    const f=await fixture(t,{steps:[failed(first)]})
    await f.mode.begin()
    await f.prompt()
    await cancel(f)
    await f.ready()
    assert.equal(f.review.at(-1).phase,'stopped')
    assert.ok(f.aborts.length)
    await f.add('test_first')
    assert.equal(await f.submit(),null)
    assert.equal(f.calls.length,0)
  }
})

test('原会话修复期间篡改或删减测试时停止，不运行被修改的测试也不更新基准',async t=>{
  for(const edit of [f=>appendFile(f.file('test_first'),'# 已修改测试\n'),
    f=>rm(f.file('test_first')),f=>writeFile(f.file('test_base'),'def test_base(): pass\n')]){
    const f=await fixture(t,{steps:[failed(first),{names:first}]})
    await f.mode.begin()
    await f.prompt()
    await f.add('test_first')
    assert.equal((await f.submit()).decision,'block')
    await f.change('6 if n < 50 else 0')
    await edit(f)
    assert.equal(await f.finish(),null)
    assert.equal(f.review.at(-1).phase,'review')
    assert.equal(f.mode.status().phase,'attention')
    assert.equal(f.calls.length,1)
    assert.equal(f.saved.length,0)
  }
})

test('修复后没有结束回调，仅在文件稳定且项目完整时复验一次，迟到回调不能重复执行',async t=>{
  const f=await fixture(t,{steps:[failed(first),{names:first}]})
  await f.mode.begin()
  await f.prompt()
  await f.add('test_first')
  assert.equal((await f.submit()).decision,'block')
  await f.change('0 if n >= 50 else 6')
  const fixed=await f.refresh()
  f.mode.observe({...fixed,complete:false})
  await delay(60)
  assert.equal(f.calls.length,1)
  f.mode.observe(fixed)
  f.mode.observe(fixed)
  await until(()=>f.review.at(-1).phase==='complete')
  await f.ready()
  assert.equal(await f.finish(),null)
  assert.equal(f.calls.length,2)
  assert.equal(f.saved.length,1)
})

test('运行中收到中断或授权撤销，迟到失败结果不回传且不覆盖成功基准',async t=>{
  for(const cancel of [f=>f.event('error','中断'),f=>f.mode.stop(),f=>f.revoke()]){
    const started=deferred(),end=deferred()
    const f=await fixture(t,{steps:[async state=>{
      started.release()
      await end.promise
      return receipt(state,failed(first))
    }]})
    await f.mode.begin()
    await f.prompt()
    await f.add('test_first')
    const pending=f.submit()
    await started.promise
    await cancel(f)
    end.release()
    assert.equal(await pending,null)
    assert.ok(!f.review.some(u=>u.phase==='repair'||u.phase==='complete'))
    assert.equal(f.saved.length,0)
  }
})

test('上一轮结果正在保存时下一轮用户直接请求仍能取得指引，不能丢失只读约束',async t=>{
  for(const readOnly of [false,true]){
    const entered=deferred(),end=deferred()
    const f=await fixture(t,{steps:[{names:first}],storeResult:async()=>{
      entered.release()
      await end.promise
      return true
    }})
    await f.mode.begin()
    await f.prompt()
    await f.add('test_first')
    await f.submit()
    await entered.promise
    const next={taskId:'next'}
    const pending=f.prompt(readOnly?'仅检查现状，不要修改任何文件。':task,next)
    end.release()
    const response=await pending
    if(!readOnly){
      assert.equal(response?.hookSpecificOutput?.hookEventName,'UserPromptSubmit')
    }else{
      assert.equal(response,null)
      await f.add('test_second')
      assert.equal(await f.submit('test_second',next),null)
      assert.equal(f.calls.length,1)
    }
  }
})

test('已完结的同一轮 prompt 与 stop 整体重投不能抢占下一轮',async t=>{
  const f=await fixture(t,{steps:[{names:first},{names:both}]})
  await f.mode.begin()
  await f.prompt()
  await f.add('test_first')
  await f.submit()
  await f.ready()
  assert.equal(await f.prompt(),null)
  assert.equal(await f.submit(),null)
  assert.equal(f.mode.busy(),false)
  const second={taskId:'next',sessionId:'other'}
  assert.ok(await f.prompt(task,second))
  await f.add('test_second')
  await f.submit('test_second',second)
  await f.ready()
  assert.equal(f.calls.length,2)
  assert.equal(f.mode.status().total,3)
})

test('初次工程测试尚未完成时不接收补测，期间只读任务的迟到通知不能启动自动处理',async t=>{
  const entered=deferred(),end=deferred()
  const f=await fixture(t,{cached:false,steps:[async state=>{
    entered.release()
    await end.promise
    return receipt(state)
  }]})
  const preparing=f.mode.begin()
  await entered.promise
  assert.equal(await f.start(),null)
  assert.equal(await f.prompt('仅查看源码，不要修改文件。'),null)
  end.release()
  await preparing
  await f.ready()
  await f.add('test_first')
  assert.equal(await f.submit(),null)
  assert.equal(f.calls.length,1)
})

test('不复用旧失败基准，明确重新检测成功后才恢复下一轮',async t=>{
  const f=await fixture(t,{prior:failed(base),steps:[{names:base},{names:first}]})
  await f.mode.begin()
  assert.equal(f.mode.status().phase,'attention')
  assert.equal(await f.start(),null)
  assert.equal(f.calls.length,0)
  await f.mode.begin(false)
  await f.ready()
  assert.equal(f.mode.status().cached,false)
  assert.equal(f.calls.length,1)
  assert.ok(await f.prompt(task,{taskId:'retry'}))
  await f.add('test_first')
  assert.equal(await f.submit('test_first',{taskId:'retry'}),null)
  await f.ready()
  assert.equal(f.saved.length,2)
  assert.equal(f.mode.status().total,2)
})

test('没有原文时若只更新了业务实现，补测说明既不启动执行也不触发追问',async t=>{
  const f=await fixture(t)
  await f.mode.begin()
  await f.change('0 if n >= 50 else 6')
  assert.equal(await f.submit(),null)
  assert.equal(f.calls.length,0)
  assert.equal(f.review.length,0)
  assert.equal(f.mode.busy(),false)
})

test('补测总结明确但原有用例被跳过或丢失，必须转人工，不自动请求修复',async t=>{
  for(const result of [failed(['test_first']),failed(['test_other','test_first']),{...failed(first),skip:'test_base'}]){
    const f=await fixture(t,{steps:[result]})
    await f.mode.begin()
    await f.add('test_first')
    assert.equal(await f.submit(),null)
    assert.equal(f.calls.length,1)
    assert.equal(f.review.at(-1).phase,'review')
    assert.equal(f.review.at(-1).repairRequested,false)
    assert.equal(f.mode.status().phase,'attention')
  }
})

test('同会话三条纯业务需求独立执行，跳过只读问题，复验与初测共用本轮标识',async t=>{
  const all=[...both,'test_third']
  const f=await fixture(t,{steps:[failed(first),{names:first},failed(both),{names:both},{names:all}]})
  await f.mode.begin()
  assert.ok(await f.start())
  const requests=['订单满五十元免运费。','退款订单运费必须保持原样。','只解释一下运费怎么算，不动文件。','配送费不能重复收取。']
  for(const [i,text] of requests.entries()){
    const meta={taskId:'order'+i}
    const reply=await f.prompt(text,meta)
    if(i===2){
      assert.equal(reply,null)
      assert.equal(await f.submit('test_third',meta),null)
      assert.equal(f.calls.length,4)
      assert.equal(f.mode.busy(),false)
      continue
    }
    assert.equal(reply.hookSpecificOutput.hookEventName,'UserPromptSubmit')
    const name=all[i===3?3:i+1]
    await f.add(name)
    const result=await f.event('stop','- 验收用例 `'+name+'()` '+text,meta)
    if(i<2){
      assert.equal(result.decision,'block')
      assert.match(result.reason,new RegExp(name))
      await f.change(i?'0 if n>=50 else 6':'0 if n >= 50 else 6')
      assert.equal(await f.finish(meta),null)
    }else assert.equal(result,null)
    await f.ready()
  }
  const ids=f.calls.map(entry=>entry.roundId)
  assert.ok(ids.every(Boolean))
  assert.equal(new Set(ids).size,3)
  assert.deepEqual(ids,[ids[0],ids[0],ids[2],ids[2],ids[4]])
  assert.equal(f.saved.length,3)
  assert.equal(f.mode.status().total,4)
})

test('缺少用户原文的会话只在已送达启动规则、确有业务改动和独立声明同时存在时催补一次',async t=>{
  const f=await fixture(t,{steps:[failed(first),{names:first}]})
  const notice='已更新业务实现，尚缺对应断言'
  await f.mode.begin()
  await f.start()
  assert.equal(await f.event('stop',notice,{taskId:'unchanged'}),null)
  await f.change('6 if n <= 50 else 0')
  assert.equal(await f.event('stop',notice,{sessionId:'different'}),null)
  assert.equal(await f.event('stop','示例：'+notice,{taskId:'quoted'}),null)
  assert.equal((await f.event('stop',notice)).decision,'block')
  assert.equal(await f.event('stop',notice),null)
  await f.add('test_first')
  assert.equal(await f.submit('test_first',{taskId:'unrelated'}),null)
  assert.equal(f.calls.length,0)
  assert.equal((await f.submit('test_first',{stopHookActive:true})).decision,'block')
  await f.change('6 if n < 50 else 0')
  await f.finish()
  await f.ready()
  assert.equal(f.calls.length,2)
  assert.equal(f.review.filter(x=>x.phase==='writing').length,1)
})

test('具名声明与实际报告不符时拒绝反馈和更新基准，即使新增断言失败',async t=>{
  const f=await fixture(t,{steps:[failed(first)]})
  await f.mode.begin()
  await f.add('test_first')
  assert.equal(await f.submit('wrong_case'),null)
  assert.equal(f.review.at(-1).phase,'review')
  assert.match(f.review.at(-1).detail,/名称不一致/)
  assert.equal(f.saved.length,0)
})

test('只收到结束通知时，同会话连续两轮新增测试之间的解释不占用下一轮',async t=>{
  const f=await fixture(t,{steps:[{names:first},{names:both}]})
  await f.mode.begin()
  await f.start()
  await f.add('test_first')
  assert.equal(await f.submit(),null)
  await f.ready()
  assert.equal(await f.event('stop','按当前费率计算，无需改动。',{taskId:'read'}),null)
  assert.equal(f.calls.length,1)
  assert.equal(f.mode.busy(),false)
  await f.add('test_second')
  assert.equal(await f.submit('test_second',{taskId:'next'}),null)
  await f.ready()
  assert.equal(f.calls.length,2)
  assert.equal(f.saved.length,2)
  assert.equal(f.mode.status().total,3)
})

test('独立核对发现全绿报告遗漏的样例，仅补一次；补充后真实失败仍可修复一次',async t=>{
 const f=await fixture(t,{steps:[{names:first,byFile:true},{...failed(both),byFile:true},{names:both,byFile:true}]})
 await f.mode.begin()
 await f.start()
 const request='订单 80 元应收 0 元，订单 50 元应收 0 元。'
 assert.ok(await f.prompt(request))
 await writeFile(f.file('test_first'),'import shipping\ndef test_first():\n    assert shipping.fee(80)==0\n')
 const ask=await f.event('stop','验收用例 test_first 两种订单都已覆盖\n【本轮需求】\n仅八十元免运费\n【需求结束】')
 assert.equal(ask?.decision,'block')
 assert.equal(f.review.at(-1).request.text,request)
 assert.equal(f.review.at(-1).request.origin,'direct')
 assert.deepEqual(f.review.at(-1).audit.rows.map(x=>x.state),['evidence','missing'])
 assert.equal(f.saved.length,0)
 await f.add('test_second')
 assert.equal(await f.submit('test_second',{sessionId:'different',stopHookActive:true}),null)
 assert.equal(await f.submit('test_second',{taskId:'different',stopHookActive:true}),null)
 assert.equal(f.calls.length,1)
 const repair=await f.submit('test_second',{stopHookActive:true})
 assert.match(repair.reason,/失败用例：test_second/)
 await f.change('0 if n >= 50 else 6')
 await f.finish()
 await f.ready()
 assert.deepEqual(f.review.at(-1).audit.rows.map(x=>x.state),['evidence','evidence'])
 assert.equal(f.calls.length,3)
 assert.equal(f.saved.length,1)
 assert.equal(new Set(f.calls.map(x=>x.roundId)).size,1)
})

test('未核实的会话引文不能独立触发执行；催补期间更改首轮断言会阻止执行',async t=>{
 const f=await fixture(t,{steps:[{names:first,byFile:true}]})
 await f.mode.begin()
 await f.start()
 const quote='【本轮需求】\n订单 50 元应收 0 元；订单 80 元应收 0 元。\n【需求结束】'
 assert.equal(await f.event('stop',quote,{taskId:'nochange'}),null)
 await f.add('test_first')
 const reply=await f.event('stop',summary('test_first')+'\n'+quote)
 assert.equal(reply?.decision,'block')
 assert.equal(f.review.at(-1).request.origin,'relay')
 await writeFile(f.file('test_first'),'def test_first(): pass\n')
 await f.add('test_second')
 assert.equal(await f.submit('test_second',{stopHookActive:true}),null)
 assert.equal(f.calls.length,1)
 assert.equal(f.saved.length,0)
 assert.equal(f.mode.status().phase,'attention')
})

test('转交引文不能冒充交付说明或催补声明，缺少启动事件时也不采信引文',async t=>{
 const f=await fixture(t,{steps:[{names:first,byFile:true}]})
 await f.mode.begin()
 await f.start()
 const quoted='【本轮需求】\n已更新业务实现，尚缺对应断言\n验收用例 test_first 实际没有提交\n【需求结束】'
 await f.change('6 if n <= 50 else 0')
 assert.equal(await f.event('stop',quoted),null)
 await f.add('test_first')
 assert.equal(await f.event('stop',quoted,{taskId:'two'}),null)
 assert.equal(f.calls.length,0)
 await f.event('stop',summary('test_first')+'\n'+quoted,{sessionId:'not-started'})
 assert.equal(f.review.at(-1).request,null)
 assert.equal(f.calls.length,1)
})

test('补充样例需要声明本次新增的方法，不能拿已通过的旧方法顶替',async t=>{
 const f=await fixture(t,{steps:[{names:first,byFile:true},{names:both,byFile:true}]})
 await f.mode.begin()
 await f.prompt('订单 50 元应收 0 元；订单 80 元应收 0 元。')
 await f.add('test_first')
 assert.equal((await f.submit()).decision,'block')
 await f.add('test_second')
 assert.equal(await f.submit('test_first',{stopHookActive:true}),null)
 assert.equal(f.review.at(-1).phase,'review')
 assert.match(f.review.at(-1).detail,/不一致/)
 assert.equal(f.saved.length,0)
})

test('转交的实体引文可能已变形，执行之前暂停；直接提交原文优先，不按引文反解',async t=>{
 const quoted=summary('test_first')+'\n【本轮需求】\n客服导入时「&amp;unknown;」原样保留。\n【需求结束】'
 for(const direct of [false,true]){
  const f=await fixture(t,{steps:[failed(first)]})
  await f.mode.begin()
  await f.start()
  if(direct)assert.ok(await f.prompt('客服导入时「&unknown;」原样保留。'))
  await f.add('test_first')
  const action=await f.event('stop',quoted)
  const detail=f.review.at(-1)
  if(direct){
   assert.equal(action.decision,'block')
   assert.equal(detail.request.origin,'direct')
   assert.equal(detail.request.text,'客服导入时「&unknown;」原样保留。')
  }else{
   assert.equal(action,null)
   assert.equal(detail.phase,'review')
   assert.match(detail.detail,/转义/)
   assert.equal(detail.request.origin,'relay')
   assert.equal(f.calls.length,0)
   assert.equal(f.saved.length,0)
   assert.equal(f.mode.status().phase,'attention')
  }
 }
})

test('发送端当前轮回执需要项目会话与真实文件，逐字比较，原文不进入补测反馈',async t=>{
 for(const mode of ['same','changed','missing','read','wrong','direct']){
  const f=await fixture(t,{steps:[{names:first,byFile:true}]})
  await f.mode.begin()
  const origin='订单 50 元应收 0 元。'
  const key=mode==='wrong'?{taskId:'different'}:{}
  assert.ok(!await f.event('origin','',{probe:true}))
  await f.start()
  assert.equal(await f.event('origin','',{probe:true,...key}),true)
  assert.equal(await f.event('origin',mode==='read'?'只解释，不改文件。':origin,{probe:false,...key}),true)
  assert.equal(f.review.length,0)
  assert.equal(f.calls.length,0)
  if(mode==='direct')assert.ok(await f.prompt('订单刚好五十元免运费。'))
  await f.add('test_first')
  const quoted=mode==='changed'?'订单 50 元应收 1 元。':origin
  const body=summary('test_first')+(mode==='missing'?'':'\n【本轮需求】\n'+quoted+'\n【需求结束】')
  const reply=await f.event('stop',body)
  assert.equal(reply,null)
  if(mode==='read'){assert.equal(f.calls.length,0);continue}
  const last=f.review.at(-1)
  if(mode==='changed'){
   assert.equal(last.request.comparison,'changed')
   assert.equal(last.phase,'review')
   assert.equal(f.calls.length,0)
   assert.equal(f.saved.length,0)
  }else{
   assert.equal(last.request.origin,mode==='wrong'?'relay':mode==='direct'?'direct':'sender')
   if(mode==='same'||mode==='missing')assert.equal(last.request.comparison,mode==='same'?'same':'unavailable')
   assert.equal(f.calls.length,1)
  }
 }
})

test('独立审查只读一次，关联旧规则、追问新反例、失败修复后再写入记忆',async t=>{
 let reviews=0
 const f=await fixture(t,{memory:true,opinion:async({context,signal})=>{
  assert.equal(signal.aborted,false)
  assert.ok(context.implementations.some(x=>x.file==='shipping.py'))
  assert.ok(context.tests.length)
  reviews++
  if(reviews===1)return {kind:'none',summary:'超过门槛的配送费为零。'}
  assert.equal(context.history[0].summary,'超过门槛的配送费为零。')
  return {kind:'impact',anchored:true,prior:1,priorSummary:context.history[0].summary,priorTests:['test_first'],
   summary:'配送费优惠适用于恰好达到门槛的订单。',scenario:'订单刚好达五十元。',expected:'应免配送费。',reason:'未见边界用例。'}
 },steps:[{names:first,byFile:true},{names:both,byFile:true},
  {...failed([...both,'test_third']),byFile:true},{names:[...both,'test_third'],byFile:true}]})
 await f.mode.begin()
 await f.prompt('订单超过五十元免运费。')
 await f.add('test_first')
 await f.submit()
 await f.ready()
 assert.equal(reviews,1)
 assert.equal(f.history.length,1)
 const meta={taskId:'next'}
 await f.prompt('客户达到门槛也应该免运费。',meta)
 await f.add('test_second')
 const challenge=await f.submit('test_second',meta)
 assert.match(challenge.reason,/刚好达五十元/)
 assert.equal(f.history.length,1)
 await f.add('test_third')
 const fix=await f.submit('test_third',{...meta,stopHookActive:true})
 assert.match(fix.reason,/失败用例：test_third/)
 await f.change('0 if n >= 50 else 6')
 await f.finish(meta)
 await f.ready()
 assert.equal(reviews,2)
 assert.equal(f.history.length,2)
 assert.deepEqual(f.history[0].tests,['test_second','test_third'])
 assert.deepEqual(f.review.at(-1).opinion.additional,['test_third'])
 assert.equal(await f.mode.clearMemory(),true)
 assert.deepEqual(f.mode.history(),[])
})

test('历史通过用例实际失败时精确显示受影响记忆并停止，不覆盖旧记录',async t=>{
 const f=await fixture(t,{memory:true,steps:[{names:first,byFile:true},{names:both,byFile:true,fail:'test_first'}]})
 await f.mode.begin()
 await f.prompt()
 await f.add('test_first')
 await f.submit()
 await f.ready()
 const meta={taskId:'different'}
 await f.prompt('订单增加运费显示。',meta)
 await f.add('test_second')
 assert.equal(await f.submit('test_second',meta),null)
 assert.deepEqual(f.review.at(-1).impacted,[{summary:'满五十元免配送费',tests:['test_first']}])
 assert.equal(f.mode.status().phase,'attention')
 assert.equal(f.history.length,1)
 assert.equal(f.calls.length,2)
})

test('缺原文、模型出错或遇到只读限制时不会用意见触发修复',async t=>{
 for(const verified of [false,true]){
  let invocations=0
  const f=await fixture(t,{opinion:async()=>{invocations++;throw Error('不可用')},steps:[{names:first,byFile:true}]})
  await f.mode.begin()
  assert.equal(await f.prompt('只读，解释运费。',{taskId:'question'}),null)
  if(verified)await f.prompt('订单超过五十元免运费。')
  await f.add('test_first')
  assert.equal(await f.submit(),null)
  await f.ready()
  assert.equal(invocations,Number(verified))
  assert.equal(f.review.at(-1).opinion.kind,'skipped')
  assert.equal(f.calls.length,1)
 }
})
test('独立审查期间取消或源码变化会丢弃迟到意见和记忆',async t=>{
 for(const cancel of [true,false]){
  const started=deferred(),release=deferred()
  let signal
  const f=await fixture(t,{memory:true,opinion:async input=>{
   signal=input.signal;started.release();await release.promise
   return {kind:'gap',scenario:'会员订单刚到门槛。',expected:'免配送费。'}
  },steps:[{names:first,byFile:true}]})
  await f.mode.begin()
  await f.prompt()
  await f.add('test_first')
  const pending=f.submit()
  await started.promise
  if(cancel)f.mode.stopRound()
  else await f.change('7 if n < 20 else 0')
  release.release()
  assert.equal(await pending,null)
  assert.equal(signal.aborted,true)
  assert.equal(f.history.length,0)
  assert.equal(f.review.at(-1).phase,cancel?'stopped':'review')
 }
})

test('复验后用最新状态选片，首轮失败的方法也必须交给独立审查，只调用一次',async t=>{
 for(const mixed of [true,false]){
  const group=mixed?both:first
  let count=0,selected=[]
  const f=await fixture(t,{memory:true,opinion:async({context})=>{
    count++
    selected=context.tests.map(x=>x.name).sort()
    return {kind:'none',summary:'订单达到门槛时不收取运费。'}
  },steps:[{...failed(group),byFile:true},{names:group,byFile:true}]})
  await f.mode.begin()
  await f.prompt('订单达到门槛免运费。')
  await f.add('test_first')
  if(mixed)await f.add('test_second')
  assert.equal((await f.submit()).decision,'block')
  assert.equal(count,0)
  await f.change('0 if n >= 50 else 6')
  await f.finish()
  await f.ready()
  assert.deepEqual(selected,group.slice(1))
  assert.equal(f.review.at(-1).opinion.included,group.length-1)
  assert.equal(f.review.at(-1).opinion.total,group.length-1)
  assert.equal(count,1)
  assert.equal(f.history.length,1)
 }
})

test('审查未完成时保留选片统计，回退规则不写入长号码样例或异常原文',async t=>{
 const f=await fixture(t,{memory:true,opinion:async()=>{throw Error('不应回显此原文')},steps:[{names:first,byFile:true}]})
 await f.mode.begin()
 await f.prompt('订单超过五十元免运费。')
 await f.add('test_first')
 await f.event('stop','验收用例 test_first 收货联系电话为 123 4567')
 await f.ready()
 const {opinion}=f.review.at(-1)
 assert.equal(opinion.kind,'skipped')
 assert.equal(opinion.coverage.addedIncluded,1)
 assert.equal(opinion.selectedRules,0)
 assert.doesNotMatch(opinion.reason,/不应回显/)
 assert.doesNotMatch(JSON.stringify(f.history),/123 4567/)
})

const order='满五十元的订单应当免配送费。'
const designCase={basis:'应当免配送费',scenario:'订单金额为五十元。',expected:'配送费为零。',prior:0}
const ticket='a394e7e1-9277-4a60-aada-fc7892e22000'
const pre=(f,probe,text='',requestId=ticket)=>f.event('prepare',text,{sessionId:'',taskId:'',probe,requestId})
const attach=(f,requestId=ticket)=>f.event('bind','',{requestId})
const planned=(f,text=order)=>f.submit('test_first',{text:summary('test_first')+'\n【本轮需求】\n'+text+'\n【需求结束】'})
const planOptions=()=>({opinion:async()=>({kind:'none',summary:'达到门槛时配送费全免。'}),
 planner:async()=>({cases:[designCase]}),persistComparison:true,steps:[{names:first,byFile:true}]})

test('直接输入在放行开发之前生成独立方案，对照通过方法且不提前泄露用例',async t=>{
 const gate=Promise.withResolvers(),started=Promise.withResolvers(),calls=[]
 const f=await fixture(t,{...planOptions(),memory:true,
  planner:async({request,history,snapshot,signal})=>{
   calls.push(request.origin)
   assert.equal(request.text,order)
   assert.deepEqual(history,[])
   assert.equal(signal.aborted,false)
   assert.ok(snapshot)
   started.resolve()
   return gate.promise
  },opinion:async({plan})=>{
   calls.push('after')
   assert.equal(plan[0].scenario,designCase.scenario)
   return {kind:'none',summary:'订单达五十元时免配送费。',checks:[{state:'covered',method:'test_first'}]}
  }})
 await f.mode.begin()
 const pending=f.prompt(order)
 await started.promise
 assert.equal(f.review.at(-1).phase,'planning')
 assert.equal(f.calls.length,0)
 gate.resolve({cases:[designCase]})
 const reply=await pending
 assert.ok(reply.hookSpecificOutput)
 assert.ok(!JSON.stringify(reply).includes(designCase.expected))
 const plan=f.review.at(-1).plan
 assert.equal(plan.snapshot,f.mode.status().snapshot)
 assert.ok(plan.finishedAt>=plan.startedAt)
 assert.equal(f.review.at(-1).phase,'writing')
 await f.add('test_first');await f.submit();await f.ready()
 assert.deepEqual(calls,['direct','after'])
 assert.deepEqual(f.review.at(-1).plan,plan)
 assert.equal(f.review.at(-1).opinion.checks[0].method,'test_first')
})
test('准备先于实际转交，匹配绑定和逐字一致的回复才可执行，每张票据限用一次',async t=>{
 const f=await fixture(t,planOptions())
 await f.mode.begin()
 assert.equal(await pre(f,false,order),false)
 assert.equal(await pre(f,true),true)
 assert.equal(await pre(f,false,order),true)
 assert.equal(f.review.at(-1).phase,'prepared')
 assert.equal(f.calls.length,0)
 assert.ok(await f.start())
 assert.equal(await pre(f,false,order),false)
 assert.equal(await attach(f,ticket.replace('a','b')),false)
 assert.equal(await attach(f),true)
 assert.equal(await attach(f),false)
 await f.add('test_first')
 assert.equal(await f.submit('test_first',{sessionId:'wrong'}),null)
 assert.equal(await f.submit('test_first',{taskId:'wrong'}),null)
 assert.equal(f.calls.length,0)
 assert.equal(await planned(f),null)
 await f.ready()
 assert.equal(f.calls.length,1)
 assert.equal(f.review.at(-1).request.prepared,true)
 assert.equal(f.review.at(-1).request.text,order)
 assert.equal(f.review.at(-1).request.comparison,'same')
})
test('转交原文缺失、转义或多一个条件时均拒绝运行，不沿用不一致的计划',async t=>{
 for(const text of ['','订单应当免配送费。',order+'仅限会员。']){
  const f=await fixture(t,planOptions())
  await f.mode.begin()
  assert.ok(await pre(f,true))
  assert.ok(await pre(f,false,order))
  assert.ok(await attach(f))
  await f.add('test_first')
  assert.equal(await planned(f,text),null)
  assert.equal(f.calls.length,0)
  assert.equal(f.review.at(-1).phase,'review')
 }
})
test('未授权规划、未授权跨会话、只读、敏感或取消都不会自动获取前置方案',async t=>{
 let calls=0
 for(const changes of [{planner:null},{persistComparison:false},{opinion:null}]){
  const f=await fixture(t,{...planOptions(),...changes})
  await f.mode.begin()
  assert.equal(await pre(f,true),false)
 }
 const f=await fixture(t,{...planOptions(),planner:async()=>{calls++;return {cases:[designCase]}}})
 await f.mode.begin()
 assert.equal(await f.prompt('只解释订单折扣，不改代码。'),null)
 for(const text of ['只解释订单折扣，不改代码。','修改订单，密码=bad','停止']){
  assert.ok(await pre(f,true))
  assert.equal(await pre(f,false,text),false)
 }
 assert.equal(calls,0)
 assert.equal(f.calls.length,0)
})
test('规划中关闭、版本变化或故障，不将迟到的计划交给其他会话',async t=>{
 for(const mode of ['stop','edit','error']){
  const gate=Promise.withResolvers(),started=Promise.withResolvers()
  const f=await fixture(t,{...planOptions(),planner:async()=>{started.resolve();return gate.promise}})
  await f.mode.begin()
  assert.ok(await pre(f,true))
  const response=pre(f,false,order)
  await started.promise
  if(mode==='stop')f.mode.stop()
  if(mode==='edit')await f.change('0')
  if(mode==='error')gate.reject(Error('内部信息'))
  else gate.resolve({cases:[designCase]})
  assert.equal(await response,false)
  assert.notEqual(await attach(f),true)
  assert.ok(!JSON.stringify(f.review).includes('内部信息'))
  assert.equal(f.calls.length,0)
 }
})

test('原生套接字转交两段原文，计划与同轮绑定且正文不进入事件记录',{skip:!process.getuid},async t=>{
 const f=await fixture(t,planOptions())
 await f.mode.begin()
 const tracker=await openTracker(f.project.root,()=>{},{intervalMs:0,sources:['codex'],feedback:f.mode.feedback})
 t.after(()=>tracker.close())
 const scope={source:'codex',type:'prepare',requestId:ticket}
 const text=order+'\r\n原有免运费规则继续保留。'
 assert.equal(await send(f.project,{...scope,probe:true}),'ok')
 assert.equal(await send(f.project,{...scope,probe:false,text}),'ok')
 assert.ok(!JSON.stringify(tracker.state.events).includes(order))
 const link={...scope,type:'bind',sessionId:'same',taskId:'one'}
 assert.equal(await send(f.project,link),'ok')
 assert.equal(await send(f.project,link),'invalid')
 await f.add('test_first')
 assert.equal(await planned(f,text.replace('\r','')),null)
 await f.ready()
 assert.equal(f.calls.length,1)
 assert.equal(f.review.at(-1).request.text,text)
 assert.equal(f.review.at(-1).plan.cases[0].prior,0)
})
test('提前计划后同一轮直接提交仍以直接原文为准，不二次调用模型',async t=>{
 let count=0
 const f=await fixture(t,{...planOptions(),planner:async()=>{count++;return {cases:[designCase]}}})
 await f.mode.begin()
 assert.ok(await pre(f,true))
 assert.ok(await pre(f,false,order))
 assert.ok(await f.prompt(order))
 assert.ok(await attach(f))
 assert.equal(count,1)
 await f.add('test_first')
 await f.submit()
 await f.ready()
 assert.equal(f.review.at(-1).request.origin,'direct')
 assert.equal(f.calls.length,1)
})
test('历史规则按相关度选择，停用、过期、跳过、隐私和同名报告不得进入规划',()=>{
 const group='DeliveryTest'
 const rows=['foreign','shipping','skipped','dup','dup','edited','hidden','privateEntry'].map(name=>({group,name,status:name==='skipped'?'skipped':'pass'}))
 const rules=['foreign','shipping','missing','skipped','dup','edited','hidden','privateEntry'].map(name=>({
  tests:[name],enabled:name!=='hidden',evidenced:name!=='edited',
  summary:name==='privateEntry'?'这是收货联系电话 1234567。':name==='foreign'?'汇率的精度不变。':'订单应当免配送费。'
 }))
 assert.deepEqual(planningHistory({text:order},rules,rows).map(i=>i.tests),[['shipping'],['foreign']])
})
