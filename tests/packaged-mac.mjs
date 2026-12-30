import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,cp,writeFile,readFile,rm,access} from 'node:fs/promises'
import {execFileSync,spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
const require=createRequire(import.meta.url)
const root=fileURLToPath(new URL('../',import.meta.url))
const { _electron: electron }=process.env.PLAYWRIGHT_DIR?require(path.resolve(process.env.PLAYWRIGHT_DIR)):require(require.resolve('playwright',{paths:[root,path.dirname(process.execPath)]}))
const cache=path.join(root,'.cache')
await mkdir(cache,{recursive:true})
const tmp=await mkdtemp(path.join(cache,'pack-test-'))
const env={...process.env,HOME:tmp,CFFIXED_USER_HOME:tmp}
delete env.ELECTRON_RUN_AS_NODE
try{
for(const [key,title] of [['text','改稿校对助手'],['code','编程验收助手']]){
 const executablePath=path.join(root,'dist',title+'.app','Contents/MacOS',title)
 const app=await electron.launch({executablePath,env,cwd:tmp,args:['--disable-background-networking'],timeout:32000})
 try{
  const p=await app.firstWindow()
  p.setDefaultTimeout(12500)
  const issues=[]
  p.on('pageerror',e=>issues.push(e.message))
  await p.waitForSelector('#ir-btn')
  const actual=await p.evaluate(()=>window.desktop.settings())
  assert.equal(actual.product,key)
  const props=await app.evaluate(({app})=>({packaged:app.isPackaged,profile:app.getPath('userData')}))
  assert.ok(props.packaged&&props.profile.endsWith('IntentReview-'+key))
  assert.equal(actual.hotkey,'')
  const click=act=>p.locator('[data-act="'+act+'"]').first().click()
  const wait=txt=>p.waitForFunction(t=>document.body.innerText.includes(t),txt)
  if(key==='text'){
   await p.fill('#original','收到预付款后 5 个工作日内发货。')
   await p.fill('#draft','3 天内到货。')
   await p.fill('#instruction','只把发货期限从 5 改为 3，其他条件不变。')
   await p.click('#check')
   await wait('起算条件')
   await wait('时间单位')
   await wait('恢复此处')
   await p.getByRole('button',{name:'恢复此处'}).first().click()
   assert.ok((await p.locator('#draftView').textContent()).includes('预付款'))
   console.log('改稿校对 macOS 应用包启动、要求对照及局部恢复通过')
  }else{
   const proj=path.join(tmp,'练习工程')
   await cp(path.join(root,'examples','订单导出'),proj,{recursive:true})
   const choose=file=>app.evaluate(({dialog},f)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[f]})},file)
   await choose(proj);await click('project');await click('continue');await wait('正在跟踪')
   await click('sources');await click('advanced');await p.check('input[value=manual]');await click('allow');await wait('1 个事件来源')
   const bridge=spawnSync(executablePath,['--bridge','prompt','--project',proj],{cwd:proj,env,input:'导出保留部门筛选',encoding:'utf8',timeout:15000})
   assert.equal(bridge.status,0,'本机事件接入失败')
   await wait('收到 1 条开发指令')
   await click('take');await click('apply');await wait('1 项有效要求')
   await click('bind');await choose(path.join(proj,'结果.xml'));await click('watch')
   await p.locator('[data-tab="tasks"]').click()
   async function arm(){
     await click('bind')
     await p.check('#checked')
     await click('arm')
     await p.locator('#panel').waitFor({state:'hidden'})
   }
   const testRun=()=>spawnSync(process.execPath,[path.join(proj,'运行.mjs')],{cwd:proj,env,encoding:'utf8'}).status
   await arm();assert.equal(testRun(),1)
   await wait('未通过')
   const file=path.join(proj,'订单.mjs')
   await writeFile(file,(await readFile(file,'utf8')).replace('const selected = orders','const selected = filter(dept)'))
   await wait('需复验');await arm();assert.equal(testRun(),0)
   await wait('1 项已验证')
   await p.screenshot({path:path.join(cache,'order-packaged.png'),scale:'css'})
   await click('disconnect');await click('continue');await wait('开始验收')
   console.log('编程验收 macOS 应用包真实事件、订单用例失败、源码修复、自动检测过期、重新运行通过')
  }
  assert.deepEqual(issues,[])
 }finally{await app.close()}
}
}finally{await rm(tmp,{recursive:true,force:true,maxRetries:5})}

