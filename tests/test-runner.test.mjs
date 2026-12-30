import test from 'node:test'
import assert from 'node:assert/strict'
import {link,mkdir,mkdtemp,readFile,readdir,rename,rm,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {isAbsolute,join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {prepare, run} from '../desktop/test-runner.mjs'
import {EventEmitter} from 'node:events'
import {treeCancellation} from '../desktop/process-tree.mjs'
import {digest, projectRoot, scan} from '../tracker/project.mjs'

const xml = '<testsuite tests="1"><testcase name="导出"/></testsuite>'
const report = '本次 结果.xml'
const emit = (text=xml) => 'import {writeFile} from "node:fs/promises";await writeFile('+JSON.stringify(report)+','+JSON.stringify(text)+');'
async function fixture(t,source=emit(),ext='mjs') {
  const base = await mkdtemp(join(tmpdir(),'review-runner-'))
  t.after(()=>rm(base,{recursive:true,force:true}))
  const root = join(base,'甲 项目')
  const dir = join(root,'脚本')
  const file = join(dir,'--运行 #$() ;.'+ext)
  await mkdir(dir,{recursive:true})
  await writeFile(file,source)
  const output = join(root,report)
  const plan = () => prepare(root,file,output)
  return {base,root,dir,file,output,plan}
}

test('只运行选定的本机脚本，支持相对导入、中文特殊路径和首次生成报告，不继承环境或输出',async t=>{
  const f = await fixture(t,`
    import {writeFile} from 'node:fs/promises'
    import {xml} from './业务.mjs'
    if (process.env.TEST_RUNNER_PRIVATE || process.env.NODE_OPTIONS || process.env.INTENT_REVIEW_RUN) process.exit(5)
    if (process.argv.length !== 2 || process.execArgv.length !== 0) process.exit(6)
    console.error('不应出现的脚本输出')
    await writeFile('${report}',xml)
  `)
  await writeFile(join(f.dir,'业务.mjs'),'export const xml = '+JSON.stringify(xml))
  const plan = await f.plan()
  assert.ok(Object.isFrozen(plan))
  assert.equal(plan.entry,'脚本/--运行 #$() ;.mjs')
  assert.equal(plan.reportPath,report)
  assert.equal(plan.runtimeLabel,'Node.js '+process.versions.node)
  assert.equal(plan.runtimePath,process.execPath)
  await assert.rejects(run({...plan}),/授权/)
  await assert.rejects(run(null),/授权/)
  const env = {TEST_RUNNER_PRIVATE:'只保存在宿主',NODE_OPTIONS:'--require=缺失的模块'}
  for (const [name,value] of Object.entries(env)) {
    const previous = process.env[name]
    t.after(()=>{if (previous === undefined) delete process.env[name]; else process.env[name]=previous})
    process.env[name] = value
  }
  const result = await run(plan)
  assert.equal(result.ok,true,result.error)
  assert.equal(result.exitCode,0)
  assert.equal(result.report.xml,xml)
  assert.equal(result.report.hash,digest(xml))
  assert.equal(result.report.path,report)
  const state = await scan(await projectRoot(f.root),new Map(),null,()=>{},()=>{})
  assert.equal(result.worktree,state.worktree)
  assert.equal(result.snapshot,state.snapshot)
  assert.deepEqual(result.files,state.files)
  assert.equal(result.complete,true)
  assert.equal(result.confirmedVersion,true)
  assert.doesNotMatch(JSON.stringify(result),/不应出现的脚本输出|只保存在宿主/)
  assert.equal((await run(plan)).ok,true)
})

for (const ext of ['js','cjs']) {
  test(ext+' 可直接作为主模块执行，非零退出且有本次的失败报告时仍保留证据',async t=>{
    const failed = '<testsuite><testcase name="导出"><failure/></testcase></testsuite>'
    const f = await fixture(t,`
      if (require.main !== module) process.exit(4)
      require('node:fs').writeFileSync('${report}',${JSON.stringify(failed)})
      process.exitCode=1
    `,ext)
    await writeFile(f.output,xml)
    const result = await run(await f.plan())
    assert.equal(result.ok,false)
    assert.equal(result.exitCode,1)
    assert.equal(result.report?.xml,failed)
    assert.equal(result.confirmedVersion,true)
    assert.ok(result.error)
  })
}

test('不把旧报告、缺失、外部实体、时间异常的报告算作本次结果',async t=>{
  for (const source of ['','process.exitCode=2',emit('<!DOCTYPE testsuite><testsuite/>'),
    emit()+'import {utimes} from "node:fs/promises";await utimes("'+report+'",0,1);',
    emit()+'import {utimes} from "node:fs/promises";await utimes("'+report+'",0,Date.now()/1000+3600);']) {
    const f = await fixture(t,source)
    if (!source) await writeFile(f.output,xml)
    const receipt = await run(await f.plan())
    assert.equal(receipt.report,null)
    assert.equal(receipt.confirmedVersion,false)
    assert.equal(receipt.ok,false)
    assert.match(receipt.error,/报告/)
  }
})

test('运行中代码变化只保留报告，下一次以变化后的项目复测',async t=>{
  const f = await fixture(t,emit()+'await writeFile("业务.js","function update(){}");')
  const plan = await f.plan()
  const first = await run(plan)
  assert.equal(first.ok,false)
  assert.equal(first.report?.xml,xml)
  assert.equal(first.confirmedVersion,false)
  assert.equal(first.complete,false)
  assert.match(first.error,/变化/)
  const second = await run(plan)
  assert.equal(second.ok,true)
  assert.notEqual(first.snapshot,second.snapshot)
})

test('拒绝外部文件、回退路径、特殊文件、嵌套项目、脚本命令和非测试报告',async t=>{
  const {base,root,dir,file,output,plan} = await fixture(t)
  const external = join(base,'外部.mjs')
  await writeFile(external,emit())
  for (const path of [external,'脚本/../运行.mjs','.目录/运行.mjs','node 运行.mjs && 其他命令','脚本.sh',null]) {
    await assert.rejects(prepare(root,path,output))
  }
  for (const path of [join(base,'外部.xml'),'../外部.xml','.git/报告.xml','pom.xml','报告.txt',null]) {
    await assert.rejects(prepare(root,file,path))
  }
  await writeFile(file,' '.repeat(2*1024*1024+1))
  await assert.rejects(plan())
  await writeFile(file,emit())
  await mkdir(join(dir,'.git'))
  await assert.rejects(plan())
  await assert.rejects(readFile(output))
})

test('脚本变化立即失效，恢复原文后仍需重新授权，替换整个项目亦不可运行',async t=>{
  const f = await fixture(t)
  const first = await f.plan()
  await writeFile(f.file,emit()+'process.exitCode=7')
  await assert.rejects(run(first),/重新选择并授权/)
  await writeFile(f.file,emit())
  await assert.rejects(run(first),/授权/)
  const second = await f.plan()
  await rename(f.root,join(f.base,'旧目录'))
  await mkdir(f.dir,{recursive:true})
  await writeFile(f.file,emit())
  await assert.rejects(run(second),/授权/)
  await assert.rejects(readFile(f.output))
})

test('拒绝授权前后的软硬链接及指向外部的父目录',{skip:process.platform==='win32'},async t=>{
  for (const make of [link,symlink]) {
    const f = await fixture(t)
    const first = await f.plan()
    const original = join(f.base,'原文.mjs')
    await rename(f.file,original)
    await make(original,f.file)
    await assert.rejects(f.plan())
    await assert.rejects(run(first))
    await rm(f.file)
    await rename(original,f.file)
    const second = await f.plan()
    const outside = join(f.base,'其他.xml')
    await writeFile(outside,xml)
    await make(outside,f.output)
    await assert.rejects(f.plan())
    await assert.rejects(run(second))
    assert.equal(await readFile(outside,'utf8'),xml)
    const target = join(f.root,'外部')
    await symlink(f.base,target,'dir')
    await assert.rejects(prepare(f.root,f.file,'外部/尚无.xml'))
    await assert.rejects(prepare(f.root,'外部/其他.mjs',report))
  }
})

test('项目内并发互斥，取消、预先取消和超时均能终止测试并释放运行锁',async t=>{
  const f = await fixture(t,`
    import {writeFile} from 'node:fs/promises'
    await writeFile('.开始','')
    setTimeout(()=>writeFile('${report}',${JSON.stringify(xml)}),1000)
  `)
  const first = await f.plan(), other = await f.plan()
  const control = new AbortController()
  const pending = assert.rejects(run(first,{signal:control.signal}),/取消/)
  await assert.rejects(run(other),/正在运行/)
  try {
    for (let i=0; i<200 && !(await readdir(f.root)).includes('.开始'); i++) await delay(10)
    assert.ok((await readdir(f.root)).includes('.开始'))
  } finally {
    control.abort()
    await pending
  }
  await assert.rejects(run(other,{signal:control.signal}),/取消/)
  await assert.rejects(run(other,{timeoutMs:250}),/超时/)
  await assert.rejects(run(other),/授权/)
  await delay(1100)
  await assert.rejects(readFile(f.output))
  const quick = join(f.root,'另一入口.mjs')
  await writeFile(quick,emit())
  assert.equal((await run(await prepare(f.root,quick,report))).ok,true)
})

test('只终止正在运行的本次进程组，退出后不再按编号重发信号',{skip:process.platform==='win32'},async t=>{
  const calls=[]
  const pid=2147483601
  t.mock.method(process,'kill',(target,signal)=>{
    calls.push([target,signal])
    if(target===-(pid+1))throw Object.assign(Error(),{code:'ESRCH'})
  })
  const child=id=>Object.assign(new EventEmitter(),{pid:id,exitCode:null,signalCode:null,kill:()=>assert.fail('不能向旧编号补发信号')})
  const first=child(pid)
  const cancel=treeCancellation(first)
  cancel()
  cancel()
  first.signalCode='SIGKILL'
  first.emit('exit')
  treeCancellation(child(pid+1))()
  treeCancellation({...first,exitCode:0})()
  treeCancellation(child(process.pid))()
  treeCancellation(child(pid+2))()
  await delay(80)
  assert.deepEqual(calls,[[-pid,'SIGSTOP'],[-(pid+1),'SIGSTOP'],[-(pid+2),'SIGSTOP'],[-(pid+2),'SIGKILL']])
})

test('单文件取消后不会留下仍能写入的已启动子进程',async t=>{
  const worker=`
    const fs=require('node:fs')
    fs.writeFileSync('.child-ready','')
    const timer=setInterval(()=>{
      if(!fs.existsSync('.release'))return
      fs.writeFileSync('.orphan','')
      clearInterval(timer)
      process.exit(0)
    },10)
    setTimeout(()=>process.exit(1),20000)
  `
  const f=await fixture(t,`
    import {spawn} from 'node:child_process'
    spawn(process.execPath,['-e',${JSON.stringify(worker)}],{stdio:'ignore'})
    setTimeout(()=>{},20000)
  `)
  const plan=await f.plan(),control=new AbortController()
  const pending=assert.rejects(run(plan,{signal:control.signal}),/取消/)
  try{
    for(let i=0;i<300&&!(await readdir(f.root)).includes('.child-ready');i++)await delay(25)
    assert.ok((await readdir(f.root)).includes('.child-ready'))
  }finally{control.abort();await pending}
  await writeFile(join(f.root,'.release'),'')
  await delay(1100)
  assert.ok(!(await readdir(f.root)).includes('.orphan'))
  await assert.rejects(run(plan),/授权/)
})

const failedXML = '<testsuite><testcase name="导出"><failure/></testcase></testsuite>'
const python = `
import os, sys, time
from pathlib import Path
from 同目录 import answer
assert answer == 42 and __name__ == '__main__'
assert sys.argv == [__file__] and Path(__file__).parent.name == '脚本'
assert not any(k in os.environ for k in ('TEST_RUNNER_PRIVATE','PYTHONPATH','PYTHONHOME','JAVA_TOOL_OPTIONS','NODE_OPTIONS'))
if Path('.等待').exists():
    Path('.开始').touch()
    time.sleep(30)
failed = Path('.失败').exists()
Path('${report}').write_text('${failedXML}' if failed else '${xml}', encoding='utf-8')
sys.exit(1 if failed else 0)
`
const java = `
import java.nio.file.*;
public class Verify {
  public static void main(String[] args) throws Exception {
    if (args.length != 0) System.exit(5);
    for (String name : new String[]{"TEST_RUNNER_PRIVATE","PYTHONPATH","JAVA_HOME","JAVA_TOOL_OPTIONS","NODE_OPTIONS"})
      if (System.getenv(name) != null) System.exit(6);
    if (Files.exists(Path.of(".等待"))) {
      Files.writeString(Path.of(".开始"),"");
      Thread.sleep(30000);
    }
    boolean failed = Files.exists(Path.of(".失败"));
    Files.writeString(Path.of("${report}"),failed?${JSON.stringify(failedXML)}:${JSON.stringify(xml)});
    System.exit(failed?1:0);
  }
}
`

function isolatedEnv(t,values) {
  for (const [name,value] of Object.entries(values)) {
    const old = process.env[name]
    t.after(()=>{if (old===undefined) delete process.env[name]; else process.env[name]=old})
    process.env[name]=value
  }
}

for (const [ext,src,label] of [['py',python,'Python'],['java',java,'Java']]) {
  test(label+' 固定运行时执行单文件、保留失败回执并处理入口修改、超时和取消',async t=>{
    const f = await fixture(t,src,ext)
    if (ext==='py') await writeFile(join(f.dir,'同目录.py'),'answer=42')
    const temp = join(f.base,'临时 目录')
    await mkdir(temp)
    isolatedEnv(t,{PATH:f.dir,JAVA_HOME:f.dir,PYTHONHOME:f.dir,PYTHONPATH:f.dir,
      TEST_RUNNER_PRIVATE:'仅在父进程',JAVA_TOOL_OPTIONS:'-XX:NeverUseParentOptions',NODE_OPTIONS:'--invalid',
      TMPDIR:temp,TEMP:temp,TMP:temp})
    for (const name of ['python3','java','python.exe','java.exe']) {
      await writeFile(join(f.dir,name),'不能从项目或搜索路径加载此文件',{mode:0o700})
    }
    let plan
    try { plan = await f.plan() } catch (err) {
      if (err.code==='RUNTIME_UNAVAILABLE') return t.skip(err.message)
      throw err
    }
    assert.ok(plan.runtimeLabel.startsWith(label+' '),plan.runtimeLabel)
    assert.ok(isAbsolute(plan.runtimePath)&&!plan.runtimePath.startsWith(f.base))
    if (ext==='java') assert.ok(parseInt(plan.runtimeLabel.slice(5),10)>=11)
    else assert.match(plan.runtimeLabel,/^Python 3\./)
    await assert.rejects(run({...plan,runtimePath:f.file}),/授权/)
    const first = await run(plan)
    assert.equal(first.ok,true,first.error)
    assert.equal(first.report.xml,xml)
    assert.ok(!(await readdir(f.dir)).includes('__pycache__'))
    assert.deepEqual(await readdir(temp),[])
    await writeFile(join(f.root,'.失败'),'')
    const failed = await run(plan)
    assert.equal(failed.ok,false)
    assert.equal(failed.confirmedVersion,true)
    assert.equal(failed.exitCode,1)
    assert.equal(failed.report.xml,failedXML)
    await writeFile(f.file,src+'\n')
    await assert.rejects(run(plan),/授权/)
    await writeFile(f.file,src)
    await assert.rejects(run(plan),/授权/)

    await rm(f.output)
    await writeFile(join(f.root,'.等待'),'')
    const slow = await f.plan()
    await assert.rejects(run(slow,{timeoutMs:200}),/超时/)
    await assert.rejects(run(slow),/授权/)
    assert.deepEqual(await readdir(temp),[])
    await rm(join(f.root,'.开始'),{force:true})
    const cancellable = await f.plan(),control = new AbortController()
    const pending = assert.rejects(run(cancellable,{signal:control.signal}),/取消/)
    try {
      for (let i=0;i<500&&!(await readdir(f.root)).includes('.开始');i++) await delay(20)
      assert.ok((await readdir(f.root)).includes('.开始'))
    } finally {
      control.abort()
      await pending
    }
    await assert.rejects(run(cancellable),/授权/)
    await assert.rejects(readFile(f.output),{code:'ENOENT'})
    assert.deepEqual(await readdir(temp),[])
  })
}
