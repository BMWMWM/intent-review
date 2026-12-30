import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, link, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { paths, preview, apply, remove } from '../tracker/integration.mjs'
import { setup } from '../tracker/setup.mjs'

const command = "'/应用 程序/验收助手' --bridge"
const moved = "'/新位置/验收助手' --bridge"
const integration = (name, fn) => test(name,{skip:!process.getuid},fn)
async function fixture(t,source='codex') {
  const base = await mkdtemp(join(tmpdir(),'review-hook-'))
  t.after(()=>rm(base,{force:true,recursive:true}))
  const root = join(base,"甲 ' 乙"), file = join(root,paths[source]), dir = dirname(file)
  await mkdir(root)
  const write = async data => {
    await mkdir(dir,{recursive:true})
    await writeFile(file,typeof data === 'string' ? data : JSON.stringify(data))
  }
  const read = async () => JSON.parse(await readFile(file,'utf8'))
  const generated = JSON.parse(setup(source,root,command))
  const inspect = previous => preview(root,source,command,previous)
  const install = async previous => apply(root,source,command,(await inspect(previous)).revision,previous)
  const uninstall = async receipt => remove(root,source,receipt,(await inspect(receipt)).revision)
  return {base,root,file,dir,generated,write,read,inspect,install,uninstall}
}

for (const source of ['codex','claude','qwen','cursor']) {
  integration(source+' 预览只读，首次合并与官方模板一致，重复接入幂等，移动后可更新并撤销', async t=>{
    const {root,file,dir,generated,read,inspect,install,uninstall} = await fixture(t,source)
    const first = await inspect()
    assert.equal(first.state,'missing')
    assert.equal(first.path,paths[source])
    assert.deepEqual(first.added,Object.keys(generated.hooks))
    assert.deepEqual(await readdir(root),[])
    const receipt = await install()
    assert.deepEqual(await read(),generated)
    assert.equal((await stat(file)).mode & 0o777,0o600)
    const current = await inspect(receipt)
    assert.equal(current.state,'ready')
    assert.equal(current.managed,true)
    assert.deepEqual(await install(receipt),receipt)
    assert.equal((await inspect(receipt)).revision,current.revision)
    const update = await preview(root,source,moved,receipt)
    assert.equal(update.state,'partial')
    assert.deepEqual(update.updated,current.events)
    const next = await apply(root,source,moved,update.revision,receipt)
    assert.deepEqual(await read(),JSON.parse(setup(source,root,moved)))
    await uninstall(next)
    assert.deepEqual(await readdir(dir),[])
  })

  integration(source+' 选择性补齐手动配置并保留其他命令、空数组与后续修改', async t=>{
    const {root,file,write,read,generated,inspect,install,uninstall} = await fixture(t,source)
    const [first,last] = Object.keys(generated.hooks)
    const other = {type:'command',command:'保留原有命令'}
    const custom = {settings:{secret:'不进入回执'},hooks:{
      [first]:generated.hooks[first],
      [last]:[source==='cursor'?other:{matcher:'text',hooks:[other]}],
      Other:[]
    }}
    await write(custom)
    await chmod(file,0o640)
    const seen = await inspect()
    assert.equal(seen.state,'partial')
    assert.ok(!seen.added.includes(first))
    const receipt = await install()
    assert.doesNotMatch(JSON.stringify([seen,receipt]),/不进入回执|保留原有命令/)
    assert.equal((await stat(file)).mode & 0o777,0o640)
    const merged = await read()
    assert.deepEqual(merged.hooks[first],custom.hooks[first])
    assert.deepEqual(merged.hooks[last],[...custom.hooks[last], ...generated.hooks[last]])
    await write({...merged,after:42})
    await uninstall(receipt)
    assert.deepEqual(await read(),{...custom,after:42,...(source==='cursor'?{version:1}:{})})
    await write(generated)
    const manual = await inspect()
    assert.equal(manual.state,'ready')
    assert.equal(manual.managed,false)
    assert.equal(await install(),null)
    assert.equal((await inspect()).revision,manual.revision)
    assert.equal((await preview(root,source,moved)).state,'conflict')
  })
}

