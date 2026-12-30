import test from 'node:test'
import assert from 'node:assert/strict'
import {link,mkdir,mkdtemp,readFile,readdir,rm,stat,symlink,utimes,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {archive} from '../desktop/archive.cjs'
import {statusOf} from '../code/engine.mjs'

const tree='a'.repeat(64),other='b'.repeat(64),snapshot='c'.repeat(64),hash='d'.repeat(64),extra='e'.repeat(64)
const file='订单/导出.js'
const now={worktree:tree,complete:true,snapshot,files:{[file]:hash,'无关.js':extra}}
const day=86400000
const excluded='不应保存的原始内容'
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'review-history-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const dir=join(root,'review-history')
  const name=(key=tree)=>join(dir,key+'.json')
  const read=async()=>JSON.parse(await readFile(name(),'utf8'))
  const write=async data=>writeFile(name(),JSON.stringify(data))
  return {root,dir,name,read,write,store:archive(root)}
}
function row(paths=[file],worktree=tree){
  const at=new Date().toISOString()
  const binding={id:'关联',test:'仅导出本部门',paths,path:'测试/结果.xml',waiting:true,grant:excluded}
  const item={generation:binding.id,runId:'本轮',state:'已验证',reason:'核对通过',at,test:binding.test,paths,
    ref:{...now,worktree,raw:excluded},xml:excluded,log:excluded}
  return {id:'要求',title:'按部门导出',source:'手工登记',at,retired:'',binding,history:[item],
    orig:excluded,runner:excluded,authorization:excluded,events:[excluded]}
}

test('只保留当前项目每项最近十五条验收摘要，不留授权、原文、报告、手工记录或无关文件哈希',async t=>{
  const {store,root,dir,name}=await fixture(t)
  assert.equal(store.get(tree),null)
  assert.deepEqual(await readdir(root),[])
  const input=row()
  input.title+='\n密码=口令原文'
  const first=input.history[0]
  input.history=Array.from({length:18},(_,i)=>({...first,runId:'记录'+i}))
  input.history.push({...first,note:excluded},{...first,ref:{...now,worktree:other}},{...first,state:'未知状态'})
  const start=Date.now()
  store.save(tree,[input])
  const raw=await readFile(name(),'utf8')
  assert.ok(!raw.includes(excluded))
  assert.ok(!raw.includes(extra))
  assert.doesNotMatch(raw,/口令原文|无关.js|未知状态/)
  assert.deepEqual(await readdir(dir),[tree+'.json'])
  if(process.platform!=='win32')assert.equal((await stat(name())).mode&0o777,0o600)
  const {rows,saved}=archive(root).get(tree)
  assert.ok(saved>=start&&saved<=Date.now())
  assert.equal(rows[0].title,'按部门导出 已隐藏')
  assert.equal(rows[0].binding.waiting,false)
  assert.deepEqual(rows[0].history.map(h=>h.runId),input.history.slice(3,18).map(h=>h.runId))
  assert.deepEqual(rows[0].history[0].ref.files,{[file]:hash})
  assert.equal(statusOf(rows[0],now).state,'已验证')
  assert.equal(statusOf(rows[0],{...now,snapshot:extra}).state,'已验证')
  assert.equal(statusOf(rows[0],{...now,files:{[file]:extra}}).state,'需复验')
  assert.equal(statusOf(rows[0],{...now,worktree:other}).state,'待补证')
})

test('显式空范围表示整个项目，保留关联和已验证状态，任何快照变化均需复验',async t=>{
  const {store}=await fixture(t)
  const input=row([])
  delete input.history[0].ref.files
  store.save(tree,[input])
  const item=store.get(tree).rows[0]
  assert.deepEqual(item.binding.paths,[])
  assert.deepEqual(item.history[0].ref.files,{})
  assert.equal(item.history[0].ref.complete,true)
  assert.equal(statusOf(item,now).state,'已验证')
  assert.equal(statusOf(item,{...now,snapshot:extra}).state,'需复验')
  assert.equal(statusOf(item,{...now,complete:false}).state,'需复验')
})

test('旧数据读取时重新脱敏，拒绝将缺失范围、错误摘要、其他关联的结果恢复为已验证',async t=>{
  const {store,read,write}=await fixture(t)
  store.save(tree,[row()])
  const good=await read()
  for(const corrupt of [
    h=>{delete h.paths},h=>{h.paths=[]},h=>{h.paths=['../导出.js']},h=>{h.test='不同的用例'},
    h=>{h.ref.complete='true'},h=>{h.ref.files={}},h=>{h.ref.files[file]='无效摘要'},
    h=>{h.ref.snapshot='无效快照'},h=>{delete h.ref.files}
  ]){
    const data=structuredClone(good),item=data.rows[0]
    item.orig=excluded
    item.source='Bearer ABCDEFGHIJKLMNOP'
    corrupt(item.history[0])
    await write(data)
    const saved=store.get(tree).rows[0]
    assert.doesNotMatch(JSON.stringify(saved),/不应保存|ABCDEFGHIJKLMNOP/)
    assert.equal(saved.history[0].ref.complete,false)
    assert.equal(statusOf(saved,now).state,'待补证')
  }
  for(const missing of [undefined,null,'',false,['../上层.js'],['/绝对路径.js']]){
    const input=row([])
    input.binding.paths=missing
    store.save(tree,[input])
    const saved=store.get(tree).rows[0]
    assert.equal(saved.binding,null)
    assert.equal(statusOf(saved,now).state,'待补证')
    const whole=row([])
    whole.history[0].paths=missing
    store.save(tree,[whole])
    assert.equal(statusOf(store.get(tree).rows[0],now).state,'待补证')
  }
})

