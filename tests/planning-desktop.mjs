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
  win.previewGrants=[]
  for(const event of ['grant-framework','change-connection','open-review','run-checks']){
   ipcMain.removeHandler(event)
   ipcMain.handle(event,(_e,...args)=>{
    if(event==='change-connection')return {ok:true}
    if(event==='grant-framework')win.previewGrants.push(args)
    return {cancel:true}
   })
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
 const grant=async(kind,isolated,mutation=false,location='')=>{
  await p.click(location?'#panel [data-act=setupLocation]':'#panel [data-act=setupDefault]')
  const request=await app.evaluate(({BrowserWindow})=>new Promise(resolve=>{
   const win=BrowserWindow.getAllWindows()[0],limit=Date.now()+3000
   function get(){
    if(win.previewGrants.length||Date.now()>limit)return resolve(win.previewGrants.shift())
    setTimeout(get,20)
   }
   get()
  }))
  assert.ok(request)
  assert.deepEqual(request.slice(0,3),[tree,kind,location?'location':false])
  assert.equal(request[3].location||'',location)
  assert.equal(request[3].isolated,isolated)
  assert.equal(request[3].mutation,mutation)
  assert.ok(request[3].independent&&request[3].planning)
 }
 await p.click('[data-act=startAuto]')
 await p.waitForSelector('#autoPlanning')
 for(const width of [1230,390]){
  await size(width)
  const plan=p.locator('#autoPlanning')
  const isolate=p.locator('#autoIsolated')
  const mutate=p.locator('#autoMutation')
  const select=p.locator('#autoTool')
  const inactive=async()=>assert.ok(await isolate.isDisabled()&&!await isolate.isChecked())
  await inactive()
  assert.ok(await plan.isDisabled())
  assert.ok(!await plan.isChecked())
  await p.check('#autoMemory')
  assert.ok(await plan.isDisabled())
  await p.check('#autoIndependent')
  assert.ok(await plan.isEnabled())
  await plan.check()
  await p.check('#autoPersistComparison')
  assert.ok(await plan.isChecked())
  await inactive()
  await select.selectOption('maven')
  assert.ok(await isolate.isEnabled()&&!await isolate.isChecked())
  await isolate.check()
  assert.ok(await mutate.isEnabled()&&!await mutate.isChecked())
  await grant('maven',true)
  await mutate.check()
  await capture('settings',width)
  await grant('maven',true,true)
  await p.click('#manualJvm summary')
  await p.fill('#jvmPath','/opt/本机 工具/apache-maven')
  await grant('maven',true,true,'/opt/本机 工具/apache-maven')
  await p.click('#manualJvm summary')
  await plan.uncheck()
  await inactive()
  assert.ok(await mutate.isDisabled()&&!await mutate.isChecked())
  await plan.check()
  assert.ok(await isolate.isEnabled()&&!await isolate.isChecked())
  await isolate.check()
  await select.selectOption('pytest')
  await inactive()
  await grant('pytest',false)
  assert.ok(await p.locator('#manualJvm').isHidden())
  assert.equal(await p.inputValue('#jvmPath'),'')
  await select.selectOption('maven')
  assert.ok(await isolate.isEnabled()&&!await isolate.isChecked())
  await isolate.check()
  await p.uncheck('#autoIndependent')
  await inactive()
  await select.selectOption('pytest')
  assert.ok(await plan.isDisabled()&&!await plan.isChecked())
  assert.ok(await p.locator('#autoPersistComparison').isChecked())
  await p.uncheck('#autoMemory')
  assert.ok(await p.locator('#autoPersistComparison').isDisabled())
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
 await send('automatic',{phase:'ready',kind:'maven',independent:true,planning:true,isolated:true,mutation:true,memory:true,allowRepair:true,
  detail:'已核对所有基准',runtimeLabel:'Maven',total:12,memoryCount:1})
 await p.waitForSelector('[data-act=autoManage]')
 // Reopening a grant for Maven in a mixed project must not discard the
 // individual isolation permission because pytest was detected first.
 await p.click('[data-act=autoManage]')
 await p.click('#panel [data-act=changeAuto]')
 await p.waitForSelector('#autoIsolated')
 assert.equal(await p.inputValue('#autoTool'),'maven')
 assert.ok(await p.isChecked('#autoMutation'))
 assert.ok(await p.isEnabled('#autoIsolated')&&await p.isChecked('#autoIsolated'))
 await p.click('#panel [data-act=cancel]')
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
 // The model-supplied and program-supplied text must remain literal
 // even inside an expanded code block. No source is compiled by this test.
 const box=p.locator('.isolatedPanel')
 const forged='<img id="unexpected-node" src="missing">'
 const source='public final class Trial {\n  // </code></pre>'+forged+'\n  String value="'+'行'.repeat(180)+'";\n}'
 const locked={total:2,planned:3,digest:'d53143af6a64'+'9'.repeat(52),source}
 const seq={...base,tag:'isolated',plan}
 await send('review',{...seq,phase:'isolating',isolated:{status:'waiting',detail:'独立测试已生成，等待本轮提交。',...locked}})
 await p.getByText('Codex · 正在独立隔离测试',{exact:true}).waitFor()
 assert.match(await box.innerText(),/已生成 2 项，对应方案共 3 项.*另有 1 项未生成可核对的独立断言/)
 const rows=[
  {index:0,scenario:'优惠活动期间重复查看订单。',expected:'合计九十元。',actual:'90',status:'pass'},
  {index:1,scenario:'退款后金额低于门槛。',expected:'应收九十九元。',actual:'89',status:'fail'}
 ]
 const initial={...locked,status:'fail',detail:'独立断言失败，已在全新环境用同一份测试复现。',reproduced:true,passed:1,failed:1,rows}
 await send('review',{...seq,phase:'repair',isolated:initial,repairRequested:true})
 await box.getByText('独立隔离测试 · 通过 1 / 2',{exact:true}).waitFor()
 assert.deepEqual(await box.locator('li > b').allTextContents(),['通过','断言失败'])
 assert.match(await box.locator('li').last().innerText(),/实际值 89/)
 await send('review',{...seq,phase:'complete',repairRequested:true,isolated:{
  ...locked,retest:true,status:'replayed',detail:'修复后已用原独立测试和相同依赖复验通过。',passed:2,failed:0,
  rows:[rows[0],{...rows[1],status:'pass',actual:'99'}],previous:initial
 }})
 await box.getByText('独立隔离复验 · 通过 2 / 2',{exact:true}).waitFor()
 assert.deepEqual(await box.locator('li > b').allTextContents(),['通过','通过'])
 assert.match(await box.locator('li').first().innerText(),/修复前通过.*实际值 90.*修复后实际值 90/s)
 assert.match(await box.locator('li').last().innerText(),/修复前断言失败.*实际值 89.*修复后实际值 99/s)
 assert.match(await box.innerText(),/d53143af6a64.*沿用修复前断言/)
 assert.match(await box.innerText(),/不计入项目测试总数/)
 assert.equal(await panel.getByText('独立断言通过',{exact:true}).count(),2)
 assert.equal(await panel.getByText('未生成独立断言',{exact:true}).count(),1)
 await box.locator('.isolatedCode summary').click()
 assert.equal(await box.locator('pre code').textContent(),source)
 assert.equal(await p.locator('#unexpected-node').count(),0)
 for(const width of [390,1230]){
  await size(width)
  await box.scrollIntoViewIfNeeded()
  await capture('isolated',width)
  assert.ok(await box.evaluate(el=>[el,...el.querySelectorAll('li,li div,pre,summary')].every(e=>e.scrollWidth<=e.clientWidth+2)))
 }
 await send('review',{...seq,phase:'mutating',isolated:{...locked,mutation:{phase:'profiling',items:[],initial:0,improved:0,survived:0,inconclusive:0}}})
 await p.getByText('变异测试 · 正在采集执行路径',{exact:true}).waitFor()
 const coverage={verified:true,candidates:8,mapped:7,reached:6,notReached:1,unmapped:1,irrelevant:1,selected:3,limited:2,
  omitted:['未能定位','断言未执行到','本轮只比较整数百分数换算的数值'].map((reason,i)=>({
    file:'Order'.repeat(11)+'.java',method:'computeAmount'.repeat(4),line:20+i,label:'调整精度',reason}))}
 const challenges=[{executed:[1,2],yes:[1],no:[2],file:'Order.java',line:4,method:'price',label:'折扣阈值',initial:'detected',hits:[1]},
  {executed:[2],yes:[],no:[2],file:'Order.java',line:8,method:'price',label:'折扣下界',initial:'survived',after:'detected',extraHits:[1]},
  {executed:[1],yes:[],no:[],file:forged,line:16,method:'price',label:'等值边界',initial:'survived',after:'survived'}]
 await send('review',{...seq,phase:'complete',isolated:{...locked,status:'pass',initial:2,total:3,covered:2,strengthened:true,
  rows:[...rows,{...rows[0],extra:true,supplement:true}],passed:3,failed:0,detail:'独立断言已通过。',extraSource:source,extraDigest:locked.digest,
  origin:'本机规则',modelAttempts:0,mutation:{coverage,method:'local',phase:'done',initial:1,improved:1,survived:1,inconclusive:0,items:challenges}}})
 const audit=p.locator('.mutationPanel')
 await audit.waitFor()
 assert.deepEqual(await audit.locator(':scope > ul > li > b').allTextContents(),['首次检出','补强后检出','未检出'])
 assert.match(await audit.innerText(),/检出 2 \/ 3/)
 assert.match(await audit.innerText(),/候选 8 处，已定位 7 处，实际命中 6 处，选取 3 处/)
 assert.match(await audit.innerText(),/未能定位 1 处.*未命中 1 处.*按业务约定排除 1 处.*受本轮预算限制 2 处/)
 assert.deepEqual(await audit.locator('.pathEvidence').allTextContents(),[
  '原断言命中 第 1、2 项 · 条件成立 第 1 项 · 条件不成立 第 2 项',
  '原断言命中 第 2 项 · 条件成立 未观察到 · 条件不成立 第 2 项','原断言命中 第 1 项'])
 assert.match(await box.innerText(),/补强方式.*本机规则.*补强模型请求 0 次/)
 await audit.locator('.pathSummary summary').click()
 assert.equal(await audit.locator('.pathSummary li').count(),3)
 assert.match(await audit.innerText(),/本轮只比较整数百分数换算的数值/)
 assert.match(await box.innerText(),/初次 2 项，补强新增 1 项/)
 assert.match(await box.innerText(),/另有 1 项未生成/)
 assert.match(await box.innerText(),/原计划已覆盖 2 \/ 3 项/)
 assert.equal(await p.locator('#unexpected-node').count(),0)
 for(const width of [390,1230]){
  await size(width)
  await audit.scrollIntoViewIfNeeded()
  await capture('mutation',width)
  assert.ok(await audit.evaluate(el=>[el,...el.querySelectorAll('li,li div,small,details,summary')].every(e=>e.scrollWidth<=e.clientWidth+2)))
 }
 await send('review',{...seq,phase:'complete',isolated:{...locked,status:'pass',modelAttempts:1,origin:'独立模型',
   mutation:{phase:'done',initial:0,improved:0,survived:0,inconclusive:0,method:'model',items:[]}}})
 await box.getByText(/补强模型请求 1 次/).waitFor()
 assert.equal(await audit.locator('.pathSummary').count(),0)
 await send('review',{...seq,phase:'complete',isolated:{...locked,status:'pass',modelAttempts:0,
   mutation:{phase:'incomplete',initial:0,improved:0,survived:0,inconclusive:0,method:'none',coverage:{verified:false},items:[]}}})
 await audit.getByText(/未能核实执行路径/).waitFor()
 assert.match(await box.innerText(),/未发起补强/)
 await send('review',{...base,tag:'no-plan',phase:'writing',plan:{cases:[],reason:'未能完成规划。'}})
 await p.getByText('开发前方案未完成',{exact:true}).waitFor()
 assert.equal(await panel.count(),0)
 assert.equal(await box.count(),0)
 assert.equal(await audit.count(),0)
 assert.deepEqual(errors,[])
 console.log('已验证按技术栈授权、实际路径、补强来源、独立规划与复验、前后结果、源码安全显示、两种窗口宽度及失败时不沿用旧方案。')
}finally{
 try{await app?.close()}finally{await rm(work,{recursive:true,force:true,maxRetries:4})}
}
