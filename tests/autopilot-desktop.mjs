// Local Electron test. Project events use the actual managed commands with
// synthetic stdin. No real developer account or real project is used.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import path from 'node:path'
import {mkdtemp,mkdir,readFile,writeFile,rm,stat} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
const py=process.env.IR_TEST_PYTHON
if(!py||!path.isAbsolute(py))throw Error('需要 IR_TEST_PYTHON')
const root=path.dirname(import.meta.dirname)
const require=createRequire(import.meta.url)
const {_electron}=require(require.resolve('playwright',{paths:[root,path.dirname(process.execPath)]}))
const packaged=process.argv.includes('--packaged')
const exe=packaged?path.join(root,'dist/编程验收助手.app/Contents/MacOS/编程验收助手'):require('electron')
await mkdir(path.join(root,'.cache'),{recursive:true})
const work=await mkdtemp(path.join(root,'.cache','automatic-'))
const profile=path.join(work,'profile'),project=path.join(work,'价格计算')
const file=path.join(project,'price.py')
const opts={...process.env,HOME:work,CFFIXED_USER_HOME:work,XDG_CONFIG_HOME:work}
delete opts.ELECTRON_RUN_AS_NODE
let app,p,config
const logs=[]
const click=key=>p.locator('[data-act="'+key+'"]').first().click()
const wait=(msg,q='body')=>p.waitForFunction(([q,msg])=>document.querySelector(q)?.innerText.includes(msg),[q,msg],{timeout:25000})
async function boot(){
 app=await _electron.launch({executablePath:exe,cwd:work,env:opts,args:['--disable-background-networking',...packaged?[]:['--user-data-dir='+profile,root,'--product=code']],timeout:33000})
 p=await app.firstWindow()
 p.setDefaultTimeout(18000)
 p.on('pageerror',e=>logs.push(e.message))
 await p.waitForSelector('[data-act=project]')
 const actual=await app.evaluate(({app})=>app.getPath('userData'))
 if(!packaged)assert.equal(actual,profile)
 // Writing a long-lived test grant is permitted only in a disposable home.
 if(packaged&&!actual.startsWith(work+'/'))throw Error('打包版未使用隔离用户目录，已中止')
 await app.evaluate(({dialog},[project,py])=>{
   dialog.calls=[]
   dialog.showOpenDialog=async(_win,d)=>({canceled:false,filePaths:[d.title.includes('解释器')?py:project]})
   dialog.showMessageBox=async(_win,d)=>{
    if(d.defaultId!==1||d.cancelId!==1||!d.detail.includes(project))throw Error('授权范围不符')
    dialog.calls.push(d.message)
    return {response:0}
   }
 },[project,py])
}
const confirmCount=()=>app.evaluate(({dialog})=>dialog.calls.length)
async function open(){
 await click('project');await click('continue')
 await wait('正在跟踪')
}
const send=(name,id,data={})=>{
 const input=JSON.stringify({cwd:project,session_id:'one',...(id?{turn_id:id}:{}),hook_event_name:name,...data})
 const cmd=config.hooks[name][0].hooks[0].command
 return JSON.parse(execFileSync('/bin/sh',['-c',cmd],{cwd:project,env:opts,input,encoding:'utf8',timeout:25000}))
}
try{
 await mkdir(project)
 const source='def price(total):\n    return total - 10 if total > 60 else total\n'
 await writeFile(file,source)
 await writeFile(path.join(project,'pytest.ini'),'[pytest]\n')
 await writeFile(path.join(project,'test_price.py'),'from price import price\ndef test_original():\n    assert price(30)==30\n')
 await boot()
 await click('startAuto')
 await wait('自动核对测试基准','#panel')
 assert.equal(await p.locator('#autoRepair').isChecked(),false)
 assert.equal(await p.locator('#autoIndependent').isChecked(),false)
 assert.equal(await p.locator('#autoMemory').isChecked(),false)
 assert.equal(await p.locator('#autoPersistComparison').isDisabled(),true)
 await p.check('#autoIndependent');await p.check('#autoPersistComparison')
 await p.uncheck('#autoIndependent')
 assert.equal(await p.locator('#autoPersistComparison').isChecked(),false)
 await p.check('#autoMemory')
 assert.equal(await p.locator('#autoPersistComparison').isEnabled(),true)
 assert.equal(await p.locator('#autoPersistComparison').isChecked(),false)
 await p.check('#autoRepair');await click('setupFile')
 await wait('自动验收已就绪')
 config=JSON.parse(await readFile(path.join(project,'.codex','hooks.json'),'utf8'))
 assert.equal((await confirmCount()),2)
 const report=path.join(project,'验收助手-pytest.xml')
 const prior=(await stat(report)).mtimeMs
 await app.close();app=null
 await boot()
 if(packaged){
  const woke=send('SessionStart',null,{source:'startup'})
  assert.equal(woke.hookSpecificOutput?.hookEventName,'SessionStart')
 }else await open()
 await wait('已恢复上次通过的基准')
 assert.equal(await confirmCount(),0)
 assert.equal((await stat(report)).mtimeMs,prior)
 const context=send('SessionStart',null,{source:'resume'})
 assert.match(context.hookSpecificOutput.additionalContext,/自动验收/)
 assert.deepEqual(send('UserPromptSubmit','q',{prompt:'请只读解释一下怎么计算价格？'}),{})
 assert.deepEqual(send('Stop','q',{last_assistant_message:'仅说明规则，未修改文件。'}),{})
 assert.equal((await stat(report)).mtimeMs,prior)
 const res=send('UserPromptSubmit','a',{prompt:'订单满 60 元就应该少收 10 元，刚好 60 元也算。'})
 assert.match(res.hookSpecificOutput.additionalContext,/回归|测试/)
 await writeFile(path.join(project,'test_more.py'),'from price import price\ndef test_threshold():\n    assert price(60)==50\n')
 const feedback=send('Stop','a',{last_assistant_message:'新增边界测试。\n验收用例 test_threshold 满六十元优惠十元'})
 assert.equal(feedback.decision,'block')
 assert.match(feedback.reason,/test_threshold/)
 assert.doesNotMatch(feedback.reason,/【提交复验/)
 await writeFile(file,source.replace('> 60','>= 60'))
 assert.deepEqual(send('Stop','a',{stop_hook_active:true,last_assistant_message:'已修正临界值。'}),{})
 await wait('用例通过，需求待核对')
 await wait('提交原文','.demandAudit')
 await wait('已核对 2 项基准')
 await writeFile(path.join(project,'test_zero.py'),'from price import price\ndef test_zero():\n    assert price(0)==0\n')
 const quote='订单 0 元应收 0 元；订单 5 元应收 5 元。'
 const sender=packaged?['--bridge']: [path.join(root,'tracker/cli.mjs')]
 const receipt=execFileSync(packaged?exe:process.execPath,[...sender,'origin','--project',project,'--session','one','--task','b'],{cwd:project,env:opts,input:quote,encoding:'utf8',timeout:16000})
 assert.match(receipt,/已|成功/)
 const more=send('Stop','b',{last_assistant_message:'验收用例 test_zero 零元订单应收零元\n【本轮需求】\n'+quote+'\n【需求结束】'})
 assert.equal(more.decision,'block')
 assert.match(more.reason,/1 个样例/)
 await wait('发送端原文与引文一致','.demandAudit')
 await p.locator('.demandAudit summary').click()
 await wait('未匹配断言','.demandAudit')
 assert.equal(await p.locator('.demandSource').textContent(),quote)
 await writeFile(path.join(project,'test_low.py'),'from price import price\ndef test_low():\n    assert price(5)==5\n')
 assert.deepEqual(send('Stop','b',{stop_hook_active:true,last_assistant_message:'验收用例 test_low 五元订单应收五元'}),{})
 await wait('已核对 4 项基准')
 await wait('2 项有样例依据，0 项待核对','.demandAudit')
 assert.equal(await confirmCount(),0)
 assert.deepEqual(await p.locator('.listing .badge').allTextContents(),['已验证','已验证','已验证'])
 const beforeQuestion=(await stat(report)).mtimeMs
 assert.deepEqual(send('UserPromptSubmit','read',{prompt:'为什么订单满 60 元就减 10 元？只解释，不动文件。'}),{})
 assert.deepEqual(send('Stop','read',{last_assistant_message:'按现有满减规则计价。'}),{})
 assert.equal((await stat(report)).mtimeMs,beforeQuestion)
 const third=send('UserPromptSubmit','c',{prompt:'订单满 120 元减 20 元，原有的满 60 元减 10 元规则保持不变。'})
 assert.equal(third.hookSpecificOutput?.hookEventName,'UserPromptSubmit')
 await writeFile(path.join(project,'test_high.py'),'from price import price\ndef test_high():\n    assert price(120)==100\n')
 const last=send('Stop','c',{last_assistant_message:'验收用例 test_high 一百二十元优惠二十元'})
 assert.equal(last.decision,'block')
 assert.match(last.reason,/test_high/)
 await writeFile(file,source.replace('total - 10 if total > 60','total - 20 if total >= 120 else total - 10 if total >= 60'))
 assert.deepEqual(send('Stop','c',{stop_hook_active:true,last_assistant_message:'已增加第二档优惠。'}),{})
 await wait('已核对 5 项基准')
 assert.equal(await confirmCount(),0)
 await wait('已记住 3 条业务规则')
 await click('autoManage');await click('comparison')
 await wait('旧会话核对已开启')
 const appReceipt=execFileSync(packaged?exe:process.execPath,[...sender,'compare','--project',project,'--session','restored','--task','new'],{cwd:project,env:opts,input:'订单 6 元应收 6 元。',encoding:'utf8',timeout:16000})
 assert.match(appReceipt,/已接收/)
 await writeFile(path.join(project,'test_reconnect.py'),'from price import price\ndef test_reconnect():\n    assert price(6)==6\n')
 assert.deepEqual(send('Stop','new',{session_id:'restored',last_assistant_message:'验收用例 test_reconnect 收取六元\n【本轮需求】\n订单 6 元应收 6 元。\n【需求结束】'}),{})
 await wait('会话引文与发送端指纹一致')
 await wait('已记住 4 条业务规则')
 await click('autoManage');await click('memories')
 await p.locator('.memoryList li').first().waitFor()
 assert.equal(await p.locator('.memoryList li').count(),4)
 const manual='三十元订单不享受满减。'
 const edited='订单金额为三十元时，实收三十元。'
 await click('addRule');await p.fill('#ruleText',manual);await click('saveRule')
 await wait(manual,'.memoryList')
 await p.fill('#ruleQuery','三十元订单')
 assert.equal(await p.locator('.memoryList li:visible').count(),1)
 await click('confirmRule');await wait('已确认','.memoryList li')
 await wait('待补证','.memoryList li')
 await click('bindRule')
 await p.fill('#findTest','original')
 assert.equal(await p.locator('#ruleTests label:visible').count(),1)
 await p.check('#ruleTests label:visible input');await click('saveBindings')
 await wait('test_original','.memoryList li')
 await click('editRule');await p.fill('#ruleText',edited);await click('saveRule')
 await wait('需复核','.memoryList li')
 await p.locator('.memoryList summary').first().click()
 await wait(manual,'.memoryList details')
 await click('toggleRule');await wait('已停用','.memoryList li')
 await wait('已记住 4 条业务规则','.projectAuto')
 await click('toggleRule');await wait('已记住 5 条业务规则','.projectAuto')
 await click('bindRule');await click('unbindRule');await wait('待补证','.memoryList li')
 await click('bindRule');await p.locator('#ruleTests label').filter({hasText:'test_original'}).locator('input').check()
 await click('saveBindings');await wait('关联用例　test_original','.memoryList li')
 await p.locator('#panel [data-act=autoManage]').click();await click('changeAuto')
 assert.equal(await p.locator('#autoPersistComparison').isChecked(),false)
 await p.check('#autoPersistComparison');await click('setupFile')
 await wait('跨会话自动恢复已开启','.projectAuto')
 const savedAt=(await stat(report)).mtimeMs
 await app.close();app=null
 await boot()
 // Packaged sender wakes this isolated instance without opening the project.
 // A development build restores on opening the same directory.
 if(!packaged)await open()
 const text='订单金额为九元时应收九元。'
 const restartReceipt=execFileSync(packaged?exe:process.execPath,[...sender,'compare','--project',project,'--session','cold','--task','again'],{cwd:project,env:opts,input:text,encoding:'utf8',timeout:20000})
 assert.match(restartReceipt,/已接收/)
 await wait('旧会话核对已开启')
 await wait('已记住 5 条业务规则')
 if(packaged&&process.platform==='darwin'){
  // A second project event can race startup. Its hand-off must terminate
  // without a window, even while the first instance holds a pending ticket.
  execFileSync(exe,['--trusted-workspace',project],{
   cwd:project,env:opts,timeout:10000,killSignal:'SIGKILL',stdio:'ignore'
  })
 }
 assert.equal((await stat(report)).mtimeMs,savedAt)
 assert.equal(await confirmCount(),0)
 await writeFile(path.join(project,'test_restart.py'),'from price import price\ndef test_restart():\n    assert price(9)==9\n')
 assert.deepEqual(send('Stop','again',{session_id:'cold',last_assistant_message:'验收用例 test_restart 收取九元\n【本轮需求】\n'+text+'\n【需求结束】'}),{})
 await wait('会话引文与发送端指纹一致')
 await wait('已记住 6 条业务规则')
 await click('autoManage');await click('memories')
 const priorRule=p.locator('.memoryList li').filter({hasText:edited})
 await priorRule.waitFor()
 assert.match(await priorRule.innerText(),/关联用例　test_original/)
 await priorRule.locator('[data-act=deleteRule]').click()
 await click('continue');await wait('已记住 5 条业务规则')
 await p.locator('[data-act=clearMemory]').waitFor()
 assert.equal(await priorRule.count(),0)
 await click('clearMemory');await click('continue')
 await wait('已记住 0 条业务规则')
 await click('autoManage');await click('autoForget');await click('continue')
 await wait('Codex 自动验收')
 await app.close();app=null
 await boot();await open()
 assert.deepEqual(send('SessionStart',null,{source:'resume'}),{})
 assert.deepEqual(send('UserPromptSubmit','next',{prompt:'订单刚好六十元应当减十元。'}),{})
 assert.equal(await confirmCount(),0)
 assert.deepEqual(logs,[])
 console.log('首次设置、问答不触发、连续补测、缺失样例核对、反馈修复、临时核对、规则编辑启停与绑定、重启后跨会话核对、删除和撤销后不恢复均通过。')
} catch(e){
 if(p&&!p.isClosed())console.error((await p.locator('body').innerText()).slice(-1050))
 console.error(logs);throw e
}finally{
 try{await app?.close()}finally{await rm(work,{recursive:true,force:true,maxRetries:4})}
}
