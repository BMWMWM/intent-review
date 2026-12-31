import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,readFile,readdir,rename,rm,stat,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {prepareFramework,runFramework,revokeFramework,explicitJvmEntry} from '../desktop/framework.mjs'
import {runtimeFor} from '../desktop/runtime.mjs'
import {digest} from '../tracker/project.mjs'

// Real installations are opt-in. Maven and Gradle may fetch standard public
// plugins and JUnit into temporary repositories. Never use the user's repo.
const tools={pytest:process.env.IR_TEST_PYTHON,maven:process.env.IR_TEST_MAVEN,gradle:process.env.IR_TEST_GRADLE}
const run=(kind,fn)=>test(kind+' 本机发行版执行临时工程，保留新鲜通过与失败结果',{skip:!tools[kind]},fn)
const report=kind=>(kind==='maven'?'target/':'')+'验收助手-'+kind+'.xml'
const xml='<testsuite tests="1"><testcase name="无关记录"/></testsuite>'
const config={pytest:'pytest.ini',maven:'pom.xml',gradle:'build.gradle'}
async function fixture(t,kind='pytest'){
  const base=await mkdtemp(join(process.env.IR_TEST_TEMP||tmpdir(),'review-framework-'))
  const grants=[]
  t.after(async()=>{
    await Promise.all(grants.map(revokeFramework))
    await rm(base,{recursive:true,force:true})
  })
  const root=join(base,'甲 工程 #一')
  await mkdir(root)
  const write=async (name,value)=>writeFile(join(root,name),value)
  await write(config[kind],kind==='pytest'?'[pytest]\n':'')
  const prepare=async executable=>{
    const plan=await prepareFramework(root,kind,{executable})
    grants.push(plan)
    return plan
  }
  return {root,base,write,prepare,target:join(root,report(kind))}
}
async function isolatedTemp(t,base){
  const temp=join(base,'临时目录')
  await mkdir(temp)
  for(const key of ['TMPDIR','TMP','TEMP']){
    const previous=process.env[key]
    process.env[key]=temp
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous})
  }
  return temp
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
  const revoked=await f.prepare(tool)
  const pending=assert.rejects(runFramework(revoked),/取消/)
  await Promise.all([revokeFramework(revoked),revokeFramework(revoked)])
  await pending
  await assert.rejects(runFramework(revoked),/授权/)
  await assert.rejects(readFile(f.target),{code:'ENOENT'})
})

test('Maven 预览不创建目录或覆盖其他来源的报告，并拒绝已链接的构建目录',async t=>{
  const f=await fixture(t,'maven')
  await f.write('验收助手-maven.xml',xml)
  const executable=join(f.base,'unavailable','bin','mvn')
  await assert.rejects(f.prepare(executable),{code:'RUNTIME_UNAVAILABLE'})
  assert.deepEqual((await readdir(f.root)).sort(),['pom.xml','验收助手-maven.xml'])
  await mkdir(join(f.root,'target'))
  await writeFile(f.target,xml)
  await assert.rejects(f.prepare(executable),{code:'REPORT_CONFLICT'})
  assert.equal(await readFile(f.target,'utf8'),xml)
  if(process.platform==='win32')return
  await rm(join(f.root,'target'),{recursive:true})
  await symlink(f.base,join(f.root,'target'),'dir')
  await assert.rejects(f.prepare(executable),{code:'REPORT_CONFLICT'})
})

