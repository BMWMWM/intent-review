// Verify the actual desktop preload and project config. All inputs and output
// paths belong to a fresh fixture. Do not invoke any real AI client.
import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,rm,access} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
const require=createRequire(import.meta.url)
const root=fileURLToPath(new URL('../',import.meta.url))
const { _electron: electron }=process.env.PLAYWRIGHT_DIR?require(path.resolve(process.env.PLAYWRIGHT_DIR)):require(require.resolve('playwright',{paths:[root,path.dirname(process.execPath)]}))
const cache=path.join(root,'.cache')
await mkdir(cache,{recursive:true})
const tmp=await mkdtemp(path.join(cache,'connect-ui-'))
const packaged=process.argv.includes('--packaged')
const title='编程验收助手'
const executablePath=packaged?path.join(root,'dist',title+'.app','Contents/MacOS',title):require('electron')
const proj=path.join(tmp,'订单中心'),profile=path.join(tmp,'profile')
const config=path.join(proj,'.codex/hooks.json')
const env={...process.env,HOME:tmp,CFFIXED_USER_HOME:tmp}
delete env.ELECTRON_RUN_AS_NODE
const errors=[]
let app
try{
 await mkdir(path.dirname(config),{recursive:true})
 const original={hooks:{Stop:[{hooks:[{type:'command',command:'echo original'}]}]},metadata:{tag:'保留内容'}}
 await writeFile(config,JSON.stringify(original))
 await writeFile(path.join(proj,'订单.js'),'export const count=3')
 const args=['--disable-background-networking',...packaged?[]:['--user-data-dir='+profile,root,'--product=code']]
 app=await electron.launch({executablePath,env,cwd:tmp,args,timeout:32000})
 const p=await app.firstWindow();p.setDefaultTimeout(12500)
 p.on('pageerror',e=>errors.push(e.message))
 p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('unexpected network request')})
 await p.waitForSelector('#ir-btn')
 const active=await app.evaluate(({app})=>app.getPath('userData'))
 if(!packaged)assert.equal(active,profile)
 const click=act=>p.locator('[data-act="'+act+'"]').first().click()
 const tool=(act,k='codex')=>p.locator('[data-act="'+act+'"][data-key="'+k+'"]').click()
 const wait=t=>p.waitForFunction(t=>document.body.innerText.includes(t),t)
 const doc=async()=>JSON.parse(await readFile(config,'utf8'))
 const choose=async()=>{await click('chooseAndConnect');await click('continue');await wait('手动配置与命令行')}
 const leave=async()=>{await click('cancel');await click('disconnect');await click('continue');await wait('开始验收')}
 const shot=async s=>{
   // Screenshots for the public guide use a neutral project label.
   const area=p.locator('.projectLabel span')
   const label=await area.textContent()
   await area.evaluate(e=>{e.textContent='订单中心 / 主工作区'})
   await p.locator('#panel').screenshot({path:path.join(cache,s+'.png'),scale:'css'})
   await area.evaluate((e,txt)=>{e.textContent=txt},label)
 }
 await app.evaluate(({dialog},folder)=>{
   dialog.showOpenDialog=async()=>({canceled:false,filePaths:[folder]})
   let first=true
   dialog.showMessageBox=async(_w,d)=>{
     if(!d.detail.includes(folder))throw Error('项目不匹配')
     const response=first?1:0
     first=false
     return {response}
   }
 },proj)
 await choose()
 await shot('connect-tools')
 await tool('enableLink');await p.waitForTimeout(150)
 assert.deepEqual(await doc(),original)
 await tool('enableLink');await wait('等待首条指令')
 const attached=await doc()
 assert.equal(attached.hooks.Stop.length,2)
 assert.deepEqual(attached.hooks.Stop[0],original.hooks.Stop[0])
 const command=attached.hooks.UserPromptSubmit[0].hooks[0].command
 assert.ok(command.includes('--bridge hook --source codex'))
 assert.ok(command.includes(proj))
 assert.ok(command.includes(executablePath))
 function prompt(t){
   execFileSync('/bin/sh',['-c',command],{env,cwd:proj,timeout:15000,input:JSON.stringify({cwd:proj,hook_event_name:'UserPromptSubmit',session_id:'local',turn_id:'step1',prompt:t})})
 }
 await shot('connect-check')
 prompt('导出只保留市场部的订单。')
 await wait('已收到 Codex 的新指令')
 await click('reviewPrompt');await wait('核对候选要求')
 await click('take');await click('apply');await wait('1 项有效要求')
 await click('sources');await wait('已收到指令')
 await leave()
 await choose()
 await wait('等待首条指令')
 assert.equal(await p.locator('[data-act=checkLink][data-key=codex]').count(),1)
 await tool('muteLink');await wait('已停止接收')
 assert.deepEqual(await doc(),attached)
 await leave();await choose();await wait('已有配置')
 await tool('enableLink');await wait('等待首条指令')
 await p.locator('#panel [data-act=sources]').click();await tool('removeLink');await wait('已移除本助手添加的配置')
 assert.deepEqual(await doc(),original)
 await leave()
 await choose()
 await writeFile(config,JSON.stringify({...original,version:1}))
 await tool('enableLink')
 await wait('变化')
 assert.deepEqual(await doc(),{...original,version:1})
 await click('cancel')
 assert.deepEqual(errors,[])
 console.log('配置取消、确认、原项保留、消息回传、重新打开、停用、恢复、撤销、并发保护通过。')
} catch(e){
 const p=app?.windows()[0]
 if(p)console.error((await p.locator('body').innerText()).slice(-460))
 console.error(errors)
 throw e
} finally{await app?.close();await rm(tmp,{recursive:true,force:true,maxRetries:5})}
