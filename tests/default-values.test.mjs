import test from 'node:test'
import assert from 'node:assert/strict'
import {defaultEvidence} from '../desktop/default-values.mjs'

const demand='海外订单通知的称呼用 ${buyer:-Guest}。没有 buyer 字段时显示 Guest，买家主动把称呼清空时就留空，填了 Nora 就显示 Nora。现在主动清空也会显示 Guest。'
const absent='assertEquals("Guest", StringSubstitutor.replace("${buyer:-Guest}", Collections.emptyMap()));'
const empty='assertEquals("", StringSubstitutor.replace("${buyer:-Guest}", Collections.singletonMap("buyer", "")));'
const present='assertEquals("Nora", StringSubstitutor.replace("${buyer:-Guest}", Collections.singletonMap("buyer", "Nora")));'
const methods=(...items)=>items.map((body,i)=>({name:'test'+i,body:'@Test public void test'+i+'() {\n'+body+'\n}'}))

test('模板的缺字段、显式空串、已有值分别核对，不把现状中的错值当作预期',()=>{
 const rows=defaultEvidence(demand,methods(absent,empty,present))
 assert.deepEqual(rows.map(r=>r.state),['evidence','evidence','evidence'])
 assert.deepEqual(rows.map(r=>r.names),[['test0'],['test1'],['test2']])
 const partial=defaultEvidence(demand,methods(absent,present))
 assert.deepEqual(partial.map(r=>r.state),['evidence','missing','evidence'])
 assert.deepEqual(partial[1].names,[])
})

test('能在单个真实方法内识别多条断言，适用于不同字段、值、类名和映射工厂',()=>{
 const change=s=>s.replaceAll('buyer','customerId').replaceAll('Guest','Visitor').replaceAll('Nora','Chen')
  .replaceAll('StringSubstitutor.replace','Notice.render').replaceAll('Collections.emptyMap','Map.of')
  .replaceAll('Collections.singletonMap','java.util.Map.of').replaceAll('assertEquals','Assertions.assertEquals')
 const rows=defaultEvidence(change(demand),methods(change([present,empty,absent].join('\n'))))
 assert.deepEqual(rows.map(r=>r.names),[['test0'],['test0'],['test0']])
})

test('错键、错模板、错值、空格、给定值等于回退值均不能替代其他分支',()=>{
 const wrong=[empty.replace('"buyer"','"other"'),empty.replace(':-Guest','?:Guest'),empty.replace('("",','("Guest",'),
  empty.replace('"buyer", ""','"buyer", " "'),present.replace('"Nora",','"Other",'),present.replaceAll('Nora','Guest'),
  absent.replace('"Guest"','""'),absent.replace('emptyMap()','singletonMap("buyer","Guest")')]
 for(const body of wrong)assert.deepEqual(defaultEvidence(demand,methods(body)),[],body)
 assert.deepEqual(defaultEvidence(demand,methods(absent,...wrong)).map(r=>r.state),['evidence','missing','missing'])
})

test('方法名、伪造注释、字面量、控制流和无意义断言均不构成证据',()=>{
 for(const body of ['// '+empty,'/* '+empty+' */','String message='+JSON.stringify(empty)+';',
  'if (false) { '+empty+' }','if(false) '+empty,'return; '+empty,
  'assertEquals("", "");',empty.replace('StringSubstitutor.replace','identity'),
  empty.replace('assertEquals','assertNotEquals'),empty.replace('assertEquals','fake.assertEquals')]){
  assert.deepEqual(defaultEvidence(demand,methods(body)),[],body)
 }
 assert.deepEqual(defaultEvidence(demand,methods('/* '+empty+' */\n'+absent)).map(r=>r.state),['evidence','missing','missing'])
})

test('规则含糊、字段冲突、三种条件不完整、无源码或无有效断言时不推断',()=>{
 for(const text of [demand.replace('没有 buyer','没有 alias'),demand.replace('显示 Guest','显示 Other'),
  demand.replace('填了 Nora 就显示 Nora','填了 Nora 就显示 Jane'),demand.replace('就留空','就显示 Guest'),
  demand.replace('就留空','不要留空'),demand.replace('${buyer:-Guest}','姓名'),
  demand+'另一处用 ${alias:-Foo}。',demand+'空字段其实回退。']){
  assert.deepEqual(defaultEvidence(text,methods(absent,empty,present)),[],text)
 }
 assert.deepEqual(defaultEvidence(demand,[]),[])
 assert.deepEqual(defaultEvidence(demand,[{name:'testEmpty'}]),[])
 assert.deepEqual(defaultEvidence(demand,methods(absent,empty.replace('replace','other'))),[])
 assert.deepEqual(defaultEvidence(demand,[...methods(absent),...methods(present)]),[])
})
