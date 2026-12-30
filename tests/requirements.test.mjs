import {test} from 'node:test'
import assert from 'node:assert/strict'
import {analyzePrompt,suggestBindings} from '../code/requirements.mjs'

const titles=['列表只显示市场部','导出保留部门筛选','空结果禁用导出']
const rows=(...titles)=>titles.map((title,id)=>({title,id:String(id)}))
const cases=(...names)=>names.map(name=>({name,eligible:true}))
const proposed=text=>analyzePrompt(text).proposals.map(item=>item.title)

test('订单验收只提取三条业务要求，保留被忽略的只读指令',()=>{
  const check='请只读检查订单.mjs 和运行.mjs，用一句话指出哪一项不符合要求，先不要改文件或运行测试'
  assert.deepEqual(analyzePrompt(titles.join('。')+'。'+check+'。'),{
    proposals:titles.map(title=>({title,action:'新增',previous:''})),ignored:[check]
  })
  assert.deepEqual(proposed(titles.join('，')+'，先别改文件。'),titles)
  assert.deepEqual(proposed('请把“导出保留部门筛选”记为需求。只回复“收到”，不要改动文件。'),[titles[1]])
  const followup='请只修复订单.mjs 的导出取数逻辑，将 const selected = orders 改为 const selected = filter(dept)。不要运行测试，不要改动其他文件，只回复修改结果。'
  assert.deepEqual(analyzePrompt(followup,rows(...titles)).proposals,[])
  assert.deepEqual(proposed('请只修复订单.mjs 的导出取数逻辑，导出不得混入其他部门。'),['导出不得混入其他部门'])
})

test('只修一行、运行原测试、回复格式和确认接收不会生成新要求',()=>{
  for(const text of [
    '请只改订单.mjs 中的这一行，不要修改运行.mjs，也不要执行测试。修好后只回复修改了哪一行。',
    '请只在订单.mjs中修复刚才发现的问题，保持运行.mjs及其他文件不变，不要运行任何测试。',
    '请只修复订单.mjs 第 9 行。不要改动其它代码，也不要运行测试。',
    '只读检查一下当前项目，告诉我哪一项不符合要求，先不要改文件或运行测试。',
    '只修复刚才的问题。不要修改测试，执行后只说结果。',
    '只运行原测试复验，不要改动任何代码。修复后只回复收到。',
    '请执行原测试 node 运行.mjs，不要修改任何文件，只用一句话报告结果。',
    '只运行 node 运行.mjs，复验刚才的修复。只返回退出码和测试结果。',
    '只运行原测试（node 运行.mjs），不要改文件。请只回复成功或失败。',
    '只执行 npm test，不要提交代码。返回格式：一行结果。不要解释。',
    '请只在当前目录运行 node 运行.mjs，不要改动任何源文件或测试文件，不要新增文件。只返回命令、退出码以及结果.xml 中的测试条数与失败数。',
    '请只执行现有测试命令 node 运行.mjs，不要改文件。只告诉我退出码和测试摘要。',
    '只运行原测试，不修改任何文件，结果只需输出“成功”或“失败”。',
    '请只执行原测试 node 运行.mjs，不改任何源代码，只回复退出码与测试结果。',
    '只需运行原有测试 node 运行.mjs 验证修复效果，不要再改文件，只回复结果。',
    '不要更改任何文件，直接运行 node ./运行.mjs，只返回一行测试结果。',
    '请仅重新运行原测试，不要改动源码或测试文件。只回复结果和退出码。',
    '只执行 node 运行.mjs，不编辑任何文件。只回复退出码和简短结论。',
    '只分析原因，暂时不要改代码。回复格式为一行。',
    '只回复“收到”。不要改文件，不要运行命令。'
  ]){
    const result=analyzePrompt(text)
    assert.deepEqual(result.proposals,[],text)
    assert.ok(result.ignored.length,text)
  }
})

test('条件和否定随原要求保留，真实业务异常不会被“修复、测试、回复”等字样吃掉',()=>{
  for(const text of [
    '如果没有权限，禁止导出','空结果时，不要禁用筛选','取消订单后，保留操作记录',
    '撤回消息后显示提示','不要取消部门筛选','用户可取消订单','取消按钮应当可见',
    '修复导出会混入其他部门订单的问题','修复订单.mjs 中无权限仍可下载的异常',
    '运行测试失败时必须给出错误原因','接口返回格式为 JSON','保存时，不要修改原文件',
    '系统只回复“收到”','列表加载失败，显示“请求失败，请重试。”',
    '不要把日期改成年月','不要返回错误信息','返回失败','1.5 秒内完成校验','-1 表示不限制'
  ]){
    assert.deepEqual(analyzePrompt(text).proposals,[{title:text,action:'新增',previous:''}],text)
  }
  assert.deepEqual(proposed('如果未登录，禁止导出，请先不改文件。'),['如果未登录，禁止导出'])
  assert.deepEqual(proposed('当前列表只显示市场部，导出保留部门筛选。'),['当前列表只显示市场部',titles[1]])
})

