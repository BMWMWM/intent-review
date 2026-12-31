// Isolated renderer exercise. Never enables a real grant, installs hooks or
// runs a reviewer. Only synthetic review messages cross the test IPC boundary.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdir,mkdtemp,writeFile,readFile,rm} from 'node:fs/promises'
import path from 'node:path'
import {projectRoot} from '../tracker/project.mjs'

if(process.platform!=='darwin')throw Error('开发前规划的桌面入口仅适用于 macOS')
const require=createRequire(import.meta.url),root=path.dirname(import.meta.dirname)
const {_electron}=require(require.resolve('playwright',{paths:[root,path.dirname(process.execPath)]}))
const inspect=process.env.IR_SELECT_CHECK&&await readFile(process.env.IR_SELECT_CHECK,'utf8')
const evidence=process.env.IR_UI_EVIDENCE
await mkdir(path.join(root,'.cache'),{recursive:true})
const work=await mkdtemp(path.join(root,'.cache','plan-screen-'))
const env={...process.env,HOME:work,CFFIXED_USER_HOME:work,XDG_CONFIG_HOME:work,CODEX_HOME:path.join(work,'codex')}
for(const key of ['ELECTRON_RUN_AS_NODE','CODEX_API_KEY','OPENAI_API_KEY'])delete env[key]
const profile=path.join(work,'profile'),project=path.join(work,'订单结算')
let app
try{
 await mkdir(project)
 await writeFile(path.join(project,'pom.xml'),'<project/>')
 await writeFile(path.join(project,'pytest.ini'),'[pytest]\n')
 const {worktree:tree}=await projectRoot(project)
 app=await _electron.launch({executablePath:require('electron'),cwd:work,env,
  args:['--disable-background-networking','--user-data-dir='+profile,root,'--product=code'],timeout:30000})
 const p=await app.firstWindow(),errors=[]
 p.setDefaultTimeout(7000)
 p.on('pageerror',e=>errors.push(e.message))
 await p.waitForSelector('[data-act=startAuto]')
 assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile)
 await app.evaluate(({dialog,ipcMain,BrowserWindow},project)=>{
  const win=BrowserWindow.getAllWindows()[0]
  win.setMinimumSize(320,420)
  dialog.showOpenDialog=async()=>({canceled:false,filePaths:[project]})
  dialog.showMessageBox=async()=>({response:1})
  for(const event of ['grant-framework','change-connection','open-review','run-checks']){
   ipcMain.removeHandler(event)
   ipcMain.handle(event,()=>({cancel:true}))
  }
 },project)
 const size=async width=>{
  await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,810),width)
  await p.waitForFunction(w=>innerWidth===w,width,{timeout:5000})
 }
 const send=(channel,data)=>app.evaluate(({BrowserWindow},[name,data])=>{
  BrowserWindow.getAllWindows()[0].webContents.send(name,data)
 },[channel,{tree,source:'codex',...data}])
 const capture=async(name,width)=>{
  if(evidence)await p.screenshot({path:path.join(evidence,name+'-'+width+'.png'),scale:'css'})
 }
 await p.click('[data-act=startAuto]')
 await p.waitForSelector('#autoPlanning')
 for(const width of [1230,390]){
  await size(width)
  const plan=p.locator('#autoPlanning')
  assert.ok(await plan.isDisabled())
  assert.ok(!await plan.isChecked())
  await p.check('#autoMemory')
  assert.ok(await plan.isDisabled())
  await p.check('#autoIndependent')
  assert.ok(await plan.isEnabled())
  await plan.check()
  await p.check('#autoPersistComparison')
  assert.ok(await plan.isChecked())
  await capture('settings',width)
  await p.uncheck('#autoIndependent')
  assert.ok(await plan.isDisabled()&&!await plan.isChecked())
  assert.ok(await p.locator('#autoPersistComparison').isChecked())
  await p.uncheck('#autoMemory')
  assert.ok(await p.locator('#autoPersistComparison').isDisabled())
  const select=p.locator('#autoTool')
  await select.scrollIntoViewIfNeeded()
  if(inspect){
   const report=await p.evaluate('('+inspect+')()')
   assert.ok(report.count>0)
   assert.deepEqual(report.findings,[])
   console.log(width,'选择控件',report)
  }
  assert.equal(await select.inputValue(),'pytest')
  const label=await select.evaluate(el=>{
   const option=el.selectedOptions[0],original=option.textContent
   option.textContent='订单结算与会员积分扣减规则相关的本机自动验收工具'.repeat(3)
   el.disabled=true
   return original
  })
  assert.ok(await select.isDisabled())
  await capture('long-option',width)
  await select.evaluate((el,label)=>{
   el.disabled=false
   el.selectedOptions[0].textContent=label
  },label)
  const arrow=await p.locator('#autoTool + *').boundingBox()
  assert.ok(arrow)
  const point={x:arrow.x+arrow.width/2,y:arrow.y+arrow.height/2}
  assert.equal(await p.evaluate(({x,y})=>document.elementFromPoint(x,y)?.id,point),'autoTool')
  await p.mouse.click(point.x,point.y)
  assert.ok(await select.evaluate(el=>el===document.activeElement))
  await select.selectOption('maven')
  assert.match(await p.innerText('#envNote'),/Maven/)
  await select.selectOption('pytest')
 }
 await p.click('#panel [data-act=cancel]')
 await send('automatic',{phase:'ready',independent:true,planning:true,memory:true,allowRepair:true,
  detail:'已核对所有基准',runtimeLabel:'Maven',total:12,memoryCount:1})
 await p.waitForSelector('[data-act=autoManage]')
 const request={text:'会员订单达到门槛时减十元。',origin:'sender',prepared:true,comparison:'same'}
 const plan={finishedAt:new Date().toISOString(),snapshot:'23a156780b'.repeat(6),historyCount:1,cases:[
  {scenario:'优惠活动期间，下单完成后再次查看同一笔订单。'.repeat(6),expected:'优惠金额只计算一次。',basis:'会员订单达到门槛',prior:0},
  {scenario:'部分退款使原有订单低于门槛。',expected:'取消原有优惠。',basis:'退款后未达门槛要取消原有优惠。',prior:1},
  {scenario:'订单金额低于门槛。',expected:'不享受优惠。',basis:'达到门槛时减十元',prior:0}
 ]}
 const base={tag:'local-plan',automatic:true,request,detail:'核对订单金额'}
 await send('review',{...base,phase:'planning'})
 await p.getByText('Codex · 正在拟定独立验收方案',{exact:true}).waitFor()
 await send('review',{...base,phase:'prepared',plan})
 const panel=p.locator('.prePlan'),items=panel.locator('li')
 await panel.waitFor()
 assert.equal(await items.count(),3)
 assert.deepEqual(await panel.locator('li > b').allTextContents(),Array(3).fill('待执行'))
 const method='testTotalAfterPayment'+'Amount'.repeat(10)
 await send('review',{...base,phase:'complete',plan,opinion:{kind:'uncertain',reason:'需要确认实际范围。',
  checks:[{state:'covered',method},{state:'gap',method:''},{state:'partial',method:'testSmallPayment'}]}})
 await p.getByText('有对应断言',{exact:true}).waitFor()
 assert.deepEqual(await panel.locator('li > b').allTextContents(),['有对应断言','缺少断言','部分有依据'])
 assert.ok((await items.nth(2).innerText()).includes('testSmallPayment'))
 assert.match(await items.nth(1).innerText(),/历史规则/)
 assert.ok((await items.first().innerText()).includes(method))
 assert.ok((await panel.innerText()).includes(plan.snapshot.slice(0,10)))
 for(const width of [390,1230]){
  await size(width)
  await panel.scrollIntoViewIfNeeded()
  await capture('plan',width)
  const overflow=await panel.evaluate(el=>[el,...el.querySelectorAll('li,li div,li small,summary')].filter(e=>e.clientWidth&&e.scrollWidth>e.clientWidth+2).map(e=>[e.tagName,e.clientWidth,e.scrollWidth]))
  assert.deepEqual(overflow,[])
 }
 await send('review',{...base,tag:'no-plan',phase:'writing',plan:{cases:[],reason:'未能完成规划。'}})
 await p.getByText('开发前方案未完成',{exact:true}).waitFor()
 assert.equal(await panel.count(),0)
 assert.deepEqual(errors,[])
 console.log('已验证规划勾选、方案锁定、逐项对照、长文案、两种窗口宽度及失败时不沿用旧方案。')
}finally{
 try{await app?.close()}finally{await rm(work,{recursive:true,force:true,maxRetries:4})}
}
