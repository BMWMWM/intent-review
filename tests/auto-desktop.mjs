// Electron integration with a disposable profile, synthetic project and local
// hook input. No client settings, installed coding tools or real dialogs.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdir,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const require=createRequire(import.meta.url)
const root=fileURLToPath(new URL('../',import.meta.url))
const {_electron:electron}=process.env.PLAYWRIGHT_DIR?require(path.resolve(process.env.PLAYWRIGHT_DIR)):
  require(require.resolve('playwright',{paths:[root,path.dirname(process.execPath)]}))
const bin=require('electron'),cache=path.join(root,'.cache')
await mkdir(cache,{recursive:true})
const tmp=await mkdtemp(path.join(cache,'auto-ui-'))
const profile=path.join(tmp,'profile'),project=path.join(tmp,'临时清单')
const report=path.join(project,'结果.xml'),script=path.join(project,'核对.mjs'),source=path.join(project,'功能.mjs')
const env={...process.env,HOME:tmp,CFFIXED_USER_HOME:tmp,XDG_CONFIG_HOME:tmp}
delete env.ELECTRON_RUN_AS_NODE
const names=['列表只显示市场部','导出保留部门筛选','空结果禁用导出']
const operation='只运行原测试复验，不要改动任何代码。修复后只回复收到。'
const reportXML=items=>'<testsuite>'+items.map(name=>'<testcase name="'+name+'"/>').join('')+'</testsuite>'
const runs=()=>readFile(path.join(project,'.次数'),'utf8')
const change=n=>writeFile(source,'export const version='+n)
const errors=[]
let app,p
const click=a=>p.locator('[data-act="'+a+'"]').first().click()
const wait=(t,selector='body',timeout=12000)=>p.waitForFunction(([q,t])=>document.querySelector(q)?.innerText.includes(t),[selector,t],{timeout})
const refresh=async()=>assert.equal((await p.evaluate(()=>window.desktop.refresh())).ok,true)
async function start(cancelFirst){
  app=await electron.launch({executablePath:bin,cwd:tmp,env,
    args:['--disable-background-networking','--user-data-dir='+profile,root,'--product=code'],timeout:30000})
  p=await app.firstWindow()
  p.setDefaultTimeout(12000)
  p.on('pageerror',e=>errors.push(e.message))
  p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('意外的网络请求')})
  await p.waitForSelector('#ir-btn')
  assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile)
  await app.evaluate(({dialog},{project,report,script,cancelFirst})=>{
    dialog.showOpenDialog=async(_win,d)=>{
      const file=d.properties.includes('openDirectory')?project:d.filters[0].extensions.includes('xml')?report:script
      return {canceled:false,filePaths:[file]}
    }
    dialog.consents=0
    dialog.showMessageBox=async(_win,d)=>{
      if(d.defaultId!==1||!d.detail.includes(project)||!d.detail.includes('核对.mjs')||
        !d.detail.includes('结果.xml')||!d.message.includes('自动'))throw Error('授权信息不匹配')
      dialog.consents++
      return {response:cancelFirst&&dialog.consents===1?1:0}
    }
  },{project,report,script,cancelFirst})
  await click('project');await click('continue');await wait('正在跟踪')
}
async function hook(turn,prompt){
  const data={cwd:project,session_id:'synthetic',turn_id:String(turn),hook_event_name:prompt?'UserPromptSubmit':'Stop',prompt}
  execFileSync(bin,['--user-data-dir='+path.join(tmp,'bridge'),root,'--product=code','--bridge',
    'hook','--source','codex','--project',project],{cwd:project,env,input:JSON.stringify(data),timeout:9000})
  await refresh()
}
try{
  await mkdir(project)
  await change(0)
  await writeFile(report,reportXML(names))
  await writeFile(path.join(project,'.次数'),'')
  await writeFile(script,`
    import {appendFileSync,writeFileSync} from 'node:fs'
    import {version} from './功能.mjs'
    const names=${JSON.stringify(names)}
    appendFileSync('.次数',String(version))
    const rows=names.map((s,i)=>'<testcase name="'+s+'">'+(i>version?'<failure/>':'')+'</testcase>')
    writeFileSync('结果.xml','<testsuite>'+rows.join('')+'</testsuite>')
    process.exitCode=version===3?2:version<2?1:0
  `)
  await start(true)
  assert.equal((await p.evaluate(()=>window.desktop.sources(['codex']))).ok,true)
  await hook('missing')
  await wait('仅收到状态，未收到指令原文','#head')
  await p.fill('#quick',names.join('。')+'。先不要改文件。')
  await click('parse')
  assert.deepEqual(await p.locator('#panel .formitem input').evaluateAll(inputs=>inputs.map(i=>i.value)),names)
  await click('cancel')
  await p.fill('#quick','')
  await hook('suggestion','This is an app-generated request for a suggested next user message. The user did not write this message.\n保留筛选。')
  assert.equal(await p.locator('[data-act=take]').count(),0)
  await p.waitForSelector('#quick')
  await hook(1,names.join('。')+'。只读检查一下当前项目，告诉我哪一项不符合要求，先不要改文件或运行测试。')
  await hook(1)
  await wait('收到 1 条开发指令')
  await click('take')
  assert.deepEqual(await p.locator('#panel .formitem input').evaluateAll(inputs=>inputs.map(i=>i.value)),names)
  await click('apply');await wait('3 项有效要求')
  await click('batch');await click('batchReport');await p.waitForSelector('#agreed')
  assert.deepEqual(await p.locator('#panel select').evaluateAll(inputs=>inputs.map(i=>i.value)),names)
  await p.check('#agreed')
  await click('armRun');await wait('已关联 3 项')
  assert.equal(await app.evaluate(async({dialog})=>{
    for(let i=0;i<100&&!dialog.consents;i++)await new Promise(resolve=>setTimeout(resolve,50))
    return dialog.consents
  }),1)
  assert.equal(await runs(),'')
  await click('runSettings');await click('grantAuto')
  await wait('1 项已验证，2 项未通过','#runNote')
  assert.equal(await runs(),'0')
  await click('runSettings');await click('keepHistory')
  console.log('指令过滤、批量关联、取消后不执行、再次授权运行并识别失败通过')
  await hook(2,operation);await wait('等待结束通知')
  assert.equal(await p.locator('[data-act=take]').count(),0)
  await change(1);await refresh();await wait('需复验')
  await hook(2)
  await wait('2 项已验证，1 项未通过','#runNote')
  assert.equal(await runs(),'01')
  await hook(3,operation);await wait('等待结束通知')
  const changedAt=Date.now()
  await change(2);await refresh();await wait('15 秒','#runNote')
  await wait('3 项已验证','#head',30000)
  assert.ok(Date.now()-changedAt>=14000,'未等待文件稳定就执行了兜底复验')
  await wait('未收到结束通知')
  assert.equal(await runs(),'012')
  await p.locator('[data-tab=events]').click()
  await wait('不代表开发工具已结束')
  assert.equal(await p.locator('[data-act=returnPrompt]').count(),2)
  console.log('正常结束触发复验、未收到结束通知时按稳定快照复验通过')
  await app.close();app=null;p=null
  const archive=path.join(profile,'review-history')
  const files=await readdir(archive)
  assert.equal(files.length,1)
  const saved=await readFile(path.join(archive,files[0]),'utf8')
  assert.doesNotMatch(saved,/只读检查|只运行原测试|核对\.mjs|<testcase|automatic/)
  assert.deepEqual(JSON.parse(saved).rows.map(row=>row.history.length),[3,3,3])
  await start(false)
  await wait('3 项已验证','#head')
  await click('projectInfo');await wait('结果.xml','#panel');await click('cancel')
  await p.locator('[data-tab=reports]').click()
  await wait('项目报告');await wait('更换跟踪报告')
  await p.locator('[data-tab=tasks]').click()
  assert.equal(await p.locator('[data-act=rearm]').count(),1)
  await click('runSettings');await wait('未授权任何脚本','#panel');await click('cancel')
  await change(3);await refresh();await wait('需复验')
  assert.equal(await runs(),'012')
  assert.equal(await app.evaluate(({dialog})=>dialog.consents),0)
  console.log('重启后历史与报告跟踪恢复、运行授权不恢复、版本变动后证据失效通过')
  await click('rearm');await wait('等待已选报告更新','#runNote')
  await click('runSettings');await click('grantAuto')
  await wait('测试进程未成功','#runNote')
  assert.equal(await app.evaluate(({dialog})=>dialog.consents),1)
  assert.equal(await runs(),'0123')
  assert.doesNotMatch(await readFile(report,'utf8'),/failure|error|skipped/)
  await refresh();await wait('0 项已验证','#head')
  assert.deepEqual(await p.locator('.listing .badge').allTextContents(),['待补证','待补证','待补证'])
  assert.deepEqual(errors,[])
  console.log('退出码异常时，全绿报告经刷新也不会计为已验证')
} catch(error){
  if(p&&!p.isClosed())console.error((await p.locator('body').innerText()).slice(-850))
  console.error(errors)
  throw error
} finally {
  try{await app?.close()}finally{await rm(tmp,{recursive:true,force:true,maxRetries:5})}
}