test('撤回、替换只生成候选，歧义不预填已有项，不改原始证据',()=>{
  const requirements=rows('导出文件带日期','支持打印','打印前预览')
  const before=structuredClone(requirements)
  assert.deepEqual(analyzePrompt('日期改为年月。撤回“支持打印”。取消打印。',requirements).proposals,[
    {title:'日期改为年月',action:'替换',previous:'0'},
    {title:'撤回“支持打印”',action:'撤回',previous:'1'},
    {title:'取消打印',action:'撤回',previous:''}
  ])
  assert.deepEqual(requirements,before)
  assert.equal(analyzePrompt('撤回“取消订单后，保留记录”。').proposals[0].action,'撤回')
  assert.equal(analyzePrompt('不要做打印').proposals[0].action,'撤回')
})

test('同轮与已生效的重复内容不再确认，已撤回或数字、否定不同的要求仍可新增',()=>{
  const requirements=rows(titles[0],'每次导出最多 5 条','保留部门筛选')
  requirements[2].retired='用户撤回'
  const text='1. 列表只显示市场部\n2、每次导出最多 6 条\n- 请每次导出最多 6 条\n保留部门筛选。不要保留部门筛选。'
  const {proposals,ignored}=analyzePrompt(text,requirements)
  assert.deepEqual(proposals.map(p=>p.title),['每次导出最多 6 条','保留部门筛选','不要保留部门筛选'])
  assert.equal(ignored.length,2)
  assert.deepEqual(analyzePrompt('  \n '),{proposals:[],ignored:[]})
})

test('候选及忽略项不保留常见凭据',()=>{
  const result=analyzePrompt('密码=虚构值123。返回格式：token=虚构值456')
  assert.doesNotMatch(JSON.stringify(result),/虚构值/)
})

test('保留超限文本及数量，由调用方提示用户分批处理',()=>{
  const long='如果'+('甲'.repeat(416))+'，禁止导出'
  assert.deepEqual(proposed(long),[long])
  const many=Array.from({length:41},(_,i)=>'结果显示第'+(i+1)+'行')
  assert.deepEqual(proposed(many.join('\n')),many)
})

test('唯一同名才精确关联，不把相近名称或测试状态当成已验证',()=>{
  const requirements=rows(...titles)
  const tests=cases(...titles)
  tests[1].state='未通过'
  const before=structuredClone({requirements,tests})
  const results=suggestBindings(requirements,tests)
  assert.deepEqual(results.map(r=>r.level),['exact','exact','exact'])
  assert.deepEqual(results.map(r=>r.test),titles)
  assert.deepEqual(results.map(r=>r.id),requirements.map(r=>r.id))
  assert.deepEqual({requirements,tests},before)
  const similar=cases('验证列表只显示市场部','导出保留部门筛选测试','无数据时禁止导出')
  const suggestions=suggestBindings(requirements,similar)
  assert.ok(suggestions.every(r=>r.level==='suggested'&&r.reason))
  assert.deepEqual(suggestions.map(r=>r.test),similar.map(c=>c.name))
  assert.equal(suggestBindings(rows(titles[1]),cases('导出时保留部门筛选'))[0].level,'suggested')
})

test('重名、不可关联、泛化、歧义、相反条件和数字差异均不推荐',()=>{
  const title=titles[2]
  for(const [requirements,tests] of [
    [rows(title),cases(title,title)],
    [rows(title),cases(title,'验证'+title)],
    [rows(title),[{name:title,eligible:false}]],
    [rows(title),[{name:title}]],
    [rows(title,title),cases(title)],
    [rows(title,'无数据时禁止导出'),cases(title)],
    [rows(title),cases('非空结果禁用导出','空结果允许导出','空结果不要禁用导出')],
    [rows('最多导出 10 条'),cases('最多导出 100 条')],
    [rows('测试','导出','订单导出测试','冒烟测试','test_001'),cases('测试','导出','订单导出测试','冒烟测试','test_001')],
    [rows(title),[]]
  ]){
    const results=suggestBindings(requirements,tests)
    assert.equal(results.length,requirements.length)
    for(const row of results){
      assert.equal(row.level,'none',JSON.stringify({requirements,tests}))
      assert.equal(row.test,'')
      assert.ok(row.reason)
    }
  }
})

test('撤回项不参与推荐，既有关联不被自动替换或借用',()=>{
  const requirements=rows(...titles)
  requirements[0].retired='撤回'
  requirements[1].binding={test:titles[2]}
  const before=structuredClone(requirements)
  assert.ok(suggestBindings(requirements,cases(...titles)).every(r=>r.level==='none'))
  assert.deepEqual(requirements,before)
})
