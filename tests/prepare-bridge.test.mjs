// Real per-user transport and CLI with isolated projects and inert native
// callbacks. No developer account, model, user project or persistent grant.
import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {fromHook} from '../tracker/cli.mjs'
import {feedbackLimits,send,validTicket} from '../tracker/bridge.mjs'
import {openTracker} from '../tracker/index.mjs'
import {apply,preview,remove} from '../tracker/integration.mjs'
import {projectRoot} from '../tracker/project.mjs'
import {setup,planningTemplate} from '../tracker/setup.mjs'

const unix={skip:!process.getuid}
const executable=promisify(execFile)
const cli=new URL('../tracker/cli.mjs',import.meta.url)
const trackerModule=new URL('../tracker/index.mjs',import.meta.url)
const command="'/Applications/本机助手' --bridge"
const prepare=id=>({type:'prepare',source:'codex',requestId:id,probe:true})
const body=(id,text='授信额度上限调整为八万元。')=>({...prepare(id),probe:false,text})
const bind=id=>({type:'bind',source:'codex',requestId:id,sessionId:'alpha',taskId:'order'})
const args=ticket=>['bind','--session','alpha','--task','order','--ticket',ticket]
async function fixture(t,feedback,options={}){
 const root=await mkdtemp(join(tmpdir(),'review-planning-'))
 const project=await projectRoot(root)
 const events=[]
 const tracker=feedback&&await openTracker(root,v=>events.push(v),{intervalMs:0,sources:['codex'],feedback,...options})
 t.after(async()=>{tracker?.close();await rm(root,{force:true,recursive:true})})
 async function invoke(command,input,path=root){
  const proc=executable(process.execPath,[fileURLToPath(cli),...command,'--project',path],{timeout:4500})
  proc.child.stdin.on('error',()=>{})
  // Leave stdin open for denied requests to prove there was no read.
  if(input!==undefined)proc.child.stdin.end(input)
  try{return {code:0,...await proc}}catch(error){
   assert.equal(error.killed,false)
   assert.equal(error.code,1)
   return {code:error.code,stdout:error.stdout,stderr:error.stderr}
  }
 }
 return {root,project,tracker,events,invoke}
}

test('先探测再提交，保留实体、首尾空白和换行；前后两条命令都不产生开发事件',unix,async t=>{
 const seen=[]
 const {events,tracker,invoke}=await fixture(t,e=>{seen.push(e);return true})
 const count=events.length
 const request='  账单折扣 &amp; 余额复核。\r\n收货分机保留前导零。\n'
 const result=await invoke(['prepare'],request)
 assert.equal(result.code,0)
 assert.equal(result.stderr,'')
 assert.equal(validTicket(result.stdout),true)
 const ticket=result.stdout
 assert.equal(seen.length,2)
 assert.deepEqual(seen.map(e=>[e.type,e.requestId,e.probe,e.text]),[
  ['prepare',ticket,true,undefined],['prepare',ticket,false,request]
 ])
 assert.ok(seen.every(e=>!Object.hasOwn(e,'sessionId')&&!Object.hasOwn(e,'taskId')))
 assert.deepEqual(await invoke(args(ticket)),{code:0,stdout:'',stderr:''})
 assert.equal((await invoke(args(ticket))).code,1)
 assert.equal(seen.length,3)
 assert.ok(seen.every(e=>Object.isFrozen(e)&&e.source==='codex'))
 assert.ok(!Object.hasOwn(seen[2],'text'))
 assert.deepEqual([seen[2].type,seen[2].requestId,seen[2].sessionId,seen[2].taskId],['bind',ticket,'alpha','order'])
 assert.equal(events.length,count)
 assert.deepEqual((await tracker.refresh()).events,[])
})

test('拒绝不完整或未授权的输入，不转发隐私、不把截断文本当需求',unix,async t=>{
 let allow=false
 const calls=[]
 const {root,invoke}=await fixture(t,e=>{calls.push(e);return allow})
 assert.equal((await invoke(['prepare'])).code,1)
 assert.equal(calls.length,1)
 for(const extra of [['--session','other'],['--task','other'],['--ticket',randomUUID()],['--source','codex'],
  ['--feedback','prompt'],['--project',root],['--report','x.xml']]){
  assert.equal((await invoke(['prepare',...extra])).code,1)
 }
 assert.equal((await invoke(['prepare'],undefined,'.')).code,1)
 assert.equal(calls.length,1)
 allow=true
 for(const raw of ['',' ',Buffer.from([0xff]),'订单折扣'+ ' '.repeat(8200)+'不要改动文件。','密码：私密样例',
  '订单\n【需求结束】','读取 /Users/demo/file','\u200b支付到期','X'.repeat(16385)]){
  const result=await invoke(['prepare'],raw)
  assert.equal(result.code,1)
  assert.equal(result.stdout,'')
  assert.doesNotMatch(result.stderr,/私密样例|demo/)
 }
 assert.ok(calls.every(e=>e.probe&&!Object.hasOwn(e,'text')))
})

