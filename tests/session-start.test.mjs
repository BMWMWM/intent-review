import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createRequire} from 'node:module'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {fromHook} from '../tracker/cli.mjs'
import {openTracker} from '../tracker/index.mjs'
import {feedbackJSON,feedbackLimits,send} from '../tracker/bridge.mjs'
import {projectRoot} from '../tracker/project.mjs'
import {setup} from '../tracker/setup.mjs'
import {preview,apply,remove} from '../tracker/integration.mjs'

const cli=new URL('../tracker/cli.mjs',import.meta.url)
const index=new URL('../tracker/index.mjs',import.meta.url)
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'"
const command=[process.execPath,fileURLToPath(cli)].map(quote).join(' ')
const execute=promisify(execFile)
const unix={skip:!process.getuid}
const guidance={hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:'本项目已启用本机协作。请按本轮授权核对。'}}
async function fixture(t){
  const base=await mkdtemp(join(tmpdir(),'review-session-'))
  t.after(()=>rm(base,{force:true,recursive:true}))
  const root=join(base,"项目 ' 甲")
  await mkdir(root)
  const project=await projectRoot(root)
  const input={hook_event_name:'SessionStart',cwd:root,session_id:'synthetic',source:'startup'}
  const config=join(root,'.codex','hooks.json')
  const hooks=JSON.parse(setup('codex',root,command,5)).hooks
  const invoke=async (data=input)=>{
    const entry=hooks[data.hook_event_name][0].hooks[0]
    const child=execute('/bin/sh',['-c',entry.command],{cwd:root,timeout:entry.timeout*1000})
    child.child.stdin.on('error',()=>{})
    child.child.stdin.end(JSON.stringify(data))
    const {stdout,stderr}=await child
    assert.equal(stderr,'')
    assert.equal(stdout,JSON.stringify(JSON.parse(stdout))+'\n')
    return JSON.parse(stdout)
  }
  return {base,root,project,input,config,hooks,invoke}
}

test('Codex 主会话接受官方来源，无需轮次，不读取对话路径或正文',async t=>{
  const {project,input}=await fixture(t)
  for(const source of ['startup','resume','clear','compact','fork']){
    const data={...input,source,prompt:'不应读取',turn_id:'不用',last_assistant_message:'不用',transcript_path:'不应读取.jsonl'}
    assert.deepEqual(fromHook(project,'codex',data),{source:'codex',type:'session',sessionId:input.session_id,sessionSource:source,taskId:'',text:''})
    for(const other of ['claude','cursor','qwen'])assert.equal(fromHook(project,other,data),undefined)
  }
  for(const change of [{cwd:join(project.root,'子目录')},{cwd:'相对目录'},{session_id:null},{session_id:' '},
    {session_id:123},{session_id:'拒绝/路径'},{agent_id:'child'},{subagent_id:'child'},{agent_type:'worker'},
    {source:'cloud'},{source:'subagent'},{source:null},{source:'resume '}]) {
    assert.equal(fromHook(project,'codex',{...input,...change}),undefined)
  }
  assert.deepEqual(JSON.parse(feedbackJSON('session',guidance)),guidance)
  for(const other of [{decision:'block',reason:'不应执行'},{...guidance,continue:false},
    {hookSpecificOutput:{...guidance.hookSpecificOutput,hookEventName:'UserPromptSubmit'}}]){
    assert.equal(feedbackJSON('session',other),'{}')
  }
  assert.equal(feedbackJSON('prompt',guidance),'{}')
})

test('Codex 冷启动可等待项目恢复，提示和会话响应超过旧版内部时限仍送达',unix,async t=>{
  const {root,input,invoke}=await fixture(t)
  assert.deepEqual(feedbackLimits('codex','session'),{callback:8500,socket:9000,client:9500})
  assert.deepEqual(feedbackLimits('codex','prompt'),{callback:90000,socket:92000,client:94000})
  assert.deepEqual(feedbackLimits('codex','stop'),{callback:311000,socket:315000,client:320000})
  assert.deepEqual(feedbackLimits('claude','prompt'),{callback:2400,socket:2600,client:2900})
  const prompt={hookSpecificOutput:{...guidance.hookSpecificOutput,hookEventName:'UserPromptSubmit'}}
  const tracker=await openTracker(root,()=>{},{sources:['codex'],intervalMs:0,feedback:async e=>{
    await new Promise(resolve=>setTimeout(resolve,3200))
    return e.type==='session'?guidance:prompt
  }})
  t.after(()=>tracker.close())
  const replies=await Promise.all([invoke(),invoke({...input,hook_event_name:'UserPromptSubmit',turn_id:'t',prompt:'核对边界'})])
  assert.deepEqual(replies,[guidance,prompt])
  assert.deepEqual(tracker.state.events.map(e=>e.type),['prompt'])
})

