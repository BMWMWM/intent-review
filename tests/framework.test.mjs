import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,readFile,readdir,rm,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {prepareFramework,runFramework} from '../desktop/framework.mjs'
import {runtimeFor} from '../desktop/runtime.mjs'
import {digest} from '../tracker/project.mjs'

// Real installations are opt-in. Maven may fetch its standard public plugins
// and JUnit into the runner's temporary repository. Never use the user's repo.
const tools={pytest:process.env.IR_TEST_PYTHON,maven:process.env.IR_TEST_MAVEN,gradle:process.env.IR_TEST_GRADLE}
const run=(kind,fn)=>test(kind+' 本机发行版执行临时工程，保留新鲜通过与失败结果',{skip:!tools[kind]},fn)
const report=kind=>'验收助手-'+kind+'.xml'
const xml='<testsuite tests="1"><testcase name="无关记录"/></testsuite>'
const config={pytest:'pytest.ini',maven:'pom.xml',gradle:'build.gradle'}
async function fixture(t,kind='pytest'){
  const base=await mkdtemp(join(process.env.IR_TEST_TEMP||tmpdir(),'review-framework-'))
  t.after(()=>rm(base,{recursive:true,force:true}))
  const root=join(base,'甲 工程 #一')
  await mkdir(root)
  const write=async (name,value)=>writeFile(join(root,name),value)
  await write(config[kind],kind==='pytest'?'[pytest]\n':'')
  const prepare=async executable=>prepareFramework(root,kind,{executable})
  return {root,base,write,prepare,target:join(root,report(kind))}
}
async function python(t,f){
  const executable=tools.pytest||(await runtimeFor(f.root,'test.py'))?.file
  if(!executable)t.skip('本机无受支持的 Python 3。')
  return executable
}

test('仅支持三种固定框架，拒绝任意参数、相对路径、项目包装脚本和伪造计划',async t=>{
  const f=await fixture(t)
  await assert.rejects(prepareFramework(f.root,'node'))
  await assert.rejects(prepareFramework(f.root,'pytest',{args:['--version']}))
  await assert.rejects(f.prepare('python3'))
  await assert.rejects(runFramework({kind:'pytest'}),/授权/)
  for(const [kind,name] of [['maven','mvnw'],['gradle','gradlew'],['pytest','python3']]){
    await f.write(config[kind],'')
    await writeFile(join(f.root,name),'不能执行',{mode:0o700})
    await assert.rejects(prepareFramework(f.root,kind,{executable:join(f.root,name)}))
  }
  await rm(join(f.root,'pytest.ini'))
  await assert.rejects(f.prepare(),/构建文件或测试入口/)
})

test('批准的构建配置与入口不可冒用，新增配置、内容修改及取消都会撤销计划',async t=>{
  const f=await fixture(t),tool=await python(t,f)
  if(!tool)return
  const plan=await f.prepare(tool)
  assert.ok(Object.isFrozen(plan)&&Object.isFrozen(plan.guarded))
  assert.equal(plan.entry,'pytest.ini')
  assert.equal(plan.hash,digest('[pytest]\n'))
  assert.equal(plan.guarded[plan.entry],plan.hash)
  assert.equal(plan.runtimePath,tool)
  await assert.rejects(runFramework({...plan}),/授权/)
  await f.write('conftest.py','# changed')
  await assert.rejects(runFramework(plan),/授权/)
  await rm(join(f.root,'conftest.py'))
  await assert.rejects(runFramework(plan),/授权/)
  const next=await f.prepare(tool)
  await f.write('pytest.ini','[pytest]\naddopts=-q')
  await assert.rejects(runFramework(next),/授权/)
  const stopped=await f.prepare(tool),control=new AbortController()
  control.abort()
  await assert.rejects(runFramework(stopped,{signal:control.signal}),/取消/)
  await assert.rejects(runFramework(stopped),/授权/)
  await assert.rejects(readFile(f.target),{code:'ENOENT'})
})

test('拒绝同名的外部报告，拒绝链接配置，不覆盖已有内容',async t=>{
  const f=await fixture(t)
  await writeFile(f.target,xml)
  await assert.rejects(f.prepare(),{code:'REPORT_CONFLICT'})
  assert.equal(await readFile(f.target,'utf8'),xml)
  if(process.platform==='win32')return
  await rm(f.target)
  await f.write('test_x.py','def test_x(): pass')
  await rm(join(f.root,'pytest.ini'))
  const outside=join(f.base,'outside.ini')
  await writeFile(outside,'[pytest]')
  await symlink(outside,join(f.root,'pytest.ini'))
  await assert.rejects(f.prepare())
})

