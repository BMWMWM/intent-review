import {test} from 'node:test'
import assert from 'node:assert/strict'
import {draftFromPrompt,generateCases,matchCases} from '../code/cases.mjs'

const titles=['列表只显示市场部','导出保留部门筛选','空结果禁用导出']
const rows=(items=titles)=>items.map((title,id)=>({title,id:String(id)}))
const tests=(items=titles)=>items.map(name=>({name,eligible:true,state:'无失败标记'}))
const examples=['订单.mjs 的 canExport("采购部") 应返回 false','Calc.java 的 add(2, 3) 应返回 5','calc.py 的 add(2,3) 应返回 5']
const empty={accepted:[],pending:[]}

test('订单指令直接纳入三项要求，重复、修复和运行命令不重复打扰',()=>{
  const text=titles.join('。')+'。请只读检查订单.mjs 和运行.mjs，用一句话指出哪一项不符合要求，先不要改文件或运行测试。'
  assert.deepEqual(draftFromPrompt(text),{accepted:titles,pending:[]})
  assert.deepEqual(draftFromPrompt(text,rows()),empty)
  for(const instruction of [
    '请只修复订单.mjs 的导出取数逻辑，将 const selected = orders 改为 const selected = filter(dept)。不要运行测试，不要改动其他文件，只回复修改结果。',
    '只运行原测试（node 运行.mjs），不要改文件。请只回复成功或失败。',
    '收到。好的。继续。谢谢。','你好，收到，继续。','先运行 npm test，再把结果告诉我。'
  ])assert.deepEqual(draftFromPrompt(instruction,rows()),empty,instruction)
})

test('混合对话中，明确要求、疑问和变更各自分开',()=>{
  const current=rows(['支持打印','导出带日期'])
  const copy=structuredClone(current)
  const message='好的。列表只显示市场部。导出保留部门筛选？撤回打印。日期改为年月。空结果禁用导出。先不改文件。'
  assert.deepEqual(draftFromPrompt(message,current),{accepted:[titles[0],titles[2]],pending:[titles[1],'撤回打印','日期改为年月']})
  assert.deepEqual(current,copy)
  assert.deepEqual(draftFromPrompt('好的，页面支持查看详情，先别动运行脚本。'),{accepted:['页面支持查看详情'],pending:[]})
  for(const prompt of ['你觉得支持打印怎么样？','能不能把列表优化一下','用户说要取消打印','请问允许导出吗','暂时先不做筛选','运行脚本并提交代码','如果有权限的话','导出要不要保留筛选','这个需要再改一下','支持打印。撤回打印。']){
    assert.deepEqual(draftFromPrompt(prompt).accepted,[],prompt)
  }
})

test('条件、明确的限制和业务状态可直接纳入',()=>{
  const items=['无权限时禁止导出','仅管理员可查看订单','如果没有匹配记录，禁止导出','用户名不能为空','金额不得超过 10 元','支付成功后状态变为已支付','支持打印','每次最多导出 20 条']
  assert.deepEqual(draftFromPrompt(items.join('\n')),{accepted:items,pending:[]})
})

test('当前或同一轮中有矛盾的方向与数值，全部留给人工判断',()=>{
  for(const pair of [
    ['空结果禁用导出','无数据时允许导出'],
    ['列表只显示市场部','列表只显示销售部'],
    ['导出保留部门筛选','导出不保留部门筛选'],
    ['每次最多导出 20 条','每次最多导出 50 条'],
    [examples[2],examples[2].replace('返回 5','返回 6')]
  ]){
    assert.deepEqual(draftFromPrompt(pair.join('\n')),{accepted:[],pending:pair})
    assert.deepEqual(draftFromPrompt(pair[1],rows(pair.slice(0,1))),{accepted:[],pending:pair.slice(1)})
    assert.deepEqual(matchCases(rows(pair),tests(pair)),[])
  }
})

test('单行函数值例严格沿用原文，逗号、空格和字符串不丢失',()=>{
  const extra=['词.mjs 的 echo("a  b") 应返回 "a  b"','词.mjs 的 echo("a b") 应返回 "a b"','词.mjs 的 echo("甲，导出。乙") 应返回 "甲，导出。乙"']
  const items=[...examples,...extra]
  assert.deepEqual(draftFromPrompt(items.join('\n')),{accepted:items,pending:[]})
  assert.deepEqual(matchCases(rows(examples),tests(examples)),examples.map((s,i)=>[String(i),s]))
  assert.match(generateCases(examples[0])[0].action,/采购部/)
  assert.match(generateCases(examples[0])[0].expected,/假/)
  assert.match(generateCases(examples[1])[0].expected,/5/)
  for(const title of ['calc.py 的 add(2,3) 应返回 5？','calc.py 的 add(f(),3) 应返回 5','calc.py 的 add(2,3) 应返回 total','calc.py 的 add(2,3) 应返回 5 并执行测试']){
    assert.deepEqual(draftFromPrompt(title).accepted,[],title)
  }
})

test('内容被遮盖或超限时不自动接收',()=>{
  const examples=['用户登录必须输入密码=虚构值','显示'+('甲'.repeat(420)),Array.from({length:41},(_,i)=>'列表显示项目'+i).join('\n')]
  for(const text of examples){
    const result=draftFromPrompt(text)
    assert.deepEqual(result.accepted,[])
    assert.doesNotMatch(JSON.stringify(result),/虚构值/)
  }
  assert.deepEqual(draftFromPrompt(titles[0],rows(Array.from({length:120},(_,i)=>'已有要求'+i))).accepted,[])
})

