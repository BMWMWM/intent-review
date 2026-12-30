// Synthetic project and dialogs only. To run, set IR_TEST_PYTHON to an
// absolute path to an isolated interpreter with pytest already installed.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import path from 'node:path'
import {mkdtemp,mkdir,readFile,writeFile,readdir,rm} from 'node:fs/promises'
const py=process.env.IR_TEST_PYTHON
if(!py||!path.isAbsolute(py))throw Error('请通过 IR_TEST_PYTHON 指定已安装 pytest 的解释器')
const root=path.dirname(import.meta.dirname)
const require=createRequire(import.meta.url)
const {_electron}=require(require.resolve('playwright',{paths:[root,path.dirname(process.execPath)]}))
const packaged=process.argv.includes('--packaged')
const exe=packaged?path.join(root,'dist/编程验收助手.app/Contents/MacOS/编程验收助手'):require('electron')
await mkdir(path.join(root,'.cache'),{recursive:true})
const work=await mkdtemp(path.join(root,'.cache','source-ui-'))
const profile=path.join(work,'profile'),project=path.join(work,'报价')
const file=path.join(project,'pricing.py')
const opts={...process.env,HOME:work,CFFIXED_USER_HOME:work,XDG_CONFIG_HOME:work}
delete opts.ELECTRON_RUN_AS_NODE
let app,p
const logs=[]
const click=a=>p.locator('[data-act="'+a+'"]').first().click()
const wait=(msg,q='body')=>p.waitForFunction(([q,msg])=>document.querySelector(q)?.innerText.includes(msg),[q,msg],{timeout:35000})
try{
 await mkdir(project)
 const source=`def quote(total, member=False, clearance=False):
    """
    >>> quote(120, False, True)
    90
    >>> quote(40)
    40

    clearance (bool): If True, the member argument is ignored.
    """
    if clearance and not member:
        return 90
    if total >= 100:
        return total - 5
    return total
`
 await writeFile(file,source)
 await writeFile(path.join(project,'pytest.ini'),'[pytest]\n')
 await writeFile(path.join(project,'test_pricing.py'),'from pricing import quote\ndef test_small():\n    assert quote(40)==40\n')
 app=await _electron.launch({executablePath:exe,cwd:work,env:opts,args:['--disable-background-networking',...packaged?[]:['--user-data-dir='+profile,root,'--product=code']],timeout:38000})
 p=await app.firstWindow()
 p.setDefaultTimeout(18000)
 p.on('pageerror',e=>logs.push(e.message))
 await p.waitForSelector('[data-act=project]')
 await app.evaluate(({dialog},[project,py])=>{
   dialog.calls=[]
   dialog.showOpenDialog=async(_win,d)=>({canceled:false,filePaths:[d.title.includes('解释器')?py:project]})
   dialog.showMessageBox=async(_win,d)=>{
    if(d.defaultId!==1||d.cancelId!==1||!d.detail.includes(project))throw Error('授权范围不匹配')
    dialog.calls.push(d.message)
    return {response:dialog.calls.length===1?1:0}
   }
 },[project,py])
 await click('project');await click('continue');await wait('源码分析')
 await click('inspect')
 await wait('切换该选项','#sourceList')
 assert.equal(await p.locator('.sourceToggle:checked').count(),1)
 await p.click('#showRules');await wait('未找到','#sourceList')
 await p.click('#showCases');await wait('切换该选项','#sourceList')
 await click('writePlans')
 await p.waitForTimeout(250)
 assert.deepEqual((await readdir(project)).sort(),['pricing.py','pytest.ini','test_pricing.py'])
 await click('writePlans')
 await wait('已写入 1 个测试文件','#panel')
 await click('pickTool')
 await wait('共 2 项，1 项通过，1 项失败','#runNote')
 assert.deepEqual(await p.locator('.listing .badge').allTextContents(),['未通过'])
 await writeFile(file,source.replace('clearance and not member','clearance'))
 await wait('共 2 项，2 项通过，0 项失败','#runNote')
 assert.deepEqual(await p.locator('.listing .badge').allTextContents(),['已验证'])
 assert.equal((await app.evaluate(({dialog})=>dialog.calls)).length,3)
 const report=path.join(project,'验收助手-pytest.xml')
 const data=await readFile(report,'utf8')
 await writeFile(path.join(project,'pytest.ini'),'[pytest]\n# 更新配置\n')
 await wait('测试授权已停止')
 assert.equal(await readFile(report,'utf8'),data)
 assert.deepEqual(logs,[])
 console.log('源码分析、分支缺口、取消零写入、自动生成组合断言、pytest 失败与自动复验、配置变化撤权全部通过。')
} catch(e) {
 if(p&&!p.isClosed())console.error((await p.locator('body').innerText()).slice(-1100))
 console.error(logs);throw e
}finally{
 try{await app?.close()}finally{await rm(work,{recursive:true,force:true,maxRetries:4})}
}
