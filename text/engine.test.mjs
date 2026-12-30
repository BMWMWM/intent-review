import test from 'node:test'
import assert from 'node:assert/strict'
import { review, restore, LIMIT } from './engine.mjs'

const original='甲方拟于2027年6月30日前向乙方交付20套教材。\n含税总价为2万元。\n运输费由乙方承担。'
const draft=original.replace('20套','25套')
const instruction='只把20套改为25套，其他内容不变'
const run=(overrides={})=>review({original,draft,instruction,...overrides}).items
const extra=(before,after)=>run({draft:draft.replace(before,after)}).find(i=>i.state==='extra')
const repeated={original: original+'\n备用教材另备20套。',draft: draft+'\n备用教材另备25套。',instruction:'仅把第一段的20套改为25套'}

test('T01 仅批准确切的数量替换',()=>{
  assert.deepEqual(run().map(i=>[i.x,i.y,i.a.paragraph,i.state]),[['20套','25套',1,'allowed']])
})
test('T02 复合要求逐条定位，指向第三段未变承担方',()=>{
  const rows=run({instruction:'把20套改为25套，并把乙方承担运费改为甲方承担'})
  assert.deepEqual(rows.map(i=>[i.x,i.state,i.a.paragraph]),[['20套','allowed',1],['乙方','missed',3]])
  assert.equal(rows[1].target,'甲方')
})
test('T03 同文也能发现漏改',()=>{
  const [item]=run({draft:original})
  assert.deepEqual([item.x,item.target,item.state,item.restorable],['20套','25套','missed',false])
})
test('T04 金额倍率变小',()=>{
  const item=extra('2万元','2元')
  assert.equal(item.a.paragraph,2)
  assert.match(item.note,/万分之一/)
})
test('T05 等值换算只提示写法变化',()=>{
  const item=extra('2万元','20000元')
  assert.match(item.note,/等价/)
  assert.doesNotMatch(item.note,/增加|减少/)
})
test('T06 费用承担方只定位第三段',()=>{
  const item=extra('乙方承担','甲方承担')
  assert.deepEqual([item.x,item.y,item.a.paragraph],['乙方','甲方',3])
  assert.match(item.title,/承担方/)
})
test('T07 计划转为明确承诺',()=>{
  const item=extra('拟于','承诺于')
  assert.deepEqual([item.x,item.y],['拟于','承诺于'])
  assert.match(item.note,/明确承诺/)
})
test('T08 限期方向变化',()=>assert.match(extra('日前','日后').title,/方向/))
test('T09 含糊的增幅不自动批准',()=>assert.equal(run({instruction:'数量适当增加'})[0].state,'uncertain'))
test('T10 两稿无要求时只给待确认',()=>assert.deepEqual(run({instruction:''}).map(i=>i.state),['uncertain']))
test('T11 无要求且相同的文稿差异为零',()=>assert.equal(run({instruction:'',draft:original}).length,0))
test('T12 两稿中独立显示数量、承诺和费用主体',()=>{
  const rows=run({instruction:'',draft:draft.replace('拟于','承诺于').replace('乙方承担','甲方承担')})
  assert.deepEqual(rows.map(i=>i.kind),['promise','number','party'])
  assert.ok(rows.every(i=>i.state==='uncertain'))
})
test('T13 重复数量按段落分别定位',()=>{
  assert.deepEqual(run(repeated).map(i=>[i.a.paragraph,i.state]),[[1,'allowed'],[4,'extra']])
})
test('T14 单次忽略只标记当前对象',()=>{
  const rows=run(repeated)
  rows[1].decision='已忽略'
  assert.equal(rows[0].state,'allowed')
  assert.equal(run(repeated)[1].decision,undefined)
})
test('T15 恢复第四段，逐字保留第一段及换行',()=>{
  assert.equal(restore(repeated.draft,run(repeated)[1]),draft+'\n备用教材另备20套。')
})
test('T16 改稿变化后旧决定不会出现在新结果中',()=>{
  const rows=run(repeated)
  rows[1].decision='已忽略'
  const next=run({...repeated,draft:draft+'\n备用教材另备30套。'})
  assert.deepEqual(next.map(i=>[i.y,i.decision,i.state]),[['25套',undefined,'allowed'],['30套',undefined,'extra']])
})
test('T17 仅修改要求也必须重算',()=>{
  const [item]=run({instruction:'只把20套改为30套'})
  assert.deepEqual([item.x,item.y,item.target,item.state],['20套','25套','30套','missed'])
})
test('T18 结果对象相互独立，页面还需校验版本先后顺序',()=>{
  const late=run({draft:draft.replace('2万元','2元')})
  const current=run()
  assert.equal(late.length,2)
  assert.equal(current.length,1)
  assert.equal(current[0].state,'allowed')
})
test('预付款条件、数量、单位与动作可分别恢复',()=>{
  const input={original:'收到预付款后 5 个工作日内发货。',draft:'3 天内到货。',instruction:'只把发货期限从 5 改为 3，其他条件不变。'}
  const rows=run(input)
  assert.deepEqual(rows.map(i=>i.kind),['condition','number','time','action'])
  assert.deepEqual(rows.map(i=>i.state),['extra','allowed','extra','extra'])
  assert.equal(restore(input.draft,rows[0]),'收到预付款后 3 天内到货。')
  assert.equal(restore(input.draft,rows[3]),'3 天内发货。')
})
test('含歧义或冲突的指令不得折叠改动',()=>{
  for (const input of [{...repeated,instruction},{original,draft,instruction:'把20套改为25套，并把20套改为30套'}]) {
    const result=review(input)
    assert.ok(result.warnings.length)
    assert.ok(result.items.every(i=>i.state==='uncertain'))
  }
})
test('币种与金额换算',()=>{
  assert.match(extra('2万元','20000美元').title,/币种/)
  assert.match(extra('2万元','20,000.00元').note,/等价/)
})
test('长度和空文稿校验不得截断',()=>{
  assert.throws(()=>run({draft:' '}),/同时提供/)
  assert.throws(()=>run({draft:'字'.repeat(LIMIT+1)}),/分段/)
})
test('段落重排关闭直接恢复',()=>{
  const result=review({original:'正文。\n补充。',draft:'补充。\n正文。'})
  assert.ok(result.warnings.length)
  assert.ok(result.items.every(i=>!i.restorable))
})
test('混合中英文、空白与段落的所有标记都能在两侧精确回读',()=>{
  const values=[' a bc\n 乙方支付2万元。 ','  甲方支付 20000元。','6月30日前送达。\n5天','收货。','1\n1\n1','ABCD 100%','2 个月\n3天','本周调拨共 7 台。甲组配 2 台，乙组配 5 台。']
  for (const original of values) for (const draft of values) {
    const rows=run({original,draft,instruction:''})
    let left=0,right=0
    for (const i of rows) {
      assert.equal(original.slice(left,i.left),draft.slice(right,i.right))
      assert.equal(original.slice(i.left,i.left+i.x.length),i.x)
      assert.equal(draft.slice(i.right,i.right+i.y.length),i.y)
      left=i.left+i.x.length
      right=i.right+i.y.length
    }
    assert.equal(original.slice(left),draft.slice(right))
  }
})
test('可按换行分隔复合要求',()=>{
  const rows=run({instruction:'把20套改为25套\n把乙方承担运费改为甲方承担'})
  assert.deepEqual(rows.map(i=>i.state),['allowed','missed'])
})
test('没有空格时仍能分开恢复起算条件和期限口径',()=>{
  const input={original:'收到预付款后5个工作日内发货。',draft:'3天内到货。',instruction:'只把发货期限从5改为3，其他条件不变。'}
  const rows=run(input)
  assert.equal(restore(input.draft,rows[2]),'3个工作日内到货。')
  assert.equal(restore(input.draft,rows[0]),'收到预付款后3天内到货。')
})
