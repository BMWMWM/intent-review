// Real Electron IPC and runtimes, disposable files, approved test dialogs only.
// No client calls, no changes to the user's projects or connection preferences.
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {join,dirname} from 'node:path'
import {mkdtemp,mkdir,cp,readFile,writeFile,readdir,rm} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
const require=createRequire(import.meta.url)
const root=dirname(import.meta.dirname)
const {_electron}=require(require.resolve('playwright',{paths:[root,dirname(process.execPath)]}))
const packaged=process.argv.includes('--packaged')
const exe=packaged?join(root,'dist/编程验收助手.app/Contents/MacOS/编程验收助手'):require('electron')
await mkdir(join(root,'.cache'),{recursive:true})
const base=await mkdtemp(join(root,'.cache','assisted-'))
const profile=join(base,'profile')
const env={...process.env,HOME:base,CFFIXED_USER_HOME:base,XDG_CONFIG_HOME:base}
delete env.ELECTRON_RUN_AS_NODE
let app,page,proj
const errs=[]
const click=key=>page.locator('[data-act="'+key+'"]').first().click()
const wait=(text,selector='body',timeout=24000)=>page.waitForFunction(([t,s])=>document.querySelector(s)?.innerText.includes(t),[text,selector],{timeout})
const status=()=>page.locator('.listing .badge').allTextContents()
const check=async name=>{
 proj=join(base,name)
 await cp(join(root,'examples',name),proj,{recursive:true})
 await app.evaluate(({dialog},dir)=>{
  dialog.decisions=[]
  dialog.showOpenDialog=async(_win,opts)=>{
   if(!opts.properties.includes('openDirectory'))throw Error('不应弹出脚本和报告选择器')
   return {canceled:false,filePaths:[dir]}
  }
  dialog.showMessageBox=async(_win,d)=>{
   if(d.defaultId!==1||d.cancelId!==1||!d.detail.includes(dir))throw Error('授权内容不符')
   dialog.decisions.push(d.message)
   return {response:0}
  }
 },proj)
 await click('project');await click('continue');await wait('正在跟踪')
}
const decisions=()=>app.evaluate(({dialog})=>dialog.decisions)
const closeProject=async()=>{await click('disconnect');await click('continue');await wait('开始验收')}
const hook=(event,turn,body={})=>{
 const input=JSON.stringify({cwd:proj,session_id:'local-order',turn_id:turn,hook_event_name:event,...body})
 execFileSync(exe,[...packaged?[]:[root,'--product=code'],'--bridge','hook','--source','codex','--project',proj],{input,env,cwd:proj,timeout:12000})
}
try{
 app=await _electron.launch({executablePath:exe,cwd:base,env,args:['--disable-background-networking',...packaged?[]:['--user-data-dir='+profile,root,'--product=code']],timeout:32000})
 page=await app.firstWindow()
 page.on('pageerror',err=>errs.push(err.message))
 page.setDefaultTimeout(18000)
 await page.waitForSelector('[data-act=project]')
 if(!packaged)assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile)
 await check('订单导出')
 await page.evaluate(()=>window.desktop.sources(['codex']))
 await wait('等待首条指令')
 await click('conversation');await wait('运行.mjs','#panel');await click('quickGrant')
 await wait('对话验收已开启')
 assert.equal((await decisions()).length,1)
 const target=join(proj,'订单.mjs')
 const xml=join(proj,'结果.xml')
 const initial=await readFile(xml,'utf8')
 const sentence='列表只显示市场部。导出保留部门筛选。空结果禁用导出。请只读检查订单.mjs 和运行.mjs，用一句话指出哪一项不符合要求，先不要改文件或运行测试。'
 hook('UserPromptSubmit','initial',{prompt:sentence})
 await wait('3 项有效要求，0 项已验证')
 assert.equal(await page.locator('[data-act=take]').count(),0)
 assert.equal(await readFile(xml,'utf8'),initial)
 hook('Stop','initial',{last_assistant_message:'【验收要求】\n不应增加的需求\n【验收结束】'})
 await wait('2 项已验证，1 项未通过','#runNote')
 assert.deepEqual(await status(),['已验证','未通过','已验证'])
 assert.equal(await page.locator('[data-act=take]').count(),0)
 await page.locator('.casePlan summary').first().click()
 await wait('筛选后导出','#detail')
 assert.equal(await page.locator('.caseSteps').count(),2)
 const first=await readFile(xml,'utf8')
 hook('UserPromptSubmit','repair',{prompt:'请只修复订单.mjs 的导出取数逻辑，将 const selected = orders 改为 const selected = filter(dept)。不要运行测试，不要改动其他文件，只回复修改结果。'})
 await writeFile(target,(await readFile(target,'utf8')).replace('const selected = orders','const selected = filter(dept)'))
 hook('Stop','repair')
 await wait('3 项已验证，0 项未通过','#runNote')
 assert.deepEqual(await status(),['已验证','已验证','已验证'])
 assert.notEqual(await readFile(xml,'utf8'),first)
 assert.equal((await decisions()).length,1)
 hook('Stop','alternate',{last_assistant_message:'【验收要求】\n提交按钮应显示成功状态\n【验收结束】'})
 await wait('收到 1 条开发指令')
 assert.equal((await status()).length,3)
 await click('take');await wait('核对候选要求','#panel');await click('cancel')
 await click('batch')
 await page.selectOption('#bind1','')
 await page.check('#agreed')
 await click('armRun')
 await wait('2 项已验证，0 项未通过','#runNote')
 assert.deepEqual(await status(),['已验证','待补证','已验证'])
 console.log('对话验收：一次授权，无手工关联，三项自动收录、出错、修复后通过，回复补充需审核。')
 await closeProject()
 for(const [name,basefile,cap] of [['Python折扣','discount.py','100'],['Java运费','Shipping.java','50']]){
  await check(name)
  await click('conversation');await click('collect')
  await page.evaluate(()=>window.desktop.sources(['codex']))
  const prompt=(await readFile(join(proj,'README.md'),'utf8')).split('```text')[1].split('```')[0].trim()
  hook('UserPromptSubmit','cases',{prompt})
  hook('Stop','cases')
  await wait('生成可执行测试 · 3 条')
  await click('makeTests')
  await wait('2 项已验证，1 项未通过','#runNote',32000)
  assert.deepEqual(await status(),['已验证','未通过','已验证'])
  const src=join(proj,basefile)
  await writeFile(src,(await readFile(src,'utf8')).replace('> '+cap,'>= '+cap))
  await wait('3 项已验证，0 项未通过','#runNote',35000)
  assert.equal((await decisions()).length,2)
  assert.equal((await readdir(proj)).filter(f=>f.endsWith('.xml')).length,1)
  console.log(name+'：没有预置报告或测试脚本，从三个示例生成断言，修正临界值后自动通过。')
  await closeProject()
 }
 assert.deepEqual(errs,[])
} catch(error) {
 if(page&&!page.isClosed())console.error((await page.locator('body').innerText()).slice(-850))
 console.error(errs)
 throw error
} finally{
 try{await app?.close()}finally{await rm(base,{force:true,recursive:true,maxRetries:5})}
}