test('会话启动只调用本机反馈，不进事件列表、不触发扫描，停用、离线或缺少授权均放行',unix,async t=>{
  const {root,input,invoke,project}=await fixture(t)
  assert.deepEqual(await invoke(),{})
  const events=[]
  let updates=0
  const tracker=await openTracker(root,()=>{updates++},{sources:['codex','claude'],intervalMs:0,
    feedback:e=>{events.push(e);return guidance}})
  t.after(()=>tracker.close())
  const initialUpdates=updates
  assert.deepEqual(await invoke({...input,source:'resume',transcript_path:'/禁止读取.jsonl',prompt:'不传递'}),guidance)
  assert.deepEqual(await invoke({...input,source:'invalid'}),{})
  assert.equal(await send(project,{source:'claude',type:'session',sessionId:'s',sessionSource:'startup'}),'invalid')
  assert.equal(await send(project,{source:'codex',type:'session',sessionId:'s',sessionSource:'unknown'}),'invalid')
  assert.equal(await send(project,{source:'codex',type:'session',sessionId:'',sessionSource:'startup'}),'invalid')
  assert.equal(events.length,1)
  assert.ok(Object.isFrozen(events[0]))
  assert.equal(events[0].sessionSource,'resume')
  assert.equal(events[0].worktree,project.worktree)
  assert.equal(events[0].taskId,'')
  assert.equal(events[0].text,'')
  assert.doesNotMatch(JSON.stringify(events),/禁止读取|不传递/)
  assert.equal(updates,initialUpdates)
  assert.deepEqual(tracker.state.events,[])
  await tracker.setSources(['claude'])
  assert.deepEqual(await invoke(),{})
  assert.equal(events.length,1)
  tracker.close()
  const normal=await openTracker(root,()=>{},{sources:['codex'],intervalMs:0})
  t.after(()=>normal.close())
  assert.deepEqual(await invoke(),{})
  assert.deepEqual((await normal.refresh()).events,[])
})

test('仅显式同意时从普通接入增加会话通知，两项同步命令仅调整超时，撤销保留原设置',unix,async t=>{
  const {base,root,project,config,hooks}=await fixture(t)
  const require=createRequire(import.meta.url)
  t.mock.method(require('../desktop/detect.cjs'),'detect',async()=>({}))
  const {connector,remembered}=await import('../desktop/connections.mjs')
  const tree=project.worktree,userData=join(base,'profile')
  const original={hooks:{SessionStart:[{hooks:[{type:'command',command:'保留原设置'}]}]}}
  await mkdir(join(root,'.codex'))
  await writeFile(config,JSON.stringify(original))
  let sources=[],consent=true
  const dialogs=[]
  const ctx={root,tree,tracker:{state:{listening:true}},paused:false,sources:()=>sources,set:async list=>{sources=list}}
  const links=connector({context:()=>ctx,command,userData,confirm:async d=>{dialogs.push(d);return consent}})
  const info=async()=> (await links.list(tree)).values.find(v=>v.source==='codex')
  const change=async (extra={})=>links.change({tree,source:'codex',action:'enable',revision:(await info()).revision,...extra})
  assert.equal((await change()).ok,true)
  const before=await readFile(config,'utf8')
  const ordinary=JSON.parse(before).hooks
  assert.deepEqual(ordinary.SessionStart,original.hooks.SessionStart)
  assert.equal((await info()).sessionReady,false)
  assert.equal((await info()).feedbackReady,true)
  assert.deepEqual(await remembered(root,tree,command,userData),['codex'])
  consent=false
  assert.equal((await change({sessionStart:true})).cancel,true)
  assert.match(dialogs.at(-1).detail,/会话启动/)
  assert.equal(await readFile(config,'utf8'),before)
  consent=true
  assert.equal((await change({sessionStart:true})).ok,true)
  const after=await readFile(config,'utf8'),upgraded=JSON.parse(after).hooks
  assert.deepEqual(upgraded.SessionStart,[...original.hooks.SessionStart,...hooks.SessionStart])
  assert.equal(hooks.SessionStart[0].hooks[0].timeout,12)
  assert.equal(hooks.SessionStart[0].hooks[0].async,false)
  for(const [event,oldTimeout,newTimeout] of [['UserPromptSubmit',4,12],['Stop',155,330]]){
    const old=ordinary[event][0].hooks[0]
    assert.equal(old.timeout,oldTimeout)
    assert.deepEqual(upgraded[event][0].hooks[0],{...old,timeout:newTimeout})
  }
  assert.deepEqual(ordinary.Interrupt,upgraded.Interrupt)
  assert.equal((await info()).sessionReady,true)
  assert.equal((await change()).ok,true)
  assert.equal(await readFile(config,'utf8'),after)
  assert.equal((await change({action:'disable'})).ok,true)
  assert.deepEqual(await remembered(root,tree,command,userData),[])
  assert.equal(await readFile(config,'utf8'),after)
  assert.equal((await change({action:'remove'})).ok,true)
  assert.deepEqual(JSON.parse(await readFile(config,'utf8')),original)
})