test('只关联唯一完整同名用例，保留失败状态且不改原始记录',()=>{
  const requirements=rows(),cases=tests()
  cases[1].state='未通过'
  const before=structuredClone({requirements,cases})
  assert.deepEqual(matchCases(requirements,cases),titles.map((name,i)=>[String(i),name]))
  assert.deepEqual({requirements,cases},before)
  requirements[0].retired='已撤回'
  requirements[1].binding={test:titles[2]}
  assert.deepEqual(matchCases(requirements,cases),[])
})

test('缺词、近义、反向、重复、被占用和不能核实状态的用例不自动关联',()=>{
  for(const candidates of [
    tests(['导出保留筛选','空结果启用导出','列表只显示销售部']),
    tests(['验证列表只显示市场部','导出时保留部门筛选','无数据禁止导出']),
    tests([titles[0],titles[0],titles[1],'验证'+titles[1]]),
    tests().map((c,i)=>({...c,state:['执行错误','已跳过','待确认'][i]})),
    tests().map(c=>({...c,eligible:false})),titles.map(name=>({name}))
  ])assert.deepEqual(matchCases(rows(),candidates),[])
  assert.deepEqual(matchCases(rows([titles[0],titles[0]]),tests()),[])
  assert.deepEqual(matchCases(rows().map(r=>({...r,id:'重复'})),tests()),[])
  assert.deepEqual(matchCases(rows(['测试','导出','冒烟测试']),tests(['测试','导出','冒烟测试'])),[])
})

test('订单验收步骤包含混合数据、切换筛选以及由有结果转为空的检查',()=>{
  const [list,exported,none]=titles.map(generateCases)
  assert.match(list[0].setup,/市场部/)
  assert.match(list[1].expected,/不展示/)
  assert.match(exported[0].action,/部门/)
  assert.match(exported[1].name,/切换/)
  assert.match(exported[1].expected,/新部门筛选/)
  assert.equal(generateCases('导出不保留部门筛选')[1].expected,'导出不保留部门筛选')
  assert.match(none[1].setup,/匹配记录/)
  assert.ok(none.every(c=>c.expected===titles[2]))
  assert.match(generateCases('非空结果允许导出')[0].name,/有匹配/)
  assert.doesNotMatch(JSON.stringify([list,exported,none]),/管理员|销售部|允许导出|启用导出|\d/)
})

test('不推断未给出的身份、空值处理规则或状态转换',()=>{
  const access=generateCases('仅管理员可导出订单')
  assert.match(access[0].setup,/管理员/)
  assert.match(access[1].expected,/不能导出订单/)
  for(const title of ['无权限时禁止导出','用户名不能为空','邮箱格式错误时禁止保存','支付成功后状态变为已支付','状态从待审批转为已审批']){
    const cases=generateCases(title)
    assert.match(cases[1].expected,/待确认/)
    assert.doesNotMatch(JSON.stringify(cases),/管理员|访客|一定允许|手机号/)
  }
  assert.match(generateCases('状态从待审批转为已审批')[0].setup,/待审批/)
  assert.doesNotMatch(generateCases('状态不能从已完成转为待支付')[0].expected,/^状态变为/)
})

test('仅使用明确给定的数值，区分严格比较、包含边界与未知边界',()=>{
  const range=generateCases('密码长度为 8 至 16 个字符')
  assert.equal(range.length,3)
  assert.match(range[1].expected,/待确认/)
  assert.deepEqual(new Set(JSON.stringify(range).match(/\d+/g)),new Set(['8','16']))
  for(const title of ['金额不能超过 5 元','金额不得低于 0','数量至少 7 个','完成时间 ≤ 6 秒']){
    assert.match(generateCases(title)[1].expected,/符合这一数值限制/,title)
  }
  assert.match(generateCases('金额必须大于 5 元')[1].expected,/不满足/)
  assert.match(generateCases('年龄范围为 18 至 60 岁，含两端')[1].expected,/都在/)
  assert.match(generateCases('金额范围为 1 至 5 元，不含端点')[1].expected,/都不在/)
})

test('短句和未明确口径的要求仍给人工步骤，所有字段可读且无真实运行结论',()=>{
  assert.deepEqual(generateCases(' '),[])
  assert.match(generateCases('优化一下')[0].expected,/待确认/)
  for(const title of [...titles,...examples,'支持打印','输入手机号后校验格式','显示疑问？','响应时间少于 3 秒']){
    const cases=generateCases(title)
    assert.ok(cases.length>=1&&cases.length<=3)
    for(const item of cases){
      assert.deepEqual(Object.keys(item),['name','setup','action','expected'])
      for(const text of Object.values(item))assert.ok(typeof text==='string'&&text.length>0&&text.length<=120)
      assert.doesNotMatch(JSON.stringify(item),/已验证|已执行|执行成功|实测通过/)
    }
  }
})

test('分阶段的操作安排不新增要求，产品收到消息后的行为必须保留',()=>{
  const text='收到后续修复指令时只修复订单.mjs，不要运行测试。'
  assert.deepEqual(draftFromPrompt(text),empty)
  const behavior='收到确认消息后显示已签收'
  assert.deepEqual(draftFromPrompt(behavior).accepted,[behavior])
})