test('Maven 同项目重新授权、不同项目都隔离仓库，撤销只清理对应目录',{skip:!tools.maven},async t=>{
  const first=await fixture(t,'maven'),other=await fixture(t,'maven')
  const temp=await isolatedTemp(t,first.base)
  // Fail before reaching dependency resolution. An invalid build must never
  // look like a passing test or delete a report made by an earlier version.
  for(const f of [first,other])await f.write('pom.xml','<project>')
  const plan=await first.prepare(tools.maven)
  assert.equal(plan.reportPath,'target/验收助手-maven.xml')
  const legacy=xml+'\n<!-- intent-review '+digest(JSON.stringify([plan.worktree,'maven',xml]))+' -->\n'
  await first.write('验收助手-maven.xml',legacy)
  const replacement=await first.prepare(tools.maven)
  assert.match(replacement.warning,/旧版/)
  const separate=await other.prepare(tools.maven)
  assert.deepEqual(await readdir(temp),[])
  const dirs=new Set()
  for(const current of [plan,replacement,separate]){
    const result=await runFramework(current,{timeoutMs:300000})
    assert.equal(result.ok,false)
    assert.equal(result.report,null)
    const fresh=(await readdir(temp)).filter(n=>!dirs.has(n))
    assert.equal(fresh.length,1)
    assert.match(fresh[0],/^intent-dependencies-/)
    dirs.add(fresh[0])
  }
  assert.equal(await readFile(join(first.root,'验收助手-maven.xml'),'utf8'),legacy)
  await revokeFramework(plan)
  assert.deepEqual((await readdir(temp)).sort(),[...dirs].slice(1).sort())
  await assert.rejects(runFramework(plan),/授权/)
  await Promise.all([replacement,separate].map(revokeFramework))
  assert.deepEqual(await readdir(temp),[])
  const interrupted=await other.prepare(tools.maven)
  await assert.rejects(runFramework(interrupted,{timeoutMs:120}),/超时/)
  assert.deepEqual(await readdir(temp),[])
  const running=await other.prepare(tools.maven)
  const pending=assert.rejects(runFramework(running),/取消/)
  try{
    for(let i=0;i<100&&!(await readdir(temp)).some(n=>n.startsWith('intent-dependencies-'));i++)await delay(10)
    assert.ok((await readdir(temp)).some(n=>n.startsWith('intent-dependencies-')))
  }finally{await Promise.all([revokeFramework(running),pending])}
  assert.deepEqual(await readdir(temp),[])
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
  // A surviving worker can write only after cancellation has returned.
  // Distinct markers tell a spawn-time race from an established worker or
  // the timeout path, even if the test host was descheduled for a second.
  const waiting=tag=>`
import subprocess,sys,time
from pathlib import Path
def test_wait():
    worker = '''
from pathlib import Path
import time
Path('.child-${tag}').touch()
for _ in range(2000):
    if Path('.release-${tag}').exists():
        Path('.orphan-${tag}').touch()
        break
    time.sleep(.01)
'''
    subprocess.Popen([sys.executable,'-I','-c',worker])
    Path('.parent-${tag}').touch()
    time.sleep(20)
`
  for(const tag of ['parent','child']){
    await f.write('test_x.py',waiting(tag))
    const selected=tag==='parent'?plan:await f.prepare(tools.pytest)
    const control=new AbortController()
    const pending=assert.rejects(runFramework(selected,{signal:control.signal}),/取消/)
    await assert.rejects(runFramework(selected),/正在运行/)
    try{
      const ready='.'+tag+'-'+tag
      for(let i=0;i<300&&!(await readdir(f.root)).includes(ready);i++)await delay(25)
      assert.ok((await readdir(f.root)).includes(ready),ready)
    }finally{control.abort();await pending}
    await f.write('.release-'+tag,'')
    await assert.rejects(runFramework(selected),/授权/)
  }
  await f.write('test_x.py',waiting('timeout'))
  const slow=await f.prepare(tools.pytest)
  await assert.rejects(runFramework(slow,{timeoutMs:500}),/超时/)
  await f.write('.release-timeout','')
  await assert.rejects(runFramework(slow),/授权/)
  await delay(1100)
  assert.deepEqual((await readdir(f.root)).filter(name=>name.startsWith('.orphan')),[])
})