test('不同项目保存、读取和清除相互独立，不接受伪造的版本、项目或保存时间',async t=>{
  const {store,read,write}=await fixture(t)
  store.save(tree,[row()])
  const good=await read()
  assert.equal(store.get(other),null)
  store.save(other,[{...row([],other),title:'其他项目'}])
  for(const bad of [{schema:2},{worktree:other},{saved:Date.now()+day},{saved:'时间文本'},{saved:{raw:excluded}},{saved:undefined}]){
    await write({...good,...bad})
    assert.throws(()=>store.get(tree))
  }
  for(const invalid of ['../上层',tree+'.json','',42]){
    assert.throws(()=>store.get(invalid))
    assert.throws(()=>store.clear(invalid))
    assert.throws(()=>store.save(invalid,[row()]))
  }
  store.clear(tree)
  assert.equal(store.get(tree),null)
  assert.equal(store.get(other).rows[0].title,'其他项目')
})

test('启动清理只删除超过三十天的项目档案，读取时按内部保存时间再次核对',async t=>{
  const {store,name,dir,write,read}=await fixture(t)
  store.save(tree,[row()])
  store.save(other,[row([],other)])
  const old=new Date(Date.now()-31*day),recent=new Date(Date.now()-29*day)
  const outside=join(dir,'其他资料.json')
  await writeFile(outside,'保留')
  await utimes(outside,old,old)
  await utimes(name(other),old,old)
  await utimes(name(),recent,recent)
  store.prune()
  assert.equal(await readFile(outside,'utf8'),'保留')
  assert.equal(store.get(other),null)
  assert.equal(store.get(tree).rows.length,1)
  await write({...await read(),saved:old.valueOf()})
  assert.equal(store.get(tree),null)
  await assert.rejects(stat(name()),{code:'ENOENT'})
})

test('过量或缺损记录不可覆盖现有摘要，过大的本机档案拒绝读取',async t=>{
  const {store,name}=await fixture(t)
  store.save(tree,[row()])
  const original=await readFile(name(),'utf8')
  assert.throws(()=>store.save(tree,Array(501).fill(row())))
  assert.throws(()=>store.save(tree,[{id:'没有标题'}]))
  const large=row(Array.from({length:1000},(_,i)=>'一'.repeat(600)+i+'.js'))
  assert.throws(()=>store.save(tree,[large]))
  assert.equal(await readFile(name(),'utf8'),original)
  await writeFile(name(),' '.repeat(3*1024*1024+1))
  assert.throws(()=>store.get(tree))
})

test('不跟随目录链接、文件软链接或硬链接，不改动链接指向的其他资料',{skip:process.platform==='win32'},async t=>{
  for(const make of [symlink,link,null]){
    const {store,name,root,dir}=await fixture(t)
    const outside=join(root,'外部')
    await mkdir(outside)
    const external=join(outside,tree+'.json')
    await writeFile(external,'原文')
    if(make){await mkdir(dir);await make(external,name())}
    else await symlink(outside,dir,'dir')
    assert.throws(()=>store.get(tree))
    assert.throws(()=>store.save(tree,[row()]))
    assert.throws(()=>store.clear(tree))
    assert.equal(await readFile(external,'utf8'),'原文')
  }
})

test('只有仍受跟踪且存在有效关联的 XML 才可恢复，取消跟踪后不再打开',async t=>{
  const {store,read,write}=await fixture(t)
  const item=row()
  store.save(tree,[item],item.binding.path)
  assert.equal(store.get(tree).report,item.binding.path)
  for(const report of ['别的.xml','../离开.xml','文件.js',undefined]){
    await write({...await read(),report})
    assert.equal(store.get(tree).report,'')
  }
  store.save(tree,[item])
  assert.equal(store.get(tree).report,'')
  store.save(tree,[{...item,retired:'取消'}],item.binding.path)
  assert.equal(store.get(tree).report,'')
})

test('跳过绑定的选择仅按当前项目相对路径恢复，外部路径不会保留',async t=>{
  const {store}=await fixture(t)
  store.save(tree,[{...row(),binding:null,skipReport:'结果.xml'}])
  assert.equal(store.get(tree).rows[0].skipReport,'结果.xml')
  store.save(tree,[{...row(),binding:null,skipReport:'../结果.xml'}])
  assert.equal(store.get(tree).rows[0].skipReport,undefined)
})
