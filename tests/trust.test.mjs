import test from 'node:test'
import assert from 'node:assert/strict'
import {chmod,copyFile,link,mkdir,mkdtemp,readFile,readdir,rename,rm,stat,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {trustStore} from '../desktop/trust.mjs'
import {prepareFramework,revokeFramework,runFramework} from '../desktop/framework.mjs'
import {runtimeFor} from '../desktop/runtime.mjs'
import {digest,projectRoot,reportFile,scan} from '../tracker/project.mjs'
import {suiteOf} from '../desktop/collaboration.mjs'

const options={source:'codex',allowRepair:true,revision:digest('接入配置'),command:"'/本机/验收助手' --bridge"}
const testFile='test_orders.py'
const tests='def test_orders(): assert True'
const tools={pytest:process.env.IR_TEST_PYTHON,maven:process.env.IR_TEST_MAVEN,gradle:process.env.IR_TEST_GRADLE}

async function fixture(t,kind='pytest',config=true) {
  const base=await mkdtemp(join(tmpdir(),'intent-trust-'))
  const root=join(base,'订单 服务'),profile=join(base,'助手'),grants=[]
  t.after(async()=>{
    await Promise.all(grants.map(revokeFramework))
    await rm(base,{recursive:true,force:true})
  })
  await mkdir(root)
  const write=(name,data)=>writeFile(join(root,name),data)
  if(config)await write({pytest:'pytest.ini',maven:'pom.xml',gradle:'build.gradle'}[kind],kind==='pytest'?'[pytest]\n':'')
  if(kind==='pytest')await write(testFile,tests)
  else await write('OrderTest.java','class OrderTest {}')
  const executable=tools[kind]||(kind==='pytest'&&(await runtimeFor(root,'entry.py'))?.file)
  if(!executable){t.skip('未指定相应的本机工具');return {}}
  async function prepare(file=executable){
    const plan=await prepareFramework(root,kind,{executable:file})
    grants.push(plan)
    return plan
  }
  const plan=await prepare(),tree=plan.worktree
  const dir=join(profile,'framework-trust'),file=join(dir,tree+'.json'),key=join(dir,'local.key')
  const store=trustStore(profile)
  const reload=(params=options)=>trustStore(profile).restore(root,tree,params).then(r=>{
    if(r?.checked)grants.push(r.checked)
    return r
  })
  return {store,profile,plan,tree,base,dir,file,key,root,write,reload,prepare,executable}
}

test('只保存原生工程授权，按目录隔离，绑定接入修订、客户端命令和来源',async t=>{
  const f=await fixture(t)
  if(!f.plan)return
  const {store,tree,plan}=f
  assert.equal(await store.lookup(tree),null)
  await assert.rejects(stat(f.profile),{code:'ENOENT'})
  await assert.rejects(store.save({...plan},options))
  await assert.rejects(store.save(plan,{...options,source:'manual'}))
  await assert.rejects(store.save(plan,{...options,allowRepair:'true'}))
  await assert.rejects(store.lookup('../其他目录'))
  const meta=await store.save(plan,options)
  assert.deepEqual(await store.lookup(tree),meta)
  assert.equal(meta.source,'codex')
  assert.equal(meta.allowRepair,true)
  assert.equal(meta.kind,'pytest')
  const raw=await readFile(f.file,'utf8')
  assert.ok(!raw.includes(options.command)&&!raw.includes(options.revision)&&!raw.includes(tests))
  assert.ok(!Object.hasOwn(meta,'runtimePath')&&!Object.hasOwn(meta,'command'))
  for(const changed of [{source:'claude'},{command:'另一安装位置'},{revision:digest('更新')}]) {
    await assert.rejects(f.reload({...options,...changed}),/重新授权/)
  }
  const other=join(f.base,'另一个工程')
  await mkdir(other)
  await assert.rejects(store.restore(other,tree,options),/重新授权/)
  assert.equal(await store.lookup((await projectRoot(other)).worktree),null)
  await revokeFramework(plan)
  const restored=await f.reload()
  assert.equal(restored.checked.runtimePath,f.executable)
  assert.equal(restored.checked.worktree,tree)
  assert.ok(Object.isFrozen(restored.checked))
  await store.clear(tree)
  assert.equal(await f.reload(),null)
  await assert.rejects(runFramework(restored.checked),/重新授权/)
})

test('正常源码修改与新增测试允许恢复，原有或已记录的测试被移除或改名时停用',async t=>{
  const f=await fixture(t,'pytest',false)
  if(!f.plan)return
  await f.write('orders.py','business = 1')
  await f.store.save(f.plan,options)
  await f.write('orders.py','business = 2')
  await f.write(testFile,tests+'\n')
  await f.write('test_added.py','def test_new(): assert True')
  const restored=await f.reload()
  assert.equal(restored.entry,testFile)
  assert.equal(restored.checked.hash,digest(tests+'\n'))
  await rename(join(f.root,'test_added.py'),join(f.root,'test_renamed.py'))
  await assert.rejects(f.reload(),/测试源码.*重新构建/)
  await rm(join(f.root,testFile))
  await assert.rejects(f.reload())
})

test('配置文件、构建脚本和隐藏输入变化需要新授权，损坏或跨项目复制记录不能被采信',async t=>{
  const f=await fixture(t)
  if(!f.plan)return
  await f.store.save(f.plan,options)
  for(const file of ['conftest.py','setup.py','requirements.txt','.pytest.ini','tools.sh']){
    await f.write(file,'# 修改')
    await assert.rejects(f.reload(),/重新授权/)
    await rm(join(f.root,file))
  }
  const original=await readFile(f.file,'utf8')
  const data=JSON.parse(original)
  data.data.allowRepair=false
  data.data.runtimePath='/不可执行/其他程序'
  await writeFile(f.file,JSON.stringify(data))
  await assert.rejects(f.store.lookup(f.tree),/清除旧记录/)
  await assert.rejects(f.reload(),/清除旧记录/)
  await writeFile(f.file,'{损坏')
  await assert.rejects(f.reload())
  await writeFile(f.file,original)
  const foreign=join(f.base,'另一个配置')
  await mkdir(foreign)
  const other=join(foreign,'framework-trust')
  await mkdir(other,{mode:0o700})
  await copyFile(f.key,join(other,'local.key'))
  await copyFile(f.file,join(other,f.tree+'.json'))
  await assert.rejects(trustStore(foreign).lookup(f.tree))
  await f.store.clear(f.tree)
  assert.equal(await f.store.lookup(f.tree),null)
})

test('选择解释器时记录真实二进制和虚拟环境，恢复不运行解释器、启动钩子或项目代码',async t=>{
  const f=await fixture(t)
  if(!f.plan)return
  const bin=join(f.base,'环境','bin')
  await mkdir(bin,{recursive:true})
  const exe=join(bin,process.platform==='win32'?'python.exe':'python3')
  await copyFile(f.executable,exe)
  const cfg=join(f.base,'环境','pyvenv.cfg')
  await writeFile(cfg,'home = 示例\n')
  await f.write('conftest.py','raise RuntimeError("授权时不能导入项目")')
  const local=await f.prepare(exe)
  await f.store.save(local,options)
  assert.equal((await f.reload()).checked.runtimePath,exe)
  await writeFile(cfg,'home = 另一个环境')
  await assert.rejects(f.reload(),/重新授权/)
  await writeFile(cfg,'home = 示例\n')
  await writeFile(exe,'#! /bin/sh\nexit 0')
  await assert.rejects(f.reload(),/重新授权/)
  await assert.rejects(f.store.save(await f.prepare(exe),options))
})

test('拒绝宽松权限、存储目录链接、文件软硬链接和密钥替换',{skip:process.platform==='win32'},async t=>{
  const f=await fixture(t)
  if(!f.plan)return
  await f.store.save(f.plan,options)
  assert.equal((await stat(f.dir)).mode&0o777,0o700)
  for(const file of [f.file,f.key]){
    assert.equal((await stat(file)).mode&0o777,0o600)
    const original=join(f.base,'原件')
    await chmod(file,0o644)
    await assert.rejects(f.reload())
    await chmod(file,0o600)
    await link(file,original)
    await assert.rejects(f.reload())
    await rm(original)
    await rename(file,original)
    await symlink(original,file)
    await assert.rejects(f.reload())
    await assert.rejects(f.store.save(f.plan,options))
    await rm(file)
    await rename(original,file)
  }
  await chmod(f.dir,0o755)
  await assert.rejects(f.reload())
  await chmod(f.dir,0o700)
  const origin=join(f.base,'原目录')
  await rename(f.dir,origin)
  await symlink(origin,f.dir,'dir')
  await assert.rejects(f.store.clear(f.tree))
  await assert.rejects(f.reload())
  assert.equal((await readdir(origin)).length,2)
})

for(const kind of ['maven','gradle']){
  test(kind+' 发行版可重新核对，业务源码可变，隐藏配置、构建脚本或测试移除须重新授权',{skip:!tools[kind]},async t=>{
    const f=await fixture(t,kind)
    await f.store.save(f.plan,{...options,allowRepair:false})
    await f.write('Order.java','class Order {}')
    await f.write('ExtraTest.java','class ExtraTest {}')
    assert.equal((await f.reload()).allowRepair,false)
    const config=kind==='maven'?'.mvn/maven.config':'settings.gradle.kts'
    if(kind==='maven')await mkdir(join(f.root,'.mvn'))
    await f.write(config,'changed')
    await assert.rejects(f.reload())
    await rm(join(f.root,config))
    await rm(join(f.root,'ExtraTest.java'))
    await assert.rejects(f.reload(),/测试源码.*重建|测试源码.*重新构建/)
  })
}

test('仅真实成功回执可保留原始基线，报告、追踪范围、版本或后续执行变化即失效',{skip:!tools.pytest},async t=>{
  const f=await fixture(t)
  const {plan,store,root,tree}=f
  const project=await projectRoot(root)
  const current=async()=>({
    ...await scan(project,new Map(),null,()=>{},()=>{}),
    reports:[await reportFile(project,plan.reportPath)],watchReports:[plan.reportPath]
  })
  await f.write(testFile,`from pathlib import Path
import pytest
def test_orders():
    if Path('.skip').exists(): pytest.skip()
    assert not Path('.fail').exists()
`)
  const receipt=await runFramework(plan)
  assert.equal(receipt.ok,true,receipt.error)
  assert.equal(await store.remember(plan,receipt),false)
  await store.save(plan,options)
  assert.equal(await store.remember({...plan},receipt),false)
  assert.equal(await store.remember(plan,{...receipt}),false)
  assert.equal(await store.remember(plan,receipt),true)
  const raw=await readFile(f.file,'utf8')
  assert.ok(!raw.includes('test_orders')&&!raw.includes('<testcase')&&!raw.includes('<testsuite'))
  const again=trustStore(f.profile)
  const {checked}=await again.restore(root,tree,options)
  t.after(()=>revokeFramework(checked))
  const state=await current()
  const cached=await again.baseline(checked,state)
  assert.ok(cached?.cached)
  assert.equal(cached.at,receipt.at)
  assert.equal(cached.startedAt,receipt.startedAt)
  assert.equal(cached.report.hash,receipt.report.hash)
  assert.equal(suiteOf(cached).counts.total,1)
  assert.equal(await again.remember(checked,cached),false)
  for(const mutation of [{complete:false},{snapshot:digest('其他')},{worktree:digest('其他')},{reports:[]},
    {files:{}},{reports:[{...state.reports[0],hash:digest('其他')}]}]){
    assert.equal(await again.baseline(checked,{...state,...mutation}),null)
  }
  await f.write('orders.py','changed=1')
  assert.equal(await again.baseline(checked,state),null)
  await rm(join(root,'orders.py'))
  await f.write('.skip','')
  const skipped=await runFramework(checked)
  assert.equal(skipped.report,null)
  assert.equal(await again.baseline(checked,state),null)
  assert.equal(await again.remember(checked,receipt),false)
  await rm(join(root,'.skip'))
  await f.write('.fail','')
  const failed=await runFramework(checked)
  assert.equal(failed.exitCode,1)
  assert.equal(await again.remember(checked,failed),false)
  assert.equal(await again.baseline(checked,await current()),null)
  await rm(join(root,'.fail'))
  const passed=await runFramework(checked)
  assert.equal(await again.remember(checked,passed),true)
  const last=await current()
  await f.write(plan.reportPath,passed.report.xml+'\n')
  assert.equal(await again.baseline(checked,last),null)
})