integration('拒绝无效、含重复键或精度丢失的配置，不泄露内容或执行配置命令', async t=>{
  const {root,dir,file,write,inspect,generated} = await fixture(t)
  for(const text of ['','{不应泄露}', '[]', '{"hooks":1,"ho\\u006fks":{}}','{"n":9007199254740993}',
    '{"hooks":{"Stop":[{}]}}', '{"hooks":{"Stop":null}}', '{"hooks":"不可覆盖"}',
    '{"hooks":{"Stop":[{"hooks":[null]}]}}', JSON.stringify({hooks:{Stop:[...generated.hooks.Stop,...generated.hooks.Stop]}})]) {
    await write(text)
    const previewed = await inspect()
    assert.equal(previewed.state,'conflict')
    assert.doesNotMatch(previewed.message,/不应泄露/)
    await assert.rejects(apply(root,'codex',command,previewed.revision))
    assert.equal(await readFile(file,'utf8'),text)
  }
  assert.deepEqual(await readdir(dir),['hooks.json'])
  assert.equal((await preview(root,'../outside',command)).state,'conflict')
  const cursor = await fixture(t,'cursor')
  await cursor.write({version:2,hooks:{}})
  assert.equal((await cursor.inspect()).state,'conflict')
})

integration('路径与文件身份受约束，拒绝链接、嵌套仓库、替换项目与跨目录回执',async t=>{
  const {base,root,file,dir,inspect,install,uninstall} = await fixture(t)
  const other = await fixture(t)
  const old = await inspect()
  await symlink(other.root,dir,'dir')
  assert.equal((await inspect()).state,'conflict')
  await assert.rejects(apply(root,'codex',command,old.revision))
  assert.deepEqual(await readdir(other.root),[])
  await rm(dir)
  await mkdir(dir)
  const external = join(base,'protected')
  await writeFile(external,'{}')
  for(const make of [link,symlink]) {
    await make(external,file)
    assert.equal((await inspect()).state,'conflict')
    await assert.rejects(install())
    await rm(file)
  }
  assert.equal(await readFile(external,'utf8'),'{}')
  await mkdir(join(dir,'.git'))
  assert.equal((await inspect()).state,'conflict')
  await rm(join(dir,'.git'),{recursive:true})
  const receipt = await install()
  await assert.rejects(other.uninstall(receipt))
  await rename(root,join(base,'old'))
  await mkdir(root)
  await assert.rejects(uninstall(receipt))
  assert.deepEqual(await readdir(root),[])
})

integration('预览后配置变化、并发安装、用户改写助手条目均保留已有内容',async t=>{
  const {root,write,read,inspect,uninstall} = await fixture(t)
  const seen = await inspect()
  await write({mine:true})
  const current = await inspect()
  const install = rev => apply(root,'codex',command,rev)
  await assert.rejects(install(seen.revision))
  const both = await Promise.allSettled([install(current.revision),install(current.revision)])
  assert.equal(both.filter(x=>x.status==='rejected').length,1)
  const receipt = both.find(x=>x.status==='fulfilled').value
  const before = await inspect(receipt)
  const data = await read()
  assert.equal(data.mine,true)
  data.hooks.Stop[0].hooks[0].timeout++
  await write(data)
  await assert.rejects(remove(root,'codex',receipt,before.revision))
  assert.equal((await inspect(receipt)).state,'conflict')
  await assert.rejects(uninstall(receipt))
  assert.deepEqual(await read(),data)
})