const pom=`<project xmlns="http://maven.apache.org/POM/4.0.0">
<modelVersion>4.0.0</modelVersion><groupId>local</groupId><artifactId>review</artifactId><version>1.0</version>
<properties><maven.compiler.release>17</maven.compiler.release></properties>
<dependencies><dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.2</version><scope>test</scope></dependency></dependencies>
</project>`
const build=`plugins { id 'java' }
repositories { mavenCentral() }
dependencies { testImplementation 'junit:junit:4.13.2' }
assert gradle.gradleUserHomeDir.parentFile.name.startsWith('intent-framework-')
def init = new File(gradle.gradleUserHomeDir, 'init.d')
init.mkdirs()
new File(init, 'must-not-load.gradle').text = 'throw new GradleException("reused settings")'`
for(const kind of ['maven','gradle']){
  test(kind+' 授权时存在的测试源码移除后拦截，保留构建目录原文件',{skip:!tools[kind]},async t=>{
    const f=await fixture(t,kind)
    const buildDir=kind==='maven'?'target':'build'
    await mkdir(join(f.root,buildDir))
    await f.write(buildDir+'/untouched.bin','原有构建产物')
    const file=kind==='maven'?'OrderTest.java':'OrderSpec.kt'
    await f.write(file,'class OrderTest {}')
    const plan=await f.prepare(tools[kind])
    await rm(join(f.root,file))
    await assert.rejects(runFramework(plan),/测试源码被移除或改名.*重新构建/)
    await assert.rejects(runFramework(plan),/授权/)
    assert.equal(await readFile(join(f.root,buildDir,'untouched.bin'),'utf8'),'原有构建产物')
    assert.deepEqual(await readdir(join(f.root,buildDir)),['untouched.bin'])
  })
  run(kind,async t=>{
    const f=await fixture(t,kind)
    const temp=await isolatedTemp(t,f.base)
    await f.write(config[kind],kind==='maven'?pom:build)
    if(kind==='gradle')await f.write('settings.gradle',"rootProject.name='review'")
    await mkdir(join(f.root,'src/test/java'),{recursive:true})
    await f.write('src/test/java/OrderTest.java',`
      import org.junit.Test;
      import static org.junit.Assert.*;
      public class OrderTest {
        @Test public void testOrder() throws Exception {
          java.io.File home=new java.io.File(System.getProperty("user.home"));
          assertTrue(home.getName().startsWith("intent-framework-"));
          if (!new java.io.File(home, ".first-use").createNewFile()) throw new IllegalStateException("reused settings");
          assertFalse("intentional failure",new java.io.File(".fail").exists());
        }
      }`)
    const path=kind==='maven'?'target/surefire-reports':'build/test-results/test'
    await mkdir(join(f.root,path),{recursive:true})
    await f.write(path+'/TEST-Old.xml',xml)
    const plan=await f.prepare(tools[kind])
    assert.equal(plan.entry,config[kind])
    assert.deepEqual(await readdir(temp),[])
    const pass=await runFramework(plan,{timeoutMs:300000})
    assert.equal(pass.ok,true,pass.error)
    assert.equal(pass.report.path,report(kind))
    if(kind==='maven')await assert.rejects(readFile(join(f.root,'验收助手-maven.xml')),{code:'ENOENT'})
    assert.match(pass.report.xml,/testOrder/)
    assert.doesNotMatch(pass.report.xml,/无关记录/)
    const caches=await readdir(temp)
    assert.equal(caches.length,1)
    assert.match(caches[0],/^intent-dependencies-/)
    const location=join(temp,caches[0])
    const module=kind==='maven'?join(location,'junit/junit/4.13.2'):
      join(location,'modules-2/files-2.1/junit/junit/4.13.2')
    const files=await readdir(module,{recursive:true})
    const dependency=files.find(f=>f.endsWith('junit-4.13.2.jar'))
    assert.ok(dependency)
    const old=await stat(join(module,dependency))
    const added='src/test/java/ExtraTest.java'
    await f.write(added,'import org.junit.Test; public class ExtraTest { @Test public void extraCheck() {} }')
    await f.write('.fail','1')
    const fail=await runFramework(plan)
    assert.equal(fail.exitCode,1)
    assert.equal(fail.confirmedVersion,true,fail.error)
    assert.match(fail.report.xml,/<failure/)
    assert.match(fail.report.xml,/intentional failure/)
    assert.match(fail.report.xml,/extraCheck/)
    assert.deepEqual(await readdir(temp),caches)
    const current=await stat(join(module,dependency))
    assert.equal(current.ino,old.ino)
    assert.equal(current.mtimeMs,old.mtimeMs)
    t.diagnostic('首轮 '+(Date.parse(pass.at)-Date.parse(pass.startedAt))+' ms，同一授权复验 '+
      (Date.parse(fail.at)-Date.parse(fail.startedAt))+' ms')
    await rename(join(f.root,added),join(f.root,'src/test/java/RenamedTest.java'))
    await assert.rejects(runFramework(plan),/测试源码被移除或改名.*重新构建/)
    assert.equal(await readFile(f.target,'utf8'),fail.report.xml)
    const classes=kind==='maven'?'target/test-classes':'build/classes/java/test'
    assert.ok((await stat(join(f.root,classes,'ExtraTest.class'))).isFile())
    assert.deepEqual(await readdir(temp),[])
    const updated=await f.prepare(tools[kind])
    await f.write(config[kind],'changed')
    await assert.rejects(runFramework(updated),/授权/)
  })
}

test('手动输入只接受本机 JVM 发行目录或完整入口，不接受命令或越级路径',{skip:process.platform==='win32'},()=>{
 assert.equal(explicitJvmEntry('maven','/opt/本机 工具/apache-maven/'),'/opt/本机 工具/apache-maven/bin/mvn')
 assert.equal(explicitJvmEntry('maven','/opt/homebrew/bin/mvn'),'/opt/homebrew/bin/mvn')
 assert.equal(explicitJvmEntry('gradle','/opt/gradle-8.13'),'/opt/gradle-8.13/bin/gradle')
 for(const value of [null,'','../mvn','//host/share','/etc/../bin/mvn','/tmp/a\nmvn','/tmp/a:b','~/bin/mvn','mvn test'])assert.throws(()=>explicitJvmEntry('maven',value))
 assert.throws(()=>explicitJvmEntry('pytest','/usr/bin/python'))
})
