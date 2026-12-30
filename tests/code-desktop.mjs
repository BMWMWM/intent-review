import {createRequire} from 'node:module'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import path from 'node:path'
const require=createRequire(import.meta.url)
const root=fileURLToPath(new URL('../',import.meta.url))
const { _electron: electron } = process.env.PLAYWRIGHT_DIR
  ? require(path.resolve(process.env.PLAYWRIGHT_DIR))
  : require(require.resolve('playwright', {paths:[root, path.dirname(process.execPath)]}))
const bin=require('electron'),cache=path.join(root,'.cache')
await mkdir(cache,{recursive:true})
const scratch=await mkdtemp(path.join(cache,'integration-'))
let app,p
const proj=path.join(scratch,'订单验收'),proj2=path.join(scratch,'其他项目'),report=path.join(proj,'report.xml')
const errors=[]
async function selectDir(dir){await app.evaluate(({dialog},p)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[p]})},dir)}
const sync=async()=>{const r=await p.evaluate(()=>window.desktop.refresh());assert.equal(r.ok,true)}
const wait=t=>p.waitForFunction(t=>document.body.innerText.includes(t),t)
const action=a=>p.locator('[data-act="'+a+'"]').first().click()
const click=t=>p.getByRole('button',{name:t,exact:true}).first().click()
const screen=n=>p.screenshot({path:path.join(cache,'screen-'+n+'.png'),fullPage:true})
const write=async body=>writeFile(report,`<testsuite><testcase name="验证订单">${body}</testcase><testcase name="空结果"><skipped/></testcase></testsuite>`)
const relay=(args,body='')=>execFileSync(bin,[root,'--product=code','--bridge',...args,'--project',proj],{cwd:proj,input:body,encoding:'utf8',timeout:5500,stdio:['pipe','pipe','pipe']})
try{
 await mkdir(proj);await mkdir(proj2)
 await writeFile(path.join(proj,'orders.js'),'export const rows=2;')
 await write('<failure/>')
 const profile=path.join(scratch,'profile')
 app=await electron.launch({executablePath:bin,cwd:root,args:['--user-data-dir='+profile,'--disable-background-networking',root,'--product=code'],timeout:20000})
 p=await app.firstWindow();p.setDefaultTimeout(6200)
 p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('远程请求')})
 await p.waitForSelector('#ir-btn');await wait('开始验收')
 assert.equal(await app.evaluate(({app})=>app.getPath('userData')),profile)
 await screen('start')
 await selectDir(proj);await action('project');await action('continue');await wait('正在跟踪')
 await action('new');await p.fill('#instruction','导出订单。支持打印。');await action('organize');await action('apply');await wait('2 项有效要求')
 await action('new');await p.fill('#instruction','取消打印。');await action('organize');await action('apply');await wait('已撤回')
 await screen('pending')
 await action('bind');await selectDir(report);await action('watch');await wait('验证订单')
 await p.locator('[data-tab="tasks"]').click();await action('bind')
 await p.selectOption('#testname','验证订单');await p.check('#checked');await action('arm');await wait('已登记')
 await write('<failure message="new failure"/>');await sync();await wait('未通过')
 await action('bind');await p.check('#checked');await action('arm')
 await write('');await sync();await wait('1 项已验证')
 await writeFile(path.join(proj,'orders.js'),'export const rows=7;')
 await sync();await wait('需复验')
 await screen('changed')
 await action('sources');await action('advanced')
 await p.check('input[value=manual]');await p.check('input[value=claude]');await p.check('input[value=qwen]');await p.check('input[value=cursor]');await p.check('input[value=codex]');await action('allow');await wait('5 个事件来源')
 console.log('项目选择、真实文件变动、界面绑定、失败、通过、过期均通过')
 relay(['prompt'],'空白时禁用按钮。');await wait('收到 1 条开发指令')
 await action('take');await action('apply');await wait('空白时禁用按钮')
 relay(['begin','--run','1','--report','report.xml','--bind',JSON.stringify({requirement:'空白时禁用按钮',test:'验证订单',paths:['orders.js']})])
 await write('<system-out>done</system-out>');relay(['report','--run','1','--report','report.xml'])
 await wait('1 项已验证')
 for(const source of ['claude','qwen','cursor','codex']){
  const input={cwd:proj,hook_event_name:'UserPromptSubmit',session_id:'fake'+source,prompt:'选中一行后可查看详情',submitted_prompt:'选中一行后可查看详情'}
  input.turn_id='turn1'
  if(source==='cursor')Object.assign(input,{hook_event_name:'beforeSubmitPrompt',workspace_roots:[proj],generation_id:'g1',conversation_id:'c1'})
  relay(['hook','--source',source],JSON.stringify(input))
 }
 await sync();await wait('收到 1 条开发指令')
 await p.locator('[data-tab=events]').click();await wait('Qwen Code');await wait('Claude Code');await wait('Cursor');await wait('Codex')
 assert.equal(await p.locator('[data-act=take]').count(),1)
 assert.equal(await p.locator('[data-act=returnPrompt]').count(),3)
 await screen('events')
 await action('pause');await wait('已暂停')
 await action('pause');await wait('正在跟踪')
 await action('projectInfo');await selectDir(proj2)
 await action('project');await action('continue');await wait('其他项目')
 assert.ok(!((await p.locator('body').innerText()).includes('验证订单')))
 await action('disconnect');await action('continue');await wait('开始验收')
 assert.deepEqual(errors,[])
 console.log('四种客户端来源事件、命令行前后验证、撤权暂停与换项目均通过')
}catch(e){
 if(p){await screen('failure').catch(()=>{});console.error((await p.locator('body').innerText()).slice(-510));console.error(errors)}
 throw e
}finally{await app?.close();await rm(scratch,{recursive:true,force:true,maxRetries:3})}