integration('用户手工重建文件后，旧回执不能取得新文件或已有空列表的所有权', async t=>{
  const {install,uninstall,write,read} = await fixture(t)
  for (const data of [{},{hooks:{}},{hooks:{Stop:[]}}]) {
    const old = await install()
    await write(data)
    const repaired = await install(old)
    await uninstall(repaired)
    assert.deepEqual(await read(),data)
  }
})

integration('兼容 v0.1.0 的四种手动配置，保持原样且不认领',async t=>{
 for(const source of Object.keys(paths)){
  const f=await fixture(t,source)
  const legacy=setup(source,f.root,command,true)
  await f.write(legacy)
  const plan=await f.inspect()
  assert.equal(plan.state,'ready')
  assert.equal(plan.managed,false)
  assert.equal(await f.install(),null)
  assert.equal(await readFile(f.file,'utf8'),legacy)
 }
})

for(const source of ['codex','claude'])integration(source+' 旧托管模板只更新提交和结束通知，升级前后均可单独移除',async t=>{
  const f=await fixture(t,source)
  const custom={hooks:{Stop:[{hooks:[{type:'command',command:'保留原有命令'}]}]},metadata:'保留'}
  for(const version of [2,3])for(const upgrade of [true,false]){
    await f.write(custom)
    const receipt=await f.install()
    if(version===2)delete receipt.template
    else receipt.template=version
    const expected=await f.read()
    const old=JSON.parse(setup(source,f.root,command,version))
    old.metadata=custom.metadata
    old.hooks.Stop.unshift(custom.hooks.Stop[0])
    await f.write(old)
    const plan=await f.inspect(receipt)
    assert.equal(plan.state,'partial')
    assert.equal(plan.managed,true)
    assert.match(plan.message,/重新审核/)
    assert.deepEqual(plan.added,[])
    assert.deepEqual(plan.updated,['UserPromptSubmit','Stop'])
    assert.deepEqual(await f.read(),old)
    if(upgrade){
      const next=await f.install(receipt)
      assert.deepEqual(await f.read(),expected)
      assert.equal((await f.inspect(next)).state,'ready')
      assert.deepEqual(await f.install(next),next)
      await f.uninstall(next)
    }else await f.uninstall(receipt)
    assert.deepEqual(await f.read(),custom)
  }
})

for(const source of ['codex','claude'])integration(source+' 旧版手动配置不认领，用户改过的托管命令不覆盖',async t=>{
  const f=await fixture(t,source)
  for(const version of [2,3]){
  const old=JSON.parse(setup(source,f.root,command,version))
  await f.write(old)
  const plan=await f.inspect()
  assert.equal(plan.state,'ready')
  assert.equal(plan.managed,false)
  assert.equal(await f.install(),null)
  assert.deepEqual(await f.read(),old)
  await f.write({hooks:{Stop:old.hooks.Stop}})
  const partial=await f.install()
  assert.deepEqual(partial.events,Object.keys(old.hooks).filter(e=>e!=='Stop'))
  await f.uninstall(partial)
  assert.deepEqual(await f.read(),{hooks:{Stop:old.hooks.Stop}})
  await f.write({})
  const receipt=await f.install()
  receipt.template=version
  old.hooks.Stop[0].hooks[0].command+=' # 手工修改'
  await f.write(old)
  assert.equal((await f.inspect(receipt)).state,'conflict')
  await assert.rejects(f.install(receipt))
  await assert.rejects(f.uninstall(receipt))
  assert.deepEqual(await f.read(),old)
  }
})

integration('应用不存在时，通知命令不干扰工具或泄露路径',async t=>{
 const {execFileSync}=await import('node:child_process')
 for(const source of ['codex','claude','qwen']){
  const f=await fixture(t,source)
  for(const [key,items] of Object.entries(f.generated.hooks)){
   const result=execFileSync('/bin/sh',['-c',items[0].hooks[0].command],{encoding:'utf8',timeout:3000})
   assert.equal(result,source!=='qwen'&&['UserPromptSubmit','Stop'].includes(key)?'{}\n':'')
  }
 }
})
