import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,rm,writeFile,symlink,unlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {projectRoot,scan} from '../tracker/project.mjs'
import {addedCases,suiteOf} from '../desktop/collaboration.mjs'
import {executedMethods} from '../desktop/evidence-methods.mjs'

const java='src/test/java/com/shop/DeliveryTest.java'
const py='tests/test_shipping.py'
const report=(name,group='com.shop.DeliveryTest',status='pass')=>({name,group,status})
const unit=code=>'package com.shop;\npublic class DeliveryTest {\n'+code+'\n}\n'
const source='@Test void freeShipping() { assertEquals(0, fee(80)); }'
const python='def test_fee():\n    assert fee(80) == 0\n'

async function setup(t,before={}){
 const root=await mkdtemp(join(tmpdir(),'intent-source-method-'))
 t.after(()=>rm(root,{recursive:true,force:true}))
 const project=await projectRoot(root)
 const snapshot=()=>scan(project,new Map(),null,()=>{},()=>{})
 async function put(files){
  for(const [file,text] of Object.entries(files)){
   const path=join(root,file)
   await mkdir(dirname(path),{recursive:true})
   await writeFile(path,text)
  }
  return snapshot()
 }
 const baseline=await put(before)
 baseline.originalTests=new Map(Object.entries(before).map(([k,v])=>[k,v.replace(/\r\n?/g,'\n').trimEnd()]))
 return {put,baseline,root,read:(state,added,options)=>executedMethods(project,baseline,state,added,options)}
}

test('真实报告中的通过方法能与包、类和新增源码对应，截取到准确的闭括号',async t=>{
 const f=await setup(t)
 const wanted=`@org.junit.jupiter.api.Test
 public void multiple() throws IOException, RuntimeException {
   if (ok) { assertEquals("}", render("{")); }
   /* } */ assertEquals('}', closing());
 }`
 const state=await f.put({[java]:unit(source+'\n'+wanted+'\nvoid helper() { }')})
 const suite=suiteOf({confirmedVersion:true,complete:true,snapshot:state.snapshot,exitCode:0,report:{
  xml:'<testsuite tests="1" failures="0" errors="0" skipped="0"><testcase classname="com.shop.DeliveryTest" name="multiple()"/></testsuite>'
 }})
 assert.deepEqual(await f.read(state,addedCases({rows:[]},suite)),[{name:'multiple',body:wanted}])
 assert.deepEqual(await f.read(state,[report('multiple','DeliveryTest')]),[])
 assert.deepEqual(await f.read(state,[report('multiple','shop.DeliveryTest')]),[])
})

test('Java 注释、字面量、内部类、同名非测试方法不能伪装成执行证据',async t=>{
 const f=await setup(t)
 const state=await f.put({[java]:unit(`
 // @Test void fakeLine() { }
 /* @Test void fakeBlock() { } */
 String text="@Test void fakeText() { }";
 class Inner { @Test void hidden() { } }
 void plain() { }
 @Test void withInput(int price) { }
 ${source}`)})
 const names=['fakeLine','fakeBlock','fakeText','hidden','plain','withInput','freeShipping']
 assert.deepEqual(await f.read(state,names.map(n=>report(n))),[{name:'freeShipping',body:source}])
})

test('Python 仅截取命中的模块级函数或对应类方法，跳过文档字符串和嵌套定义',async t=>{
 const f=await setup(t)
 const target='    def test_tax(self) -> None:\n        assert tax(10) == 1'
 const state=await f.put({[py]:`"""
def test_fake():
    assert False
"""
# def test_note(): pass
def helper():
    def test_decoy(): pass
${python}
class TestDelivery:
${target}

    def test_plain(self): pass
`})
 const rows=['test_fake','test_note','test_decoy','test_fee','test_tax'].map(n=>report(n,'tests.test_shipping'))
 rows.push(report('test_plain','test_shipping.TestOther'))
 assert.deepEqual(await f.read(state,rows),[{name:'test_fee',body:python.trimEnd()}])
 for(const group of ['test_shipping.TestDelivery','tests.test_shipping.TestDelivery']){
  assert.deepEqual(await f.read(state,[report('test_tax',group)]),[{name:'test_tax',body:target}])
 }
 assert.deepEqual(await f.read(state,[report('test_fee','other.test_shipping')]),[])
})

test('追加方法只用经过核对的新增部分，不取旧方法或重写后的同名方法',async t=>{
 const f=await setup(t,{[java]:unit(source).replaceAll('\n','\r\n'),[py]:python})
 const method='@Test void added() { assertEquals(6, fee(12)); }'
 const another='def test_small(): assert fee(12) == 6'
 const state=await f.put({[java]:unit(source+'\n'+method),[py]:python+'\n'+another})
 const rows=[report('freeShipping'),report('added'),report('test_fee','test_shipping'),report('test_small','test_shipping')]
 assert.deepEqual(await f.read(state,rows),[{name:'added',body:method},{name:'test_small',body:another}])
 f.baseline.originalTests.delete(py)
 assert.deepEqual(await f.read(state,rows),[{name:'added',body:method}])
 const rewritten=await f.put({[java]:unit(method)})
 assert.deepEqual(await f.read(rewritten,rows),[])
})

