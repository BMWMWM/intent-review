// End-to-end IPC with isolated profiles, temporary files and the generated
// project integration. Only the agent turns are simulated, never a real chat.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import path from 'node:path'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
const py=process.env.IR_TEST_PYTHON
if(!py||!path.isAbsolute(py))throw Error('需要 IR_TEST_PYTHON 指向装有 pytest 的 Python')
const root=path.dirname(import.meta.dirname)
const require=createRequire(import.meta.url)
const {_electron}=require(require.resolve('playwright',{paths:[root,path.dirname(process.execPath)]}))
const packaged=process.argv.includes('--packaged')
const exe=packaged?path.join(root,'dist/编程验收助手.app/Contents/MacOS/编程验收助手'):require('electron')
await mkdir(path.join(root,'.cache'),{recursive:true})
const work=await mkdtemp(path.join(root,'.cache','feedback-'))
const profile=path.join(work,'profile'),project=path.join(work,'配送费')
const file=path.join(project,'pricing.py')
const opts={...process.env,HOME:work,CFFIXED_USER_HOME:work,XDG_CONFIG_HOME:work}
delete opts.ELECTRON_RUN_AS_NODE
let app,p
const logs=[]
const click=a=>p.locator('[data-act="'+a+'"]').first().click()
const wait=(msg,q='body')=>p.waitForFunction(([q,msg])=>document.querySelector(q)?.innerText.includes(msg),[q,msg],{timeout:25000})
try{
 await mkdir(project)
 const source='def fee(total):\n    return 0 if total > 50 else 6\n'
 await writeFile(file,source)
 await writeFile(path.join(project,'pytest.ini'),'[pytest]\n')
 await writeFile(path.join(project,'test_pricing.py'),'from pricing import fee\ndef test_small():\n    assert fee(40)==6\n')
 app=await _electron.launch({executablePath:exe,cwd:work,env:opts,args:['--disable-background-networking',...packaged?[]:['--user-data-dir='+profile,root,'--product=code']],timeout:38000})
 p=await app.firstWindow()
 p.setDefaultTimeout(22000)
 p.on('pageerror',e=>logs.push(e.message))
 await p.waitForSelector('[data-act=project]')
 await app.evaluate(({dialog},[project,py])=>{
   dialog.calls=[]
   dialog.showOpenDialog=async(_win,d)=>({canceled:false,filePaths:[d.title.includes('解释器')?py:project]})
   dialog.showMessageBox=async(_win,d)=>{
    if(d.defaultId!==1||d.cancelId!==1||!d.detail.includes(project))throw Error('授权范围不匹配')
    dialog.calls.push(d.message)
    return {response:0}
   }
 },[project,py])
 await click('chooseAndConnect');await click('continue');await wait('手动配置与命令行')
 await p.locator('[data-act=enableLink][data-key=codex]').click()
 await wait('等待首条指令')
 const config=JSON.parse(await readFile(path.join(project,'.codex','hooks.json'),'utf8'))
 const send=(name,data={})=>{
   const input=JSON.stringify({cwd:project,session_id:'s1',turn_id:'turn',hook_event_name:name,...data})
   const command=config.hooks[name][0].hooks[0].command
   return JSON.parse(execFileSync('/bin/sh',['-c',command],{cwd:project,env:opts,input,encoding:'utf8',timeout:25000}))
 }
 await click('cancel');await click('framework');await click('pickTool')
 await wait('共 1 项，1 项通过','#runNote')
 assert.deepEqual(send('UserPromptSubmit',{prompt:'请验收配送费'}),{})
 await click('relay');await p.check('#allowRepair');await click('relayStart')
 await wait('等待开发任务')
 const guide=send('UserPromptSubmit',{prompt:'请根据运费规则补测并修复。'}).hookSpecificOutput.additionalContext
 const tag=guide.match(/【提交验收 ([A-F0-9]+)】/)[1]
 await writeFile(path.join(project,'test_delivery.py'),'from pricing import fee\ndef test_delivery():\n    assert fee(50)==0\n')
 const body={last_assistant_message:'验收用例 test_delivery 满五十元包邮\n【提交验收 '+tag+'】'}
 assert.deepEqual(send('Stop',{...body,session_id:'other'}),{})
 const fix=send('Stop',body)
 assert.equal(fix.decision,'block')
 assert.match(fix.reason,/test_delivery/)
 await wait('已反馈，等待修复')
 assert.deepEqual(await p.locator('.listing .badge').allTextContents(),['未通过'])
 await writeFile(file,source.replace('> 50','>= 50'))
 assert.deepEqual(send('Stop',{last_assistant_message:'【提交复验 '+tag+'】',stop_hook_active:true,turn_id:'repair'}),{})
 await wait('协作验收通过')
 await wait('满五十元包邮')
 assert.deepEqual(await p.locator('.listing .badge').allTextContents(),['已验证'])
 assert.deepEqual(send('Stop',body),{})
 assert.equal(await app.evaluate(({dialog})=>dialog.calls.length),3)
 assert.deepEqual(logs,[])
 console.log('托管配置、授权、同会话提示、跨会话拒绝、真实补测失败、回传一次、自动复验并销毁本轮标识均通过。')
} catch(e) {
 if(p&&!p.isClosed())console.error((await p.locator('body').innerText()).slice(-1250))
 console.error(logs);throw e
}finally{
 try{await app?.close()}finally{await rm(work,{recursive:true,force:true,maxRetries:4})}
}
