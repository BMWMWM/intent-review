import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtemp,mkdir,readFile,writeFile,stat,chmod,rm,readdir,symlink,link} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {presence} from '../desktop/presence.cjs'

const a='a'.repeat(64),b='b'.repeat(64)
const fileName='project-presence.json'
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'review-presence-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const dir=join(root,'profile')
  return {root,dir,file:join(dir,fileName),owner:presence(dir),reader:presence(dir)}
}

test('运行标记只包含进程、项目摘要、关闭集合和暂停状态，同一项目可恢复，其他项目不唤醒',async t=>{
  const {dir,file,owner,reader}=await fixture(t)
  assert.equal(reader.allows(a),true)
  assert.equal(owner.update(a,new Set(),false),true)
  assert.equal(reader.allows(a),true)
  assert.equal(reader.allows(b),false)
  assert.equal(owner.update(a,new Set(),true),true)
  assert.equal(reader.allows(a),false)
  assert.equal(reader.allows(b),false)
  assert.equal(owner.update(null,new Set([a]),false),true)
  assert.equal(reader.allows(a),false)
  assert.equal(reader.allows(b),true)
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')),{pid:process.pid,worktree:null,closed:[a],paused:false})
  if(process.getuid)assert.equal((await stat(file)).mode&0o777,0o600)
  assert.deepEqual(await readdir(dir),[fileName])
  assert.equal(owner.update(b,new Set([a]),false),true)
  assert.equal(reader.allows(b),true)
  assert.equal(owner.clear(),true)
  assert.equal(owner.clear(),true)
  assert.deepEqual(await readdir(dir),[])
  assert.equal(reader.allows(a),true)
})

test('不能清除或覆盖其他活跃实例，进程退出残留标记不阻止下次合法唤醒',async t=>{
  const {dir,owner}=await fixture(t)
  const helper=fileURLToPath(new URL('../desktop/presence.cjs',import.meta.url))
  const script='const p=require(process.argv[1]).presence(process.argv[2]);'+
    'process.stdout.write(String(p.update(process.argv[3],new Set(),true)));process.stdin.resume()'
  const child=spawn(process.execPath,['-e',script,helper,dir,a],{stdio:['pipe','pipe','ignore']})
  t.after(()=>{if(child.exitCode===null)child.kill()})
  const ended=once(child,'exit')
  const [ready]=await once(child.stdout,'data')
  assert.equal(ready.toString(),'true')
  assert.equal(owner.allows(a),false)
  assert.equal(owner.update(b,new Set(),false),false)
  assert.equal(owner.clear(),false)
  child.stdin.end()
  await ended
  assert.equal(owner.allows(a),true)
  assert.equal(owner.update(b,new Set(),false),true)
  assert.equal(owner.allows(a),false)
  assert.equal(owner.allows(b),true)
})

test('拒绝链接及宽松权限，不读写外部文件，写入失败只返回 false',{skip:!process.getuid},async t=>{
  const {root,dir,file,owner}=await fixture(t)
  const other=join(root,'elsewhere'),target=join(other,fileName)
  await mkdir(other)
  const original=JSON.stringify({pid:process.pid,worktree:b,closed:[],paused:false})
  await writeFile(target,original,{mode:0o600})
  const denied=()=>{
    assert.equal(owner.update(a,new Set(),false),false)
    assert.equal(owner.allows(b),false)
    assert.equal(owner.clear(),false)
  }
  await symlink(other,dir,'dir')
  denied()
  await rm(dir)
  await mkdir(dir)
  for(const attach of [link,symlink]){
    await attach(target,file)
    denied()
    assert.equal(await readFile(target,'utf8'),original)
    await rm(file)
  }
  await writeFile(file,original)
  await chmod(file,0o644)
  denied()
  await chmod(file,0o600)
  await chmod(dir,0o777)
  denied()
  assert.deepEqual(await readdir(dir),[fileName])
})

test('拒绝非摘要、异常进程号、损坏或超大标记，错误不能破坏已保存状态',async t=>{
  const {dir,file,owner}=await fixture(t)
  assert.equal(owner.update(a,new Set([b]),false),true)
  const original=await readFile(file,'utf8')
  for(const arg of ['',42,'../不可写',{},'a'.repeat(63)]){
    assert.equal(owner.update(arg,new Set(),false),false)
    assert.equal(owner.allows(arg),false)
  }
  assert.equal(owner.update(a,new Set(['禁止保留的路径']),false),false)
  assert.equal(await readFile(file,'utf8'),original)
  for(const value of ['{','x'.repeat(310000),JSON.stringify({...JSON.parse(original),pid:-1}),
    JSON.stringify({...JSON.parse(original),closed:'非法数据'})]){
    await writeFile(file,value)
    assert.equal(owner.allows(a),false)
    assert.equal(owner.update(a,new Set(),false),false)
    assert.equal(owner.clear(),false)
  }
  assert.deepEqual(await readdir(dir),[fileName])
})
