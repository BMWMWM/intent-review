import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {prepare,run} from '../desktop/test-runner.mjs'
import {suiteFor} from '../desktop/suites.mjs'
import {matchCases} from '../code/cases.mjs'

const prior = '<testsuite><testcase name="此前的检查"/></testsuite>'
async function fixture(t,text,name='test_订单.py') {
  const root = await mkdtemp(join(tmpdir(),'review-unittest-'))
  t.after(()=>rm(root,{force:true,recursive:true}))
  const scripts=join(root,'测试 目录'),reports=join(root,'验收 报告')
  const entry=join(scripts,name),output=join(reports,'本次 结果.xml')
  await mkdir(scripts)
  await mkdir(reports)
  await writeFile(entry,text)
  let plan
  try { plan=await prepare(root,entry,output) } catch(err) {
    if (err.code!=='RUNTIME_UNAVAILABLE') throw err
    t.skip(err.message)
    return {}
  }
  return {plan,root,scripts,reports,entry,output}
}

test('只有标准命名的 Python 单文件选用 unittest',()=>{
  for (const file of ['test_order.py','功能/订单_test.py','测试 用例\\test_下单.py']) {
    assert.equal(suiteFor(file),'unittest')
  }
  for (const file of ['test.py','test_.py','_test.py','tests.py','TEST_订单.py','test_order.pyc',
    'test_path/运行.py','order_test.py/运行.py','test_app.js','test_订单.java','',null,undefined]) {
    assert.equal(suiteFor(file),'')
  }
})

test('只装载所选文件，支持常见入口保护、同目录导入、中文类名和同名测试方法',async t=>{
  const f=await fixture(t,`
import unittest
from 同目录 import answer, ExternalTest
class 筛选(unittest.TestCase):
    def test_订单(self):
        self.assertEqual(answer,42)
class 导出(unittest.TestCase):
    def test_订单(self):
        self.assertTrue(__file__.endswith('test_订单.py'))
别名 = 导出
if __name__ == '__main__':
    unittest.main()
`)
  if(!f.plan)return
  await writeFile(join(f.scripts,'同目录.py'),`
import unittest
answer=42
class ExternalTest(unittest.TestCase):
    def test_不应运行(self):
        self.fail("不应扫描或执行其他文件")
`)
  await writeFile(join(f.scripts,'test_未选.py'),'raise RuntimeError("不应扫描其他入口")')
  assert.match(f.plan.runtimeLabel,/^Python 3\..*unittest/)
  const receipt=await run(f.plan)
  assert.equal(receipt.ok,true,receipt.error)
  assert.equal(receipt.confirmedVersion,true)
  assert.equal(receipt.report.path,'验收 报告/本次 结果.xml')
  assert.equal(await readFile(f.output,'utf8'),receipt.report.xml)
  const cases=[...receipt.report.xml.matchAll(/<testcase name="([^"]+)"/g)].map(m=>m[1])
  assert.deepEqual(cases,['筛选.test_订单','导出.test_订单'])
  assert.match(receipt.report.xml,/tests="2"/)
  assert.equal((await run(f.plan)).ok,true)
  assert.deepEqual(await readdir(f.reports),['本次 结果.xml'])
  assert.ok(!(await readdir(f.scripts)).includes('__pycache__'))
})

test('只用方法文档首行明确声明的完整要求命名，保留重名并阻止自动关联',async t=>{
  const f=await fixture(t,`
import unittest
class Orders(unittest.TestCase):
    """验收要求：不读取类说明"""
    def test_export(self):
        """验收要求：导出保留部门筛选
        其余说明不写入报告"""
        self.assertTrue(True)
    def test_empty(self):
        """验收要求：空结果禁用导出"""
    def test_empty_other(self):
        """验收要求：空结果禁用导出"""
        self.fail("不能据另一个同名用例通过")
    def test_note(self):
        """普通方法说明
        验收要求：不读取后续行"""
    def test_blank(self):
        """验收要求：    """
    def test_special(self):
        """验收要求：文本应保留 <标签> & "原文" """
`)
  if(!f.plan)return
  const result=await run(f.plan)
  assert.equal(result.exitCode,1)
  const {xml}=result.report
  const names=[...xml.matchAll(/<testcase name="([^"]+)"/g)].map(m=>m[1])
  assert.equal(names.filter(n=>n==='空结果禁用导出').length,2)
  assert.match(xml,/name="空结果禁用导出"><failure/)
  assert.ok(names.includes('Orders.test_note')&&names.includes('Orders.test_blank'))
  assert.ok(names.includes('文本应保留 &lt;标签&gt; &amp; &quot;原文&quot;'))
  assert.doesNotMatch(xml,/验收要求：|其余说明|不读取|普通方法说明|不能据/)
  const rows=[{id:'一',title:'导出保留部门筛选'},{id:'二',title:'空结果禁用导出'}]
  assert.deepEqual(matchCases(rows,names.map(name=>({name,eligible:true}))),[['一','导出保留部门筛选']])
})

