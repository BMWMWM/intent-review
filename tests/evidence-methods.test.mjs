import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,rm,writeFile,symlink,unlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {projectRoot,scan} from '../tracker/project.mjs'
import {addedCases,suiteOf} from '../desktop/collaboration.mjs'
import {executedMethods,javaInsertions} from '../desktop/evidence-methods.mjs'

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

test('Java 在首项、中间和尾部同时插入独立方法，保留字段、旧方法顺序及精确位置',async t=>{
 const first='@Test\n  public void start() { assertEquals("}", value()); }'
 const middle='@Test\n  public void monthStart() { /* } */ assertEquals(2, next(1)); }'
 const adjacent='@org.junit.jupiter.api.Test final void following() { if (ok) { check(); } }'
 const tail='@Test void end() throws IOException { writeCheck(); }'
 const joinMethods=(...methods)=>unit(methods.map(s=>'  '+s).join('\n\n'))
 const old=joinMethods(local,source,declaration)
 const next=joinMethods(first,local,source,middle,adjacent,declaration,tail)
 const wanted=[['start',first],['monthStart',middle],['following',adjacent],['end',tail]]
 assert.deepEqual(javaInsertions(old,next),wanted.map(([name,body])=>({name,start:next.indexOf(body),end:next.indexOf(body)+body.length})))
 const crlf=s=>s.replaceAll('\n','\r\n')
 assert.deepEqual(javaInsertions(crlf(old),crlf(next)).map(m=>crlf(next).slice(m.start,m.end)),wanted.map(([,body])=>crlf(body)))
 const f=await setup(t,{[java]:old})
 const rows=[...wanted.map(([name])=>report(name)),report('freeShipping'),report('branchRule')]
 assert.deepEqual(await f.read(await f.put({[java]:next}),rows),wanted.map(([name,body])=>({name,body})))
})

test('对齐共同的 Test 注解时按完整声明定位，保持插入前后原方法字节',()=>{
 const first='@Test\n  public void januaryEnd() { assertTrue(ok()); }'
 const last='@Test\n  public void acrossMidmonth() { assertEquals(16, adjust(14)); }'
 const extra='@Test\n  public void monthStartSunday() { assertEquals(2, adjust(1)); }'
 const old=unit('  '+first+'\n\n  '+last)
 const next=old.replace(last,extra+'\n\n  '+last)
 const hit=javaInsertions(old,next)
 assert.deepEqual(hit.map(m=>m.name),['monthStartSunday'])
 assert.equal(next.slice(hit[0].start,hit[0].end),extra)
 assert.equal(javaInsertions(old,next.replace('adjust(14)','adjust(15)')),null)
 assert.equal(javaInsertions(old,joinWrong()),null)
 function joinWrong(){return unit('  '+last+'\n\n  '+extra+'\n\n  '+first)}
})

test('拒绝夹带修改、重复名称、跳过测试、非成员插入和伪装声明',async t=>{
 const old=unit([local,'// summary // annotation',source,'void helper() { verify(); }',declaration].join('\n'))
 const fresh='@Test void additional() { assertTrue(check()); }'
 const insert=body=>old.replace(source,body+'\n'+source)
 const altered=insert(fresh)
 const bad=[
  old,altered.replace('fee(80)','fee(81)'),altered.replace(source,''),altered.replace(local,''),
  altered.replace('class DeliveryTest','class Renamed'),altered.replace('private final','private'),
  altered.replace('void helper','@Test void helper'),altered.replace('verify();','verifyOther();'),
  altered.replace('package com.shop;','package com.shop; import other.New;'),
  insert(fresh+'\n'+fresh),insert(fresh.replace('additional','freeShipping')),insert(fresh.replace('additional','helper')),
  insert('int count;\n'+fresh),insert('static { update(); }\n'+fresh),insert(fresh+'\nvoid second() {}'),
  insert('@Disabled\n'+fresh),insert('@Ignore '+fresh),insert(fresh+'\n@Disabled'),
  insert(fresh.replace('assertTrue(check());','Assumptions.assumeTrue(false);')),
  insert(fresh.replace('assertTrue(check());','return;')),insert('/* '+fresh+' */'),insert('// '+fresh),
  insert(fresh+'\n// comment'),insert('class Other { '+fresh+' }'),insert(fresh+'\n;'),
  old.replace('verify();',fresh+' verify();'),old.replace('// summary //','// summary\n'+fresh+'\n//'),
  old.replace('check(localBook);','String text = "'+fresh+'"; check(localBook);'),
  old.replace('assertEquals(0, fee(80));','assertEquals(0, fee(80)); } '+fresh+' {'),
  insert(fresh+'\n/*'),insert(fresh+'\n\\u002f\\u002f'),insert(fresh+'\n@Test void broken() {')
 ]
 for(const text of bad)assert.equal(javaInsertions(old,text),null,text)
 const f=await setup(t,{[java]:old})
 const withField=unit(old.split('\n').slice(2,-2).join('\n')+'\n'+fresh+'\nint later;')
 assert.deepEqual(await f.read(await f.put({[java]:withField}),[report('additional')]),[])
})