test('手工接入不认领，旧版手动命令或已修改的会话项不得自动覆盖',unix,async t=>{
  const {root,config}=await fixture(t)
  await mkdir(join(root,'.codex'))
  const options={sessionStart:true}
  for(const version of [4,5]){
    const text=setup('codex',root,command,version)
    await writeFile(config,text)
    const current=await preview(root,'codex',command)
    assert.equal(current.state,'ready')
    assert.equal(current.sessionReady,version===5)
    assert.equal(current.managed,false)
    const requested=await preview(root,'codex',command,null,options)
    if(version===4){
      assert.equal(requested.state,'conflict')
      await assert.rejects(apply(root,'codex',command,current.revision,null,options))
    }else assert.equal(await apply(root,'codex',command,current.revision,null,options),null)
    assert.equal(await readFile(config,'utf8'),text)
  }
  await rm(config)
  const current=await preview(root,'codex',command,null,options)
  const receipt=await apply(root,'codex',command,current.revision,null,options)
  const modified=JSON.parse(await readFile(config,'utf8'))
  modified.hooks.SessionStart[0].hooks[0].command+=' # 手工修改'
  await writeFile(config,JSON.stringify(modified))
  assert.equal((await preview(root,'codex',command,receipt)).state,'conflict')
  await assert.rejects(remove(root,'codex',receipt,current.revision))
  assert.deepEqual(JSON.parse(await readFile(config,'utf8')),modified)
})

// Run the real stdin gate in a disposable process. Keeping stdin open for
// denied calls proves that the CLI exits without waiting on prompt bytes.
async function attempt(root,data,mode='allow',source='codex'){
  const helper=`import {runCli} from `+JSON.stringify(cli.href)+`
    import {openTracker} from `+JSON.stringify(index.href)+`
    const [root,mode,source]=process.argv.slice(1)
    const order=[],seen=[]
    let tracker
    const options={
      canWake:async project=>{
        order.push('check')
        return mode!=='deny'&&project.original===root
      },
      wake:async(project,event)=>{
        order.push('wake')
        if(mode==='throw')throw Error('不能输出')
        if(mode==='decline'||!Object.isFrozen(event))return false
        if(mode!=='missing')tracker=await openTracker(root,()=>{},{intervalMs:0,
          sources:mode==='off'?['claude']:['codex'],feedback:e=>{seen.push(e);return null}})
        return true
      }
    }
    const result=await runCli(['hook','--source',source,'--project',root],options)
    const state=await tracker?.refresh()
    tracker?.close()
    console.log(JSON.stringify({order,seen:seen.map(e=>[e.type,e.text]),events:state?.events.map(e=>e.type)||[],result}))
  `
  const child=execute(process.execPath,['--input-type=module','-e',helper,root,mode,source],{cwd:root,timeout:3000})
  child.child.stdin.on('error',()=>{})
  if(data!==undefined)child.child.stdin.end(JSON.stringify(data))
  const {stdout,stderr}=await child
  assert.equal(stderr,'')
  const result=JSON.parse(stdout)
  assert.equal(result.result,0)
  return result
}

test('只有明确允许唤醒且会话或指令有效时才尝试一次，重查监听后只投递一次',unix,async t=>{
  const {root,input}=await fixture(t)
  const prompt={...input,hook_event_name:'UserPromptSubmit',turn_id:'one',prompt:'核对折扣，密码=演练'}
  const session=await attempt(root,input)
  assert.deepEqual(session.order,['check','wake'])
  assert.deepEqual(session.seen,[['session','']])
  assert.deepEqual(session.events,[])
  const result=await attempt(root,prompt)
  assert.deepEqual(result.order,['check','wake'])
  assert.deepEqual(result.seen,[['prompt','核对折扣，［已遮盖］']])
  assert.deepEqual(result.events,['prompt'])
  for(const mode of ['decline','throw','missing','off']){
    const blocked=await attempt(root,prompt,mode)
    assert.deepEqual(blocked.order,['check','wake'])
    assert.deepEqual(blocked.events,[])
    assert.deepEqual(blocked.seen,[])
  }
})

