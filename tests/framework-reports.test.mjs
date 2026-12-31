import {test} from 'node:test'
import assert from 'node:assert/strict'
import {link,mkdir,mkdtemp,rename,rm,symlink,utimes,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {SaxesParser} from 'saxes'
import {collectReports,snapshotReports,verifiedErrors} from '../desktop/framework-reports.mjs'

const maven='target/surefire-reports/TEST-A.xml'
const gradle='build/test-results/test/TEST-A.xml'
const pytest='验收助手-临时-示例.xml'
const suite=inner=>'<testsuite name="本次">'+inner+'</testsuite>'
const good=name=>suite('<testcase name="'+name+'"/>')

async function fixture(t){
  const root=await mkdtemp(path.join(tmpdir(),'framework-report-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const file=name=>path.join(root,name)
  const put=async(name,xml)=>{
    await mkdir(path.dirname(file(name)),{recursive:true})
    await writeFile(file(name),xml)
  }
  const begin=async(kind='maven',options=kind==='pytest'?{reportPath:pytest}:{})=>{
    const before=await snapshotReports(root,kind,options)
    const start=Date.now()-2
    return (exitCode=0,extra={})=>collectReports(root,kind,start,{...options,before,exitCode,endedAtMs:Date.now(),...extra})
  }
  return {root,file,put,begin}
}

function inspect(xml){
  const parser=new SaxesParser(),cases=[]
  let totals
  parser.on('opentag',({name,attributes})=>{
    if(name==='testsuite')totals={...attributes}
    if(name==='testcase')cases.push({...attributes,state:'正常'})
    if(['failure','error','skipped'].includes(name))cases.at(-1).state=name
  })
  parser.write(xml).close()
  return {totals,cases}
}

test('Maven 多模块按实际执行明细合并，逐份去除声明和日志，保留失败而不吞掉其他通过项',async t=>{
  const {put,begin}=await fixture(t)
  await put('旧模块/'+maven,good('历史成功'))
  await put('损坏的旧模块/'+maven,'<坏文件>')
  const finish=await begin()
  await put(maven,'\uFEFF<?xml version="1.0" encoding="UTF-8"?>'+
    '<testsuite tests="2" failures="0" skipped="1" name="订单 &amp; 用户" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'+
    '<properties><property name="配置" value="仅限本机"/></properties>'+
    '<testcase name="大于 &gt; &quot;甲&quot;" /><testcase name="忽略"><skipped/></testcase>'+
    '<system-out><![CDATA[<testcase name="伪造记录"/>]]></system-out></testsuite>')
  await put('子项目/结算/'+maven,'<?xml version="1.0" encoding="utf-8" standalone="yes"?>'+
    '<testsuites tests="1" failures="1"><testsuite failures="1" errors="0" tests="1">'+
    '<testcase name="核对金额" classname="结算"><failure message="金额错误，token=虚构值">私有堆栈</failure></testcase>'+
    '</testsuite></testsuites>')
  await put('target/failsafe-reports/TEST-IT.xml',good('其他阶段'))
  await put('target/surefire-reports/日志.xml',good('其他内容'))
  const {xml,files,names}=await finish(1)
  assert.deepEqual(files,[maven,'子项目/结算/'+maven])
  assert.deepEqual(names,['大于 > "甲"','核对金额'])
  assert.doesNotMatch(xml,/历史成功|仅限本机|伪造记录|私有堆栈|虚构值|其他阶段|其他内容|<\?xml/)
  assert.match(xml,/金额错误/)
  assert.deepEqual(inspect(xml),{
    totals:{tests:'3',failures:'1',errors:'0',skipped:'1'},
    cases:[
      {name:'大于 > "甲"',classname:'订单 & 用户',state:'正常'},
      {name:'忽略',classname:'订单 & 用户',state:'skipped'},
      {name:'核对金额',classname:'结算',state:'failure'}
    ]
  })
})

test('Gradle 仅合并 test 任务，忽略独立仓库与非项目目录，重名用例始终不可唯一核对',async t=>{
  const {file,put,begin}=await fixture(t)
  const finish=await begin('gradle')
  await put('模块甲/'+gradle,good('同名'))
  await put('模块乙/'+gradle,suite('<testcase name="同名"/><testcase name="执行异常"><error/></testcase>'))
  await put('build/test-results/integrationTest/TEST-B.xml',good('其他任务'))
  await put('.cache/'+gradle,good('缓存目录'))
  await put('node_modules/'+gradle,good('依赖'))
  await put('其他仓库/'+gradle,good('其他仓库'))
  await mkdir(file('其他仓库/.git'))
  const result=await finish(1)
  assert.deepEqual(result.files,['模块乙/'+gradle,'模块甲/'+gradle].sort())
  assert.doesNotMatch(result.xml,/其他任务|缓存目录|依赖|其他仓库/)
  assert.equal(inspect(result.xml).cases.filter(c=>c.name==='同名').length,2)
  assert.ok(!result.names.includes('同名'))
  assert.equal(inspect(result.xml).totals.errors,'1')
})

test('pytest 只读取本轮指定的新路径，不覆盖原报告，不将跳过与禁用视为通过',async t=>{
  const {root,put,begin}=await fixture(t)
  const finish=await begin('pytest')
  await put('其他.xml',good('错误来源'))
  assert.equal(await finish(),null)
  await put(pytest,'<?xml version="1.0" encoding="utf-8"?><testsuites>'+suite(
    '<testcase name="订单"/><testcase name="跳过" status="notrun"/><testcase name="禁用" disabled="true"/>')+'</testsuites>')
  const result=await finish()
  assert.deepEqual(result.names,['订单'])
  assert.deepEqual(result.files,[pytest])
  assert.equal(inspect(result.xml).totals.skipped,'2')
  await assert.rejects(snapshotReports(root,'pytest',{reportPath:pytest}),/已存在/)
})

test('时间戳、原内容及执行前记录共同过滤陈旧、未来和只更新时间的回执',async t=>{
  const {file,put,begin}=await fixture(t)
  await put(maven,good('旧结果'))
  await put('移动前/'+maven,good('旧结果移动'))
  const finish=await begin()
  assert.equal(await finish(),null)
  await utimes(file(maven),new Date(),new Date())
  await mkdir(path.dirname(file('移动后/'+maven)),{recursive:true})
  await rename(file('移动前/'+maven),file('移动后/'+maven))
  await utimes(file('移动后/'+maven),new Date(),new Date())
  for(const [name,delta] of [['过期',-60000],['未来',60000]]){
    await put(name+'/'+maven,good(name))
    const date=new Date(Date.now()+delta)
    await utimes(file(name+'/'+maven),date,date)
  }
  assert.equal(await finish(),null)
  await put(maven,good('这次的结果'))
  assert.deepEqual((await finish()).names,['这次的结果'])
})

test('无法证明有实际执行、异常退出且无失败依据时不生成验收回执',async t=>{
  const {put,begin}=await fixture(t)
  const finish=await begin()
  for(const body of ['', '<testcase name="跳过"><skipped/></testcase>', '<testcase name="未运行" executed="false"/>',
    '<testcase name="未执行" state="not-run"/>', '<testcase name="跳过属性" skipped="true"/>']){
    await put(maven,suite(body))
    assert.equal(await finish(),null)
  }
  await put(maven,good('执行结果'))
  for(const exitCode of [1,2,5,137,null])assert.equal(await finish(exitCode),null)
  await put(maven,suite('<testcase name="业务失败"><failure/></testcase>'))
  assert.equal(await finish(2),null)
  assert.equal(inspect((await finish(1)).xml).totals.failures,'1')
})

test('未知结果、错位标签、实体、非法编码或不一致的汇总不能混入看似正常的报告',async t=>{
  const {put,begin}=await fixture(t)
  const finish=await begin()
  await put('一个好模块/'+maven,good('正常'))
  for(const content of [
    '<testsuite><testcase name="错位"></testsuite>', '<testsuites><testcase name="坏"/></testsuites>',
    '<testsuite status="failed"><testcase name="矛盾状态"/></testsuite>',
    '<testsuite disabled="1"><testcase name="未执行"/></testsuite>',
    '<testsuite tests="2"><testcase name="只有一条"/></testsuite>',
    '<testsuites failures="0">'+suite('<testcase name="失败"><failure/></testcase>')+'</testsuites>',
    '<!DOCTYPE testsuite [<!ENTITY a "未授权">]>'+good('&a;'),good('&unbound;'),
    '<?xml version="1.0" encoding="ISO-8859-1"?>'+good('编码错误'),
    suite('<testcase name="状态不明" status="working"/>'),
    suite('<testcase name="冲突"><skipped/><failure/></testcase>'),
    suite('<testcase name="其他"><unknown/></testcase>'),
    good('重复根节点')+good('另一个根节点'),
    Buffer.concat([Buffer.from('<testsuite>'),Buffer.from([0xff]),Buffer.from('</testsuite>')])
  ]){
    await put(maven,content)
    await assert.rejects(finish(),/报告|XML/)
  }
})

test('项目、框架与路径必须和启动前一致，取消后停止读取',async t=>{
  const {root,begin}=await fixture(t)
  const other=await fixture(t)
  const before=await snapshotReports(root,'maven')
  const started=Date.now()
  for(const [dir,kind,userBefore] of [[other.root,'maven',before],[root,'gradle',before],[root,'maven',{}]]){
    await assert.rejects(collectReports(dir,kind,started,{before:userBefore,exitCode:0}))
  }
  for(const reportPath of ['../外部.xml','子目录/结果.xml','.隐藏.xml','pom.xml','result.txt',path.join(root,'绝对.xml')]){
    await assert.rejects(snapshotReports(root,'pytest',{reportPath}))
  }
  const finish=await begin('pytest')
  await assert.rejects(finish(0,{reportPath:'不同.xml'}))
  await assert.rejects(finish(0,{signal:AbortSignal.abort()}),/取消/)
})

test('报告文件链接、硬链接和目录链接均被拒绝',{skip:process.platform==='win32'},async t=>{
  const {file,put,begin}=await fixture(t)
  const other=await fixture(t)
  await other.put('原件.xml',good('不能读入'))
  const finish=await begin()
  await mkdir(path.dirname(file(maven)),{recursive:true})
  for(const make of [symlink,link]){
    await make(other.file('原件.xml'),file(maven))
    await assert.rejects(finish(),/路径|链接/)
    await rm(file(maven))
  }
  await put('普通模块/'+maven,good('不能掩盖错误'))
  await rm(file('target'),{recursive:true})
  await symlink(other.root,file('target'))
  await assert.rejects(finish(),/路径|链接/)
})

test('单文件及合计体积、用例总数均受限制',async t=>{
  const {put,begin}=await fixture(t)
  const finish=await begin()
  await put(maven,good('测试')+' '.repeat(2*1024*1024))
  await assert.rejects(finish(),/限制/)
  await put(maven,suite('<testcase name="重复"/>'.repeat(16000)))
  assert.match((await finish()).xml,/tests="16000"/)
  await put(maven,suite('<testcase name="重复"/>'.repeat(16001)))
  await assert.rejects(finish(),/限制/)
  await put(maven,good('一个')+' '.repeat(1024*1024))
  await put('另一个/'+maven,good('另一个')+' '.repeat(1024*1024))
  assert.match((await finish()).xml,/tests="2"/)
  for(let i=0;i<14;i++)await put('模块'+i+'/'+maven,good('单项'+i)+' '.repeat(1024*1024))
  await assert.rejects(finish(),/限制/)
})

test('只在标准 Java 工程输出中识别词法测试报告，敏感名称和无关路径仍拒绝',async t=>{
 const f=await fixture(t)
 const end=await f.begin()
 await f.put('target/surefire-reports/TEST-org.example.TokenMatchersTest.xml',good('词法分隔'))
 assert.deepEqual((await end()).names,['词法分隔'])
 const {projectRoot,relativeName}=await import('../tracker/project.mjs')
 const p=await projectRoot(f.root)
 for(const type of ['StringTokenizer','StrTokenizer','RegexTokenizer','CharSequenceTokenizer']){
  for(const path of ['src/main/java/org/example/'+type+'.java','src/test/java/org/example/'+type+'Test.java','target/surefire-reports/TEST-org.example.'+type+'Test.xml','build/test-results/test/TEST-org.example.'+type+'Test.xml']){
   assert.equal(relativeName(p,path),path)
  }
 }
 for(const path of ['src/main/java/AccessStringTokenizer.java','target/surefire-reports/TEST-org.example.SecretStrTokenizerTest.xml','src/main/java/secret/StringTokenizer.java','StringTokenizer.java','token.xml','TEST-org.example.TokenMatchersTest.xml','src/main/java/AccessToken.java','target/surefire-reports/TEST-org.secret.TokenTest.xml','password/target/surefire-reports/TEST-TokenTest.xml','token/Token.java']){
  assert.throws(()=>relativeName(p,path))
 }
})

const observed={
 production:'src/main/java/shop/Order.java',
 service:'src/main/java/shop/Checkout.java',
 test:'src/test/java/shop/CheckoutTest.java'
}
const sourceClass=`package shop;
public class Order {
    String owner(String name) {
        return name.trim();
    }
}`
const sourceCaller=`package shop;
public class Checkout {
    String create(String input) {
        return new Order().owner(
            input);
    }
}`
const sourceTest=`package shop;
import org.junit.jupiter.api.Test;
class CheckoutTest {
    @Test
    void missingOwner() {
        new Checkout().create(null);
    }
}`
const exceptionType='java.lang.NullPointerException'
const firstFrame='    at shop.Order.owner(Order.java:4)'
const nextFrame='    at shop.Checkout.create(Checkout.java:5)'
const testFrame='    at shop.CheckoutTest.missingOwner(CheckoutTest.java:6)'
const runnerFrame='    at java.base/java.lang.reflect.Method.invoke(Method.java:569)'
const stackLines=[firstFrame,nextFrame,testFrame,runnerFrame]
const exampleId=name=>JSON.stringify(['shop.CheckoutTest',name])
const reportName=kind=>(kind==='maven'?'target/surefire-reports/':'build/test-results/test/')+'TEST-shop.CheckoutTest.xml'
function exampleError({name='missingOwner',type=exceptionType,header=exceptionType,frames=stackLines,element='error'}={}){
  const trace=[header,...frames].join('\n')
  return '<testsuite name="shop.CheckoutTest"><testcase name="'+name+'" classname="shop.CheckoutTest"><'+element+
    ' type="'+type+'"><![CDATA['+trace+']]></'+element+'></testcase></testsuite>'
}
async function localCase(t,kind='maven',prefix=''){
  const f=await fixture(t)
  const finish=await f.begin(kind)
  const put=(name,text)=>f.put(prefix+name,text)
  await put(observed.production,sourceClass)
  await put(observed.service,sourceCaller)
  await put(observed.test,sourceTest)
  const result=async(xml,opts={})=>{
    await put(kind==='pytest'?pytest:reportName(kind),xml)
    return finish(1,opts)
  }
  return {...f,finish,put,result}
}

test('生产代码直接触发的空指针只在内存中关联，保留 Maven、Gradle 的原始错误状态与方法名',async t=>{
  for(const [kind,name] of [['maven','missingOwner'],['gradle','missingOwner()']]){
    const f=await localCase(t,kind,'模块甲/')
    const r=await f.result(exampleError({name}))
    assert.deepEqual(verifiedErrors(r),new Set([exampleId(name)]))
    assert.equal(inspect(r.xml).totals.errors,'1')
    assert.equal(inspect(r.xml).totals.failures,'0')
    assert.doesNotMatch(JSON.stringify(r),/NullPointerException|Order.java|Checkout.java|Method.invoke/)
    verifiedErrors(r).clear()
    assert.equal(verifiedErrors(r).size,1)
    assert.equal(verifiedErrors({...r}).size,0)
    assert.equal(verifiedErrors(null).size,0)
    r.xml+='<other/>'
    assert.equal(verifiedErrors(r).size,0)
  }
})

test('支持由明确 Lombok 非空构造器注解产生的业务首帧，缺少注解依据时不猜测',async t=>{
  const f=await localCase(t)
  const production=`package shop;
import lombok.AllArgsConstructor;
import lombok.NonNull;
@AllArgsConstructor
public class Order {
   @NonNull String customer;
}`
  const frames=['    at shop.Order.<init>(Order.java:4)',nextFrame,testFrame,runnerFrame]
  await f.put(observed.production,production)
  await f.put(observed.service,sourceCaller.replace('new Order().owner(', 'new Order(').replace('String create','Order create'))
  const validate=async()=>verifiedErrors(await f.result(exampleError({frames}))).size
  assert.equal(await validate(),1)
  await f.put(observed.production,production.replace('@AllArgsConstructor','// @AllArgsConstructor'))
  assert.equal(await validate(),0)
  await f.put(observed.production,production.replace('@NonNull',''))
  assert.equal(await validate(),0)
})

test('不信任错误信息或无关栈，拒绝反射中转、非首帧、其他异常、混合原因和跨用例引用',async t=>{
  const f=await localCase(t)
  for(const variant of [
    {type:'java.lang.AssertionError'}, {header:'java.lang.IllegalArgumentException'}, {element:'failure'},
    {frames:[]},{frames:[testFrame]},{frames:[firstFrame,runnerFrame,testFrame]},
    {frames:[runnerFrame,...stackLines]},{frames:[firstFrame,'    at lib.Helper.help(Helper.java:24)',testFrame]},
    {frames:[...stackLines,'Caused by: another cause']},{frames:[...stackLines,'    Suppressed: ignored']},
    {frames:[firstFrame,nextFrame]},{frames:[firstFrame,testFrame]},
    {frames:[firstFrame.replace(':4',':99'),nextFrame,testFrame]},
    {frames:[firstFrame.replace('Order.java','Checkout.java'),nextFrame,testFrame]},
    {frames:[firstFrame.replace('owner','log'),nextFrame,testFrame]},
    {frames:[firstFrame,nextFrame.replace(':5',':2'),testFrame]},
    {frames:[firstFrame,nextFrame,testFrame.replace('missingOwner','otherOwner')]},
    {frames:[firstFrame,nextFrame,testFrame.replace(':6',':5')]},
    {frames:[firstFrame,...Array(5).fill(nextFrame),testFrame]},
    {frames:[firstFrame,nextFrame,runnerFrame,testFrame]},
    {name:'missingOwner[0]'}
  ]){
    const report=await f.result(exampleError(variant))
    assert.equal(verifiedErrors(report).size,0,JSON.stringify(variant))
  }
  const xml=exampleError()
  for(const custom of [
    xml.replace('<error ', '<error message="java.lang.NullPointerException" ').replace(/<!\[CDATA\[[\s\S]*?\]\]>/,''),
    xml.replace('</error>','</error><error/>'),
    xml.replace('classname="shop.CheckoutTest"','classname="other.CheckoutTest"')
  ])assert.equal(verifiedErrors(await f.result(custom)).size,0)
  const py=await localCase(t,'pytest')
  assert.equal(verifiedErrors(await py.result(xml)).size,0)
})

test('核对模块所有权、源码摘要和真实调用行，拒绝注释、伪造类、链接和跨模块同名',async t=>{
  const f=await localCase(t)
  const {projectRoot,scan}=await import('../tracker/project.mjs')
  const baseline=await scan(await projectRoot(f.root),new Map(),null,()=>{},()=>{})
  const check=async(opts)=>verifiedErrors(await f.result(exampleError(),opts)).size
  assert.equal(await check({sourceFiles:baseline.files}),1)
  await f.put(observed.production,sourceClass+'\n')
  assert.equal(await check({sourceFiles:baseline.files}),0)
  for(const content of [
    sourceClass.replace('package shop;', 'package unrelated;'),
    sourceClass.replace('class Order', 'class Other'),
    sourceClass.replace('return name.trim();','// return name.trim();'),
    sourceClass.replace('owner(String name)', 'find(String name)')
  ]){
    await f.put(observed.production,content)
    assert.equal(await check(),0)
  }
  await f.put(observed.production,sourceClass)
  await f.put(observed.test,sourceTest.replace('new Checkout().create(null);','String s = "new Checkout().create(null);";'))
  assert.equal(await check(),0)
  await f.put(observed.test,sourceTest)
  await f.put('second/'+observed.production,sourceClass)
  assert.equal(await check(),0)
  await rm(f.file(observed.production))
  assert.equal(await check(),0)
  if(process.platform!=='win32'){
    await symlink(f.file('second/'+observed.production),f.file(observed.production))
    assert.equal(await check({sourceFiles:baseline.files}),0)
  }
})