test('标准结果、子测试和意外通过分别统计，XML 不留堆栈、参数和私有内容',async t=>{
  const f=await fixture(t,`
import unittest
class Cases(unittest.TestCase):
    def test_ok(self): print("私有内容")
    def test_fail(self): self.fail("私有内容")
    def test_error(self): raise ValueError("私有内容")
    @unittest.skip("私有内容")
    def test_skip(self): pass
    @unittest.expectedFailure
    def test_expected(self): self.fail("私有内容")
    @unittest.expectedFailure
    def test_unexpected(self): pass
    def test_sub(self):
        for i in range(3):
            with self.subTest(label="私有内容",n=i):
                self.assertEqual(i,0)
    def test_sub_error(self):
        with self.subTest(n=1): self.fail()
        with self.subTest(n=2): raise ValueError("私有内容")
`,'订单_test.py')
  if(!f.plan)return
  await writeFile(f.output,prior)
  const result=await run(f.plan)
  assert.equal(result.ok,false)
  assert.equal(result.exitCode,1)
  assert.equal(result.confirmedVersion,true)
  const {xml}=result.report
  assert.match(xml,/tests="8"/)
  assert.match(xml,/skipped="2"/)
  assert.match(xml,/failures="3"/)
  assert.match(xml,/errors="2"/)
  assert.match(xml,/Cases.test_skip"><skipped/)
  assert.match(xml,/Cases.test_sub"><failure/)
  assert.match(xml,/Cases.test_sub_error"><error/)
  assert.equal((xml.match(/<testcase /g)||[]).length,8)
  assert.doesNotMatch(xml,/此前|私有内容|ValueError|Traceback/)
})

test('无测试和模块加载错误均不覆盖原报告或误报通过，普通 Python 脚本继续自行产出报告',async t=>{
  for (const text of ['import unittest\nclass Cases(unittest.TestCase): pass','raise ValueError("加载失败")']) {
    const f=await fixture(t,text)
    if(!f.plan)return
    await writeFile(f.output,prior)
    const result=await run(f.plan)
    assert.equal(result.ok,false)
    assert.equal(result.confirmedVersion,false)
    assert.equal(result.report,null)
    assert.notEqual(result.exitCode,0)
    assert.equal(await readFile(f.output,'utf8'),prior)
    assert.deepEqual(await readdir(f.reports),['本次 结果.xml'])
  }
  const f=await fixture(t,`from pathlib import Path
Path('验收 报告/本次 结果.xml').write_text('${prior}',encoding='utf-8')`,'普通脚本.py')
  if(!f.plan)return
  assert.doesNotMatch(f.plan.runtimeLabel,/unittest/)
  assert.equal((await run(f.plan)).report.xml,prior)
})

test('运行中出现其他报告时保留外部版本，超时后不留下半份报告或旧授权',async t=>{
  const f=await fixture(t,`
import unittest
from pathlib import Path
class Cases(unittest.TestCase):
    def test_conflict(self):
        Path('验收 报告/本次 结果.xml').write_text('${prior}',encoding='utf-8')
`)
  if(!f.plan)return
  await assert.rejects(run(f.plan))
  assert.equal(await readFile(f.output,'utf8'),prior)
  assert.deepEqual(await readdir(f.reports),['本次 结果.xml'])
  const slow=await fixture(t,`
import time, unittest
class Cases(unittest.TestCase):
    def test_delay(self): time.sleep(15)
`)
  if(!slow.plan)return
  await assert.rejects(run(slow.plan,{timeoutMs:200}),/超时/)
  await assert.rejects(run(slow.plan),/授权/)
  assert.deepEqual(await readdir(slow.reports),[])
})