test('未授权不消费输入，其他工具、错误项目、空指令、子任务、中断与结束事件不能唤醒',unix,async t=>{
  const {root,input}=await fixture(t)
  assert.deepEqual((await attempt(root,undefined,'deny')).order,['check'])
  assert.deepEqual((await attempt(root,undefined,'allow','claude')).order,[])
  for(const change of [{source:'invalid'},{session_id:'invalid id'},{agent_id:'worker'},
    {cwd:join(root,'child')},{hook_event_name:'Stop',turn_id:'one'},
    {hook_event_name:'Interrupt',turn_id:'one'},{hook_event_name:'UserPromptSubmit',prompt:'缺轮次'},
    {hook_event_name:'UserPromptSubmit',turn_id:'one',prompt:' '}]){
    assert.deepEqual((await attempt(root,{...input,...change})).order,['check'])
  }
  const tracker=await openTracker(root,()=>{},{intervalMs:0,sources:['claude']})
  t.after(()=>tracker.close())
  assert.deepEqual((await attempt(root,undefined)).order,[])
  await tracker.setSources(['codex'])
  assert.deepEqual((await attempt(root,input)).order,[])
  assert.deepEqual(tracker.state.events,[])
})

test('冷启动指纹只走专用持久授权，原文、未授权与失效唤醒不读取标准输入',unix,async t=>{
 const helper=`import {runCli} from `+JSON.stringify(cli.href)+`
   import {openTracker} from `+JSON.stringify(index.href)+`
   const [root,type,allow]=process.argv.slice(1)
   const calls=[]
   let tracker
   const result=await runCli([type,'--project',root,'--session','alpha','--task','beta'],{
    canWake(){calls.push('wrong');return true},
    canWakeComparison(project){calls.push('check');return project.original===root&&allow!=='deny'},
    async wake(){
     calls.push('wake')
     if(allow==='fail')return false
     tracker=await openTracker(root,()=>{},{intervalMs:0,sources:['codex'],feedback:e=>{
      calls.push(e.probe?'probe':/^[a-f0-9]{64}$/.test(e.text)?'digest':'unsafe')
      return true
     }})
     return true
    }
   })
   tracker?.close()
   console.log(JSON.stringify({calls,result}))`
 for(const [type,mode,calls] of [['origin','ok',[]],['compare','deny',['check']],
  ['compare','fail',['check','wake']],['compare','ok',['check','wake','probe','digest']]]){
  const {root}=await fixture(t)
  const proc=execute(process.execPath,['--input-type=module','-e',helper,root,type,mode],{cwd:root,timeout:4000})
  if(calls.includes('probe'))proc.child.stdin.end('订单金额满一百元，应免运费。')
  const {stdout}=await proc
  const out=JSON.parse(stdout.trim().split('\n').at(-1))
  assert.deepEqual(out.calls,calls)
  assert.equal(out.result===0,calls.includes('probe'))
 }
})

test('首次指纹等待原连接初始化报告，之后变更报告或切换来源仍作废',unix,async t=>{
 for(const mode of ['restore','changed','source']){
  const {root,project}=await fixture(t)
  const started=Promise.withResolvers(),ready=Promise.withResolvers()
  const tracker=await openTracker(root,()=>{},{intervalMs:0,sources:['codex'],
   beforeComparison:()=>{started.resolve();return ready.promise},feedback:()=>true})
  t.after(()=>tracker.close())
  const scope={source:'codex',type:'compare',sessionId:'cold',taskId:'a',requestId:crypto.randomUUID()}
  const first=send(project,{...scope,probe:true})
  await started.promise
  await tracker.setReports(['results.xml'],{expectNew:true})
  if(mode==='source')await tracker.setSources(['codex'])
  ready.resolve()
  assert.equal(await first,mode==='source'?'invalid':'ok')
  if(mode==='changed')await tracker.setReports([])
  assert.equal(await send(project,{...scope,probe:false,text:'d'.repeat(64)}),mode==='restore'?'ok':'invalid')
 }
})