test('缺少运行身份、同名冲突、已跳过和未通过的用例没有有效证据',async t=>{
 const f=await setup(t)
 const state=await f.put({[java]:unit(source),[py]:python+python})
 for(const status of ['failure','error','skipped','unknown']){
  assert.deepEqual(await f.read(state,[report('freeShipping',undefined,status)]),[])
 }
 assert.deepEqual(await f.read(state,[report('freeShipping','')]),[])
 assert.deepEqual(await f.read(state,[report('test_fee','tests.test_shipping')]),[])
 assert.deepEqual(await f.read(state,[report('freeShipping'),report('freeShipping()')]),[])
 assert.deepEqual(await f.read(state,[{...report('freeShipping'),id:'unrelated'}]),[])
 assert.deepEqual(await f.read(await f.put({['module/'+java]:unit(source)}),[report('freeShipping')]),[])
})

test('未变更源码、业务文件、错位项目、过期哈希、替换链接与超大文件均不采信',async t=>{
 const f=await setup(t,{[py]:python})
 const rows=[report('freeShipping'),report('test_fee','test_shipping')]
 const state=await f.put({[java.replace('src/test','src/main')]:unit(source),'shipping.py':python})
 assert.deepEqual(await f.read(state,rows),[])
 const normal=await f.put({[java]:unit(source)})
 assert.deepEqual(await f.read({...normal,worktree:'elsewhere'},rows),[])
 await f.put({[java]:unit(source+'\n')})
 assert.deepEqual(await f.read(normal,rows),[])
 const large=await f.put({[java]:unit(' '.repeat(300000)+source)})
 assert.deepEqual(await f.read(large,rows),[])
 await unlink(join(f.root,java))
 await symlink(join(f.root,java.replace('src/test','src/main')),join(f.root,java))
 assert.deepEqual(await f.read(normal,rows),[])
})

const local='private final LibraryBranchId local = new LibraryBranchId(UUID.randomUUID());'
const book='private final AvailableBook localBook = new AvailableBook(new BookId(UUID.randomUUID()), BookType.Circulating, local, Version.zero());'
const declaration='@Test void branchRule() { check(localBook); }'
const passed=[report('branchRule')]
const fieldOptions={fields:true}

test('启用夹具上下文时只补入同类顶层不可重新赋值的构造和枚举，默认结果不变',async t=>{
 const f=await setup(t)
 const state=await f.put({[java]:unit([
   local,book,'private final HoldDuration open = HoldDuration.openEnded();',declaration
 ].join('\n'))})
 const method={name:'branchRule',body:declaration}
 const fields=[local,book,'private final HoldDuration open = HoldDuration.openEnded();']
   .map(s=>s.slice('private final '.length)).join('\n')
 assert.deepEqual(await f.read(state,passed),[method])
 assert.deepEqual(await f.read(state,passed,{fields:1}),[method])
 assert.deepEqual(await f.read(state,passed,fieldOptions),[{...method,fields}])
})

test('夹具字段不采信注释、字面量、内部类、辅助方法内声明、同文件其他类和非只读字段',async t=>{
 const f=await setup(t)
 const state=await f.put({[java]:unit(`
  /* private final Access role = Access.Admin; */
  // private final Branch branch = new Branch();
  private final String marker = "private final Book fixture = new Book();";
  class Inner { private final Object nested = new Object(); }
  private final Object helper() { final Object object = new Object(); return object; }
  private Item mutable = new Item();
  private static final Item shared = new Item();
  protected final Item exposed = new Item();
  ${local}
  ${declaration}
 `)+'class Other { private final int count = 10; }'})
 assert.deepEqual(await f.read(state,passed,fieldOptions),[
  {name:'branchRule',body:declaration,fields:local.slice('private final '.length)}])
})

test('动态计算、未核对的引用、重新赋值、遮蔽和修改夹具时仍可独立抽取测试方法',async t=>{
 const f=await setup(t)
 for(const fixture of [
  'private final Book localBook = condition ? open : closed;',
  'private final Book localBook = factory.create();',
  'private final Book localBook = new Book(branch);',
  'private final Book localBook = new Book(change());',
  'private final Book localBook = new Book().setType(BookType.Restricted);',
  'private final Book localBook = new Book(); void prepare(){ localBook.setType(BookType.Restricted); }',
  'private final Book localBook = new Book(); void prepare(){ this.localBook = other; }',
  'private final Book localBook = new Book(); void helper(){ Book localBook = other; }',
  'private final Book localBook = new Book(); private final Book localBook = new Book();',
  'private final Book localBook = '+'new Book('.repeat(18)+'1'+')'.repeat(18)+';',
  Array.from({length:17},(_,i)=>'private final int a'+i+' = '+i+';').join('\n')
 ]){
  const state=await f.put({[java]:unit(fixture+'\n'+declaration)})
  assert.deepEqual(await f.read(state,passed,fieldOptions),[
   {name:'branchRule',body:declaration,fields:''}],fixture)
 }
})

test('原测试类末尾追加方法可以沿用已核对的字段，Python 不接收 Java 夹具',async t=>{
 const f=await setup(t,{[java]:unit(local+'\n'+source)})
 const state=await f.put({[java]:unit(local+'\n'+source+'\n'+declaration),[py]:python})
 const methods=await f.read(state,[...passed,report('test_fee','test_shipping')],fieldOptions)
 assert.deepEqual(methods,[{name:'branchRule',body:declaration,fields:local.slice('private final '.length)},
  {name:'test_fee',body:python.trimEnd()}])
})
