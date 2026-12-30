import test from 'node:test'
import assert from 'node:assert/strict'
import {analyzeSources} from '../code/source-analysis.mjs'

const analyze=files=>analyzeSources(Object.entries(files).map(([path,text])=>({path,text})))
const flags=rule=>rule.scenarios.map(s=>s.covered)

test('Python 识别真实临界值、反向样例和异常断言，忽略注释、字符串和其他方法',()=>{
  const info=analyze({
    'shipping.py':`def fee(amount: int) -> int:
    """if amount > 200: raise RuntimeError()"""
    if amount < 0:
        raise ValueError("金额")
    return 0 if amount >= 50 else 6

def other(amount):
    # if amount == 30: pass
    return amount`,
    'tests/test_shipping.py':`from shipping import fee, other
def test_fee():
    # fee(49)
    log = "fee(51)"
    assert other(49) == 49
    assert fee(50) == 0
    with pytest.raises(ValueError):
        fee(-1)`
  })
  assert.equal(info.testFiles,1)
  assert.equal(info.rules.length,2)
  const [negative,boundary]=info.rules
  assert.equal(negative.kind,'exception')
  assert.equal(negative.scenarios.find(s=>s.name==='触发异常').covered,true)
  assert.equal(boundary.file,'shipping.py')
  assert.equal(boundary.line,5)
  assert.equal(boundary.symbol,'fee')
  assert.deepEqual(flags(boundary),[false,true,false])
  assert.deepEqual(boundary.scenarios.map(s=>s.args),[[49],[50],[51]])
  assert.deepEqual(boundary.scenarios[1].evidence,{file:'tests/test_shipping.py',line:6})
  assert.match(info.note,/静态.*覆盖率/)
  assert.doesNotMatch(JSON.stringify(info),/expected|RuntimeError/)
})

test('Java 单行三元表达式按类和方法匹配，错误对象、生产调用、注释与变量不会计入',()=>{
  const {rules}=analyze({
    'src/main/java/Shipping.java':'public final class Shipping { public static int fee(int total) { return total > 50 ? 0 : 6; } }',
    'src/main/java/Other.java':'public class Other { public static int fee(int total) { return total > 50 ? 1 : 9; } }',
    'src/main/java/App.java':'class App { int call() { return Shipping.fee(49); } }',
    'src/test/java/ShippingTest.java':`class ShippingTest { @Test void check() {
      /* Shipping.fee(49); */
      assertEquals(6, Shipping.fee(50));
      assertEquals(9, Other.fee(49));
      Shipping.foo(51);
      Shipping.fee(variable);
    }}`
  })
  assert.equal(rules.length,2)
  assert.deepEqual(flags(rules[0]),[false,true,false])
  assert.deepEqual(flags(rules[1]),[true,false,false])
})

test('TS 组合条件识别各项反向输入，JS 的注释、正则和模板内容不参与匹配',()=>{
  const {rules}=analyze({
    'src/logic.ts':'export const allow = (count: number, active: boolean) => count >= 10 && active ? 1 : 0',
    'src/logic.spec.ts':`import {allow as run} from './logic'
    run(10, true)
    run(10, false)
    const pattern = /run(9,true)/
    const name = \`run(9,true)\`
    // run(9, true)`,
    'other.js':'export function allow(count,active) { return count > 1 && active }',
    'test.js':'allow(10, true)'
  })
  assert.equal(rules[0].kind,'combined')
  assert.deepEqual(flags(rules[0]).slice(0,3),[true,false,true])
  assert.deepEqual(rules[0].scenarios[1].args,[9,true])
  assert.ok(!rules[1].scenarios.some(s=>s.covered))
})

test('空值、字符串枚举和分支反例只取直接调用的字面输入',()=>{
  const {rules}=analyze({
    'src/role.js':`export function role(name) {
      if (name == null) return 1
      if (name.length === 0) return 2
      if (name === 'vip') return 3
      return 4
    }`,
    'src/role.test.js':`import {role} from './role.js'
    role(null); role('vip'); role(variable); role(other.input)`
  })
  assert.deepEqual(rules.map(r=>r.kind),['empty','empty','enum'])
  assert.deepEqual(flags(rules[0]),[true,true])
  assert.deepEqual(flags(rules[1]),[false,true])
  assert.deepEqual(flags(rules[2]),[true,false])
})

test('同名 Python 函数只接受来源明确的调用，未断言异常不能证明异常用例',()=>{
  const body='def get(x):\n    if x < 0: raise ValueError()'
  const {rules}=analyze({'a.py':body,'b.py':body,'test_a.py':'from a import get\nget(-1)','test_misc.py':'get(0)'})
  assert.equal(rules[0].scenarios[0].covered,true)
  assert.equal(rules[0].scenarios.find(s=>s.name==='触发异常').covered,false)
  assert.equal(rules[1].scenarios.some(s=>s.covered),false)
})

test('静态分析不执行源码，跳过隐藏路径和超大文本，条数受限',()=>{
  const input=Array.from({length:505},(_,i)=>({path:'tiny'+i+'.js',text:'throw Error(); function one(n){return n>1}'}))
  input.unshift({path:'.env/x.py',text:'def hit(n): return n > 1'},{path:'long.js',text:'x'.repeat(300000)})
  const result=analyzeSources(input)
  assert.equal(result.truncated,true)
  assert.ok(result.skipped>=7)
  assert.ok(result.rules.length<=300&&result.rules.length>0)
  assert.ok(!result.rules.some(r=>r.file.includes('.env')))
  assert.deepEqual(analyzeSources(null).rules,[])
})

test('Python 区间两端均检查，枚举列表能区分集合外输入，辅助函数的调用不算测试',()=>{
  const {rules}=analyze({
    'policy.py':`def level(score):
    return 0 <= score <= 100

def allowed(role):
    return role in ("buyer", "seller")`,
    'test_policy.py':`def setup_data():
    level(0)
    allowed("buyer")

def test_limits():
    level(100)
    allowed("seller")
    allowed("visitor")`
  })
  assert.equal(rules.length,2)
  assert.deepEqual(rules[0].scenarios.map(s=>s.args[0]),[-1,0,1,99,100,101])
  assert.deepEqual(flags(rules[0]),[false,false,false,false,true,false])
  assert.deepEqual(flags(rules[1]),[false,true,true])
})