run('pytest',async t=>{
  const f=await fixture(t)
  await mkdir(join(f.root,'src'))
  await f.write('src/calc.py','answer=42')
  await f.write('test_math.py',`
import os
from calc import answer
def test_计算():
    assert answer == 42
    assert 'IR_FAKE_CREDENTIAL' not in os.environ
    assert os.environ['HOME'] != os.getcwd()
`)
  const old=process.env.IR_FAKE_CREDENTIAL
  process.env.IR_FAKE_CREDENTIAL='父进程标记'
  t.after(()=>{if(old===undefined)delete process.env.IR_FAKE_CREDENTIAL;else process.env.IR_FAKE_CREDENTIAL=old})
  const plan=await f.prepare(tools.pytest)
  const good=await runFramework(plan)
  assert.equal(good.ok,true,good.error)
  assert.equal(good.report.path,report('pytest'))
  assert.equal(good.report.hash,digest(await readFile(f.target)))
  assert.match(good.report.xml,/test_计算/)
  assert.equal(good.confirmedVersion,true)
  await f.write('src/calc.py','answer=4')
  const failure=await runFramework(plan)
  assert.equal(failure.ok,false)
  assert.equal(failure.exitCode,1)
  assert.equal(failure.confirmedVersion,true)
  assert.notEqual(failure.snapshot,good.snapshot)
  assert.match(failure.report.xml,/<failure/)
  await f.write('test_math.py','# no tests')
  const empty=await runFramework(plan)
  assert.equal(empty.ok,false)
  assert.equal(empty.report,null)
  assert.equal(empty.confirmedVersion,false)
  assert.equal(await readFile(f.target,'utf8'),failure.report.xml)
  assert.ok(!(await readdir(f.root)).some(n=>n.startsWith('验收助手-临时-')))
  await writeFile(f.target,xml)
  await assert.rejects(runFramework(plan),{code:'REPORT_CONFLICT'})
  assert.equal(await readFile(f.target,'utf8'),xml)
})

test('pytest 版本变化、并发、超时与取消子进程树',{skip:!tools.pytest},async t=>{
  const f=await fixture(t)
  await f.write('test_x.py','def test_x(): open("extra.py","w").write("# changed")')
  const plan=await f.prepare(tools.pytest)
  const result=await runFramework(plan)
  assert.equal(result.ok,false)
  assert.equal(result.confirmedVersion,false)
  assert.match(result.error,/变化/)
  await f.write('test_x.py',`
import subprocess,sys,time
from pathlib import Path
def test_wait():
    subprocess.Popen([sys.executable,'-I','-c','import time;time.sleep(1);open(".orphan","w").close()'])
    Path('.ready').touch()
    time.sleep(20)
`)
  const control=new AbortController()
  const pending=assert.rejects(runFramework(plan,{signal:control.signal}),/取消/)
  await assert.rejects(runFramework(plan),/正在运行/)
  try{
    for(let i=0;i<300&&!(await readdir(f.root)).includes('.ready');i++)await delay(25)
    assert.ok((await readdir(f.root)).includes('.ready'))
  }finally{control.abort();await pending}
  await assert.rejects(runFramework(plan),/授权/)
  const slow=await f.prepare(tools.pytest)
  await assert.rejects(runFramework(slow,{timeoutMs:500}),/超时/)
  await assert.rejects(runFramework(slow),/授权/)
  await delay(1100)
  assert.ok(!(await readdir(f.root)).includes('.orphan'))
})

const pom=`<project xmlns="http://maven.apache.org/POM/4.0.0">
<modelVersion>4.0.0</modelVersion><groupId>local</groupId><artifactId>review</artifactId><version>1.0</version>
<properties><maven.compiler.release>17</maven.compiler.release></properties>
<dependencies><dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.2</version><scope>test</scope></dependency></dependencies>
</project>`
const build=`plugins { id 'java' }
dependencies { testImplementation files(new File(gradle.gradleHomeDir,'lib/junit-4.13.2.jar'),new File(gradle.gradleHomeDir,'lib/hamcrest-core-1.3.jar')) }`
for(const kind of ['maven','gradle']){
  run(kind,async t=>{
    const f=await fixture(t,kind)
    await f.write(config[kind],kind==='maven'?pom:build)
    if(kind==='gradle')await f.write('settings.gradle',"rootProject.name='review'")
    await mkdir(join(f.root,'src/test/java'),{recursive:true})
    await f.write('src/test/java/OrderTest.java',`
      import org.junit.Test;
      import static org.junit.Assert.*;
      public class OrderTest {
        @Test public void testOrder() { assertFalse(new java.io.File(".fail").exists()); }
      }`)
    const path=kind==='maven'?'target/surefire-reports':'build/test-results/test'
    await mkdir(join(f.root,path),{recursive:true})
    await f.write(path+'/TEST-Old.xml',xml)
    const plan=await f.prepare(tools[kind])
    assert.equal(plan.entry,config[kind])
    const pass=await runFramework(plan)
    assert.equal(pass.ok,true,pass.error)
    assert.match(pass.report.xml,/testOrder/)
    assert.doesNotMatch(pass.report.xml,/无关记录/)
    await f.write('.fail','1')
    const fail=await runFramework(plan)
    assert.equal(fail.exitCode,1)
    assert.equal(fail.confirmedVersion,true,fail.error)
    assert.match(fail.report.xml,/<failure/)
    await f.write(config[kind],'changed')
    await assert.rejects(runFramework(plan),/授权/)
  })
}