test('普通测试内可插入带两个覆写方法的匿名对象，仍只识别外层的新增测试',async t=>{
 const old=unit(source+'\n'+declaration)
 const method=`@Test
  public void beforeNextMonth() {
    HolidayCalendar calendar = new HolidayCalendar() {
      @Override
      public boolean isHoliday(LocalDate date) {
        if (weekend(date)) { return true; }
        return date.isBefore(end);
      }
      @java.lang.Override
      public HolidayCalendarId getId() {
        return HolidayCalendarId.of("date} @Test");
      }
    };
    assertEquals(expected, adjust(date, calendar));
  }`
 const next=old.replace(declaration,method+'\n'+declaration)
 const i=next.indexOf(method)
 assert.deepEqual(javaInsertions(old,next),[{name:'beforeNextMonth',start:i,end:i+method.length}])
 const f=await setup(t,{[java]:old})
 const state=await f.put({[java]:next})
 const names=['getId','isHoliday','freeShipping','beforeNextMonth','branchRule']
 assert.deepEqual(await f.read(state,names.map(name=>report(name))),[{name:'beforeNextMonth',body:method}])
 for(const bad of [
  next.replace('fee(80)','fee(81)'),
  next.replace('new HolidayCalendar()','buildCalendar()'),
  next.replace('@Override','@Test'),next.replace('@Override','@Override @Test'),
  next.replace('@Override','@Disabled @Override'),next.replace('@Override','int field; @Override'),
  next.replace('return true;', 'Assumptions.assumeTrue(false); return true;'),
  next.replace('return true;', 'class Extra { @Test void nested() { go(); } } return true;'),
  next.replace('assertEquals(expected','return; assertEquals(expected'),
  next.replace('assertEquals(expected','} @Override public void other() { assertEquals(expected'),
  next.replace('assertEquals(expected','} static { assertEquals(expected'),
  next.replace('@Test\n  public void beforeNextMonth','@Override\n  public void beforeNextMonth'),
  old.replace('assertEquals(0, fee(80));','assertEquals(0, fee(80)); }\n'+method+'\n{'),
  old.replace('check(localBook);',method+'\ncheck(localBook);')
 ])assert.equal(javaInsertions(old,bad),null,bad)
})

test('新文件中传统 JUnit 的公开无参方法仅供复核，仍核对类名和唯一通过结果',async t=>{
 const f=await setup(t)
 const body='public void testDeliveryArea() throws InvalidAreaException { assertEquals(0, fee(80)); }'
 const rows=[report('testDeliveryArea')]
 for(const parent of ['TestCase','junit.framework.TestCase','BillingTestCase']){
  const src=unit(body).replace('DeliveryTest {','DeliveryTest extends '+parent+' {')
  const state=await f.put({[java]:src})
  assert.deepEqual(await f.read(state,rows,{fields:true}),[{name:rows[0].name,body,fields:''}])
  assert.deepEqual(await f.read(state,rows),[])
  for(const bad of [[...rows,...rows],[report(rows[0].name,'other.DeliveryTest')],[{...rows[0],status:'skipped'}]]){
   assert.deepEqual(await f.read(state,bad,{fields:true}),[])
  }
  assert.ok(!javaInsertions(src.replace(body,''),src))
 }
 for(const bad of [body.replace('void','static void'),body.replace('public','private'),body.replace('()','(int n)'),body.replace('testDeliveryArea','deliveryArea')]){
  const state=await f.put({[java]:unit(bad).replace('DeliveryTest {','DeliveryTest extends TestCase {')})
  assert.deepEqual(await f.read(state,[...rows,report('deliveryArea')],{fields:true}),[])
 }
 assert.deepEqual(await f.read(await f.put({[java]:unit(body)}),rows,{fields:true}),[])
})