test('未批准规划或未返回明确布尔值时不签发绑定票据，绑定失败不可换轮次重放',unix,async t=>{
 const seen=[]
 let approve={ok:true}
 const {project}=await fixture(t,e=>{
  seen.push(e)
  return e.probe===true?true:approve
 })
 const first=randomUUID()
 assert.equal(await send(project,prepare(first)),'ok')
 assert.equal(await send(project,body(first)),'invalid')
 assert.equal(await send(project,bind(first)),'invalid')
 assert.equal(await send(project,prepare(first)),'invalid')
 const second=randomUUID()
 approve=true
 assert.equal(await send(project,prepare(second)),'ok')
 assert.equal(await send(project,body(second)),'ok')
 approve=false
 assert.equal(await send(project,bind(second)),'invalid')
 approve=true
 assert.equal(await send(project,{...bind(second),taskId:'other'}),'invalid')
 assert.equal(seen.filter(e=>e.type==='bind').length,1)
})

test('票据只在当前连接、来源和配置版本有效，不能跨工程转移或重复使用',unix,async t=>{
 const seen=[]
 const a=await fixture(t,e=>{seen.push(e);return true},{sources:['codex','claude']})
 const b=await fixture(t,()=>true)
 const id=randomUUID()
 for(const msg of [body(id),bind(id),{...prepare(id),text:''},{...prepare(id),probe:2},
   {...prepare(id),sessionId:'other'},{...prepare(id),source:'claude'},prepare('not-valid')]){
  assert.equal(await send(a.project,msg),'invalid')
 }
 assert.equal(seen.length,0)
 assert.equal(await send(a.project,prepare(id)),'ok')
 assert.equal(await send(a.project,prepare(id)),'invalid')
 assert.equal(await send(b.project,body(id)),'invalid')
 assert.equal(await send(a.project,body(id)),'ok')
 assert.equal(await send(a.project,body(id)),'invalid')
 assert.equal(await send(b.project,bind(id)),'invalid')
 for(const extra of [{probe:false},{text:'伪造文本'},{sessionId:'wrong/id'},{source:'claude'},{taskId:''}]){
  assert.equal(await send(a.project,{...bind(id),...extra}),'invalid')
 }
 const results=await Promise.all([send(a.project,bind(id)),send(a.project,{...bind(id),sessionId:'other'})])
 assert.deepEqual(results.sort(),['invalid','ok'])
 assert.equal(seen.filter(e=>e.type==='bind').length,1)
 for(const reset of [()=>a.tracker.setSources(['codex']),()=>a.tracker.setReports([])]){
  const key=randomUUID()
  assert.equal(await send(a.project,prepare(key)),'ok')
  assert.equal(await send(a.project,body(key)),'ok')
  await reset()
  assert.equal(await send(a.project,bind(key)),'invalid')
  assert.equal(await send(a.project,prepare(key)),'invalid')
 }
})

test('原生准备中切换项目来源，迟到的方案不会被绑定',unix,async t=>{
 const opened=Promise.withResolvers(),finish=Promise.withResolvers()
 const {project,tracker}=await fixture(t,e=>{
  if(e.probe)return true
  if(e.type==='prepare'){opened.resolve();return finish.promise}
  return true
 })
 const key=randomUUID()
 assert.equal(await send(project,prepare(key)),'ok')
 const waiting=send(project,body(key))
 await opened.promise
 await tracker.setSources(['codex'])
 finish.resolve(true)
 assert.equal(await waiting,'invalid')
 assert.equal(await send(project,bind(key)),'invalid')
})

