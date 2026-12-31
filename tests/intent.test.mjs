import test from 'node:test'
import assert from 'node:assert/strict'
import {businessIntent} from '../desktop/intent.mjs'

function expect(category,samples){
  for(const prompt of samples)assert.equal(businessIntent(prompt),category,JSON.stringify(prompt))
}

test('完整业务意图无需出现开发或验证术语',()=>{
  expect('work',[
    '订单满 50 元免配送费，未满时收 6 元。',
    '批量和单笔算出来的结算日期要一致，原有账期别受影响。',
    '订单号前面的零得保留，客户编号也是一样',
    '导入订单时备注为空就用中文的未填写，原来有值的原样保留',
    '给客服的报表现在把每行空格吃掉了',
    '导入时不要把备注改成空字符串',
    '订单金额超过 100 元包邮',
    '发票列表按开票时间倒序',
    '订单分批导出 CSV，首批和续批都得保留逐行的批次说明，续批只跳过列名，关闭注释后不显示说明。',
    '备注明确写 NULL 时要清空旧备注，缺少这一列就别覆盖原来的值。空字符串应当原样保留。',
    '导出列表里的日期统一为年、月、日，不显示时分秒。',
    '分隔符换成分号后，带双引号的订单号也得能正确解析。',
    '同一个订单号导出后丢了前导零。',
    '发票列表默认按时间排序，别把撤销的发票也算到实际退款里。',
    '订单金额不能小于 0 元。',
    '收款金额只保留两位小数。',
    '导入订单，负数金额禁止写入。','客户编号是文本，开头的 0 不能丢。','发票抬头不要改成英文。',
    '权限只有查看时，不能修改订单金额。','这个月订单金额超过一百就免邮。',
    '批次说明只在首行输出。',
    '订单号为空时应该跳过这一行。'
  ])
})

test('礼貌询问执行目标与询问已有行为应当区分',()=>{
  expect('work',[
    '能把退款金额保留两位小数吗？',
    '能否帮我把发票列表按开票时间倒序排列？',
    '可以让订单导出保留前导零吗?',
    '能不能把备注为空的订单先排到最后？','能否保留订单号的前导零？',
    '请把重复报错的提示合并成一次，好吗？',
    'Could you keep leading zeros in the order number?',
    'Can you please round refunds to two decimals?'
  ])
  expect('read',[
    '哪个字段','现在如何处理？能不能解释一下','这个是什么','为什么','帮我举个例子',
    '现在是否支持导入订单','这段怎么实现？','当前退款金额保留几位小数？',
    '已经支持批量导出了吗？','可以支持退款吗？','能不能解释一下导出时为什么丢了前导零？',
    '能把现在的规则解释一下吗？','能否帮我总结一下退款金额的规则？',
    'How do we keep leading zeros in CSV exports?',
    'Can you explain how refund rounding works?', 'Does the invoice list support sorting?'
  ])
})

test('明确开发请求和旧版验收指令继续可用',()=>{
  expect('work',[
    '请补充配送费临界值测试，核对确有问题后修复。','请验收配送费',
    '请补测六十元满减边界，发现错误请修复。','帮我完善一下这个功能',
    '请实现基于备注的筛选','优化订单导入','重构导出模块','新增收货地址',
    '麻烦帮忙写个测试','把显示规则改成新的','支持多行文本',
    'Fix the bug in this method.', 'Add tests for the parser.', 'Implement the refund policy.',
    'Please refactor the CSV reader.'
  ])
})

test('明确只读、停止、禁止执行、禁止增改文件始终优先',()=>{
  expect('read',[
    '仅分析','仅查看现状','先讨论','先出方案','摘要和总结','只读检查导出功能',
    '请只读分析，禁止修改和运行测试。','取消验收','请停止，不要继续修改。',
    '订单号必须保留，取消验收。','Sort invoices by date. Please stop.',
    '订单金额保留两位，暂时不要动仓库','订单金额保留两位，禁止落盘','订单金额保留两位，先别碰工作区',
    '订单金额保留两位，但不要做代码变更','订单金额保留两位，先不要进行任何代码修改',
    '订单金额保留两位，不得对工作树进行任何修改','Keep order IDs unchanged. Do not touch the workspace.',
    '只看实现，不要改文件。','先不要动源码','先别修改任何文件','禁止改文件',
    '别动代码','不运行','不修改测试，先讨论','只看不改','不改代码','不要执行命令','先别改动代码','请勿修改源文件','不修改源码','不改测试','暂时不要运行测试。',
    '退款保留两位小数。这条只读，不动文件。','发票列表按开票时间倒序，先不写代码。',
    '请补充缺少的功能，但禁止改动测试用例。','请实现批次导出，先不要跑任何测试。',
    '导出请保留零，先讨论可行性。','能把金额保留两位小数吗？这次仅检查现状。',
    '订单超过 100 元包邮。\n只分析已有实现，不要直接编辑代码。',
    '只给我建议，不要操作。','请审核是否符合要求','本次先出一个方案',
    'Implement the CSV change. Read only for now.',
    'Please add support for invoice lines. Do not edit files.',
    'Improve this method without changing the tests.',
    'Sort the report, but no tests.', 'Keep leading zeros; don’t run anything yet.'
  ])
})

test('业务否定不用错当成禁止修改文件',()=>{
  expect('work',[
    '订单金额不能修改成负数。','导入时不要修改备注的内容',
    '不能把日期改成英文格式，导出时统一显示中文日期',
    '发票列表不要把旧订单过滤掉。',
    'Do not trim spaces in CSV notes.',
    'Order imports must keep leading zeros.',
    'The invoice report drops empty columns.',
    'Sort invoices by date descending.',
    'Orders above 100 qualify for free shipping.'
  ])
})

test('问候、命令回执、引用、代码块、无效输入默认不启动',()=>{
  expect('other',[
    undefined,null,2,{},'','  ','你好','你好，谢谢','辛苦了','收到','继续','OK','谢谢你','好',
    '订单','CSV','订单金额','上次修改已经生效了','感谢你的支持','我修好了','我已修复这个问题','下一步','测试','README.md','hello','ok','thanks','...','1'.repeat(4200)+'实现',
    '【验收助手反馈 ABCD】请修复上一轮失败',
    'This is an app-generated request for a suggested next user message. The user did not write this message. Fix the order.',
    '# Overview\nGenerate 0 to 3 hyperpersonalized suggestions for what this user can do with Codex in this local project: Fix invoices',
    '> 订单导出保留备注','\x60\x60\x60js\n// 订单导出保留备注\n\x60\x60\x60',
  ])
})

test('排班与自然日业务约束可直接触发，咨询、文档和禁止修改优先',()=>{
 expect('work',['排班按自然日计算，结束当天不能计入。','月末导入排期要和前台选择时一致。','补贴只能算一次，合并工时后也要保持一致。'])
 expect('read',['只解释排班为什么按自然日计算。','帮我写一份排班规则文档，要求到期日不能重复计算。','请不要改动代码，调休到期日要和原来一致。'])
})

test('按排班日期计算补贴倍率属于业务要求，只读说明仍优先',()=>{
 expect('work',['门店值班补贴按当天的班次定倍率。','调休补班也要算作工作日。'])
 expect('read',['为什么补贴按班次定倍率？','只说明调休补班算不算工作日，不修改代码。'])
})