test('冷启动仅允许独立的规划授权，绑定命令绝不唤醒或读入正文',unix,async t=>{
 const helper=`import {runCli} from `+JSON.stringify(cli.href)+`
  import {openTracker} from `+JSON.stringify(trackerModule.href)+`
  import {writeFileSync} from 'node:fs'
  const [root,mode,...args]=process.argv.slice(1)
  const calls=[]
  let tracker
  const result=await runCli([...args,'--project',root],{
   canWake(){calls.push('wrong');return true},
   canWakeComparison(){calls.push('wrong');return true},
   canWakePlanning(p){calls.push('grant');return mode!=='deny'&&p.original===root},
   async wake(){
    calls.push('wake')
    if(mode==='fail')return false
    tracker=await openTracker(root,()=>{},{intervalMs:0,sources:['codex'],feedback:e=>{
     calls.push(e.probe?'probe':'body');return true
    }})
    return true
   }
  })
  tracker?.close()
  writeFileSync(root+'/result.json',JSON.stringify({calls,result}))`
 for(const [mode,expected] of [['deny',['grant']],['fail',['grant','wake']],['bind',[]],['approved',['grant','wake','probe','body']]]){
  const {root}=await fixture(t)
  const cmd=mode==='bind'?args(randomUUID()):['prepare']
  const proc=executable(process.execPath,['--input-type=module','-e',helper,root,mode,...cmd],{cwd:root,timeout:4500})
  if(mode==='approved')proc.child.stdin.end('超过额度时暂停审批。')
  const {stdout}=await proc
  assert.deepEqual(JSON.parse(await readFile(join(root,'result.json'),'utf8')),{calls:expected,result:mode==='approved'?0:1})
  assert.equal(validTicket(stdout),mode==='approved')
 }
})

test('规划模板只在单独同意后更新提交等待时间，旧版及手动通知均不被认领',unix,async t=>{
 const {root}=await fixture(t)
 const config=join(root,'.codex','hooks.json')
 const options={sessionStart:true,planning:true}
 const inspect=(receipt,opt)=>preview(root,'codex',command,receipt,opt)
 const before=await inspect(null,{sessionStart:true})
 const first=await apply(root,'codex',command,before.revision,null,{sessionStart:true})
 assert.equal(first.template,5)
 const original=await readFile(config,'utf8')
 const old=await inspect(first)
 assert.equal(old.planningReady,false)
 assert.equal(old.sessionReady,true)
 assert.equal((await inspect(first,{planning:true})).state,'conflict')
 const upgrade=await inspect(first,options)
 assert.deepEqual(upgrade.updated,['UserPromptSubmit'])
 assert.equal(await readFile(config,'utf8'),original)
 const newer=await apply(root,'codex',command,upgrade.revision,first,options)
 assert.equal(newer.template,planningTemplate)
 const current=await inspect(newer)
 assert.equal(current.planningReady,true)
 assert.equal(current.sessionReady,true)
 assert.equal((await inspect(newer,{sessionStart:true})).planningReady,true)
 const fresh=JSON.parse(await readFile(config,'utf8')).hooks
 const oldHooks=JSON.parse(original).hooks
 assert.equal(fresh.UserPromptSubmit[0].hooks[0].timeout,110)
 assert.equal(oldHooks.UserPromptSubmit[0].hooks[0].timeout,12)
 assert.equal(fresh.UserPromptSubmit[0].hooks[0].command,oldHooks.UserPromptSubmit[0].hooks[0].command)
 for(const key of ['Stop','SessionStart','Interrupt'])assert.deepEqual(fresh[key],oldHooks[key])
 await remove(root,'codex',newer,current.revision)
 await writeFile(config,original)
 assert.equal((await inspect(null,options)).state,'conflict')
 assert.equal(await readFile(config,'utf8'),original)
 await writeFile(config,setup('codex',root,command,planningTemplate))
 const manual=await inspect(null,options)
 assert.equal(manual.planningReady,true)
 assert.equal(manual.managed,false)
 assert.equal(await apply(root,'codex',command,manual.revision,null,options),null)
})

test('直接输入不能静默截掉末尾限制，其他来源仍使用原有模板',unix,async t=>{
 const {project,root}=await fixture(t)
 const hook=prompt=>fromHook(project,'codex',{cwd:root,session_id:'s',turn_id:'one',hook_event_name:'UserPromptSubmit',prompt})
 assert.equal(hook('收货分机保留 007，首尾空白会规范化。').type,'prompt')
 assert.equal(hook('调整订单金额。'+' '.repeat(8200)+'只解释，不动文件。').type,'error')
 assert.equal(hook('不能传输\ud800').type,'error')
 for(const source of ['cursor','qwen','claude']){
  assert.equal(setup(source,root,command,planningTemplate),setup(source,root,command,5))
 }
 assert.equal(feedbackLimits('codex','prepare').callback,82000)
 assert.ok(feedbackLimits('codex','prompt').client<110000)
})
