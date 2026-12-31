// Real compiler and runtime probes in disposable projects. No account,
// model, network access or external build repository is required.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,realpath,readFile,writeFile,mkdir,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {projectRoot,scan,digest} from '../tracker/project.mjs'
import {runtimeFor} from '../desktop/runtime.mjs'
import {coverageCandidates,releaseMutations,chooseCovered} from '../desktop/mutation.mjs'
import {runIsolatedJvm} from '../desktop/isolated-jvm.mjs'

const java=(process.platform==='darwin'&&await runtimeFor(process.cwd(),'Test.java'))?.file
const local={skip:!java}
const className='IntentAcceptanceProbe'
function program(cases){
 const rows=cases.map(([type,expression,expected],i)=>[
  '    try {',
  '      '+type+' value = '+expression+';',
  '      String actual = java.lang.String.valueOf(value);',
  '      boolean pass = "'+expected+'".equals(actual);',
  '      System.out.println("IR1 '+i+' " + (pass ? "PASS " : "FAIL ") + actual);',
  '    } catch (Exception ex) { System.out.println("IR1 '+i+' ERROR"); }'
 ].join('\n'))
 return ['public final class IntentAcceptanceProbe {','  public static void main(String[] args) {',...rows,'  }','}',''].join('\n')
}
const code='package shop; public class Sale { public static boolean admits(int orderAmount,int min,int max){return orderAmount >= min && orderAmount <= max;} }'
const bounds=[0,2,5].map(n=>['boolean','shop.Sale.admits('+n+',1,4)',n===2])
async function fixture(t,body=code,cases=bounds){
 const root=await realpath(await mkdtemp(join(tmpdir(),'intent-path-')))
 t.after(()=>rm(root,{force:true,recursive:true}))
 const src=join(root,'src/main/java/shop')
 await mkdir(src,{recursive:true})
 const file=join(src,'Sale.java')
 await writeFile(file,body)
 await writeFile(join(root,'pom.xml'),'<project/>')
 const project=await projectRoot(root),fresh=()=>scan(project,new Map(),null,()=>{},()=>{})
 const state=await fresh()
 const source=program(cases)
 const input={project,state,java,className,source}
 const base=await runIsolatedJvm(input)
 assert.equal(base.status,'ok')
 assert.equal(base.stdout,cases.map(([, ,v],i)=>'IR1 '+i+' PASS '+v+'\n').join(''))
 const sites=await coverageCandidates({...input,dependenciesHash:base.dependenciesHash})
 t.after(()=>releaseMutations(sites))
 const probe={...input,coverageIds:sites.map(s=>s.id),caseCount:cases.length,baselineStdout:base.stdout}
 return {root,body,file,input,sites,base,probe,fresh,run:(overrides={})=>runIsolatedJvm({...probe,...overrides})}
}
test('实测同一行多个比较与短路，命中用例及正反两种结果准确且原程序不变',local,async t=>{
 const {input,sites,base,body,file,run,fresh}=await fixture(t)
 assert.equal(sites.length,3)
 const live=await run()
 assert.equal(live.status,'ok')
 assert.equal(live.stdout,base.stdout)
 assert.equal(live.dependenciesHash,base.dependenciesHash)
 const signals=Object.fromEntries(sites.map(s=>[s.kind,live.coverage.find(r=>r.id===s.id)]))
 assert.deepEqual(signals.lower.hits,[1,2,3])
 assert.deepEqual(signals.lower.yes,[2,3])
 assert.deepEqual(signals.lower.no,[1])
 assert.deepEqual(signals.upper.hits,[2,3])
 assert.deepEqual(signals.upper.yes,[2])
 assert.deepEqual(signals.upper.no,[3])
 assert.deepEqual(signals.logic.hits,[1,2,3])
 assert.deepEqual(signals.logic.yes,[2])
 assert.deepEqual(signals.logic.no,[1,3])
 assert.equal(Object.isFrozen(live.coverage),true)
 assert.equal((await run()).status,'unavailable')
 const confirmed=chooseCovered(sites,live.coverage)
 assert.equal(confirmed.length,3)
 const mutation=await runIsolatedJvm({...input,mutationId:confirmed[0].id})
 assert.equal(mutation.status,'ok')
 assert.equal(mutation.mutationApplied,true)
 assert.equal(mutation.dependenciesHash,digest('[]'))
 assert.equal((await fresh()).snapshot,input.state.snapshot)
 assert.equal(await readFile(file,'utf8'),body)
})

test('进入同一方法不代表执行所有分支，未达到的位置不能用于变异',local,async t=>{
 const body='package shop; public class Sale { public static int amount(int value) { if(value < 2){return value + 1;} return value - 2;} }'
 const f=await fixture(t,body,[['int','shop.Sale.amount(5)',3]])
 const live=await f.run()
 assert.equal(live.status,'ok')
 assert.equal(live.coverage.length,3)
 const arithmetic=f.sites.filter(item=>item.kind==='arithmetic')
 assert.equal(arithmetic.length,2)
 const absent=live.coverage.find(row=>!row.hits.length)
 assert.ok(arithmetic.some(item=>item.id===absent.id))
 const approved=chooseCovered(f.sites,live.coverage)
 assert.equal(approved.length,2)
 assert.ok(!approved.some(item=>item.id===absent.id))
 assert.equal((await runIsolatedJvm({...f.input,mutationId:absent.id})).status,'unavailable')
})

test('逻辑或保留短路且不重复计算副作用，字符串与非英文注释不影响偏移',local,async t=>{
 const body='package shop; public class Sale {static int calls;\r\n'+
  ' public static boolean outside(int orderAmount,int min,int max){ /* 门店 || 退款 */ String example="v>0"; return orderAmount < min || counted(orderAmount) > max;}'+
  ' public static int counted(int value){ calls++; return value; }'+
  ' public static int count(){return calls;} }'
 const f=await fixture(t,body,[['boolean','shop.Sale.outside(0,1,4)',true],['boolean','shop.Sale.outside(3,1,4)',false],
  ['boolean','shop.Sale.outside(5,1,4)',true],['int','shop.Sale.count()',2]])
 const live=await f.run()
 assert.equal(live.status,'ok')
 const logic=live.coverage.find(row=>row.id===f.sites.find(s=>s.kind==='logic').id)
 assert.deepEqual(logic.hits,[1,2,3])
 assert.deepEqual(logic.yes,[1,3])
 const upper=live.coverage.find(row=>row.id===f.sites.find(s=>s.kind==='upper').id)
 assert.deepEqual(upper.hits,[2,3])
 assert.deepEqual(upper.yes,[3])
 assert.deepEqual(upper.no,[2])
 assert.equal(await readFile(f.file,'utf8'),body)
})

test('多处同一判断在单个断言中分别取真与假时都保留，序号不重复',local,async t=>{
 const body='package shop; public class Sale {'+
  ' public static boolean dual(int n){return accepts(n) && !accepts(0);}'+
  ' public static boolean accepts(int n){ return n>0;} }'
 const f=await fixture(t,body,[['boolean','shop.Sale.dual(2)',true],['boolean','shop.Sale.dual(0)',false]])
 const live=await f.run()
 assert.equal(live.status,'ok')
 const row=live.coverage.find(r=>r.id===f.sites.find(s=>s.method==='accepts').id)
 assert.deepEqual(row.hits,[1,2])
 assert.deepEqual(row.yes,[1])
 assert.deepEqual(row.no,[1,2])
})

test('实测复合逻辑中的模式开关、常量、数值边界和嵌套方法调用',local,async t=>{
 const body='package shop; public class Sale {'+
  ' public static int price(int n, boolean wholesale){if(!wholesale) return regular(n); if(n==2) return 3; return 1;}'+
  ' private static int regular(int n){return java.math.BigDecimal.valueOf(n).multiply(java.math.BigDecimal.TEN).setScale(2, java.math.RoundingMode.DOWN).intValue();} }'
 const f=await fixture(t,body,[['int','shop.Sale.price(2,true)',3],['int','shop.Sale.price(7,false)',70]])
 const live=await f.run()
 assert.equal(live.status,'ok')
 const get=kind=>live.coverage.find(row=>row.id===f.sites.find(s=>s.kind===kind)?.id)
 assert.deepEqual(get('mode').yes,[2])
 assert.deepEqual(get('mode').no,[1])
 assert.deepEqual(get('equal').hits,[1])
 assert.deepEqual(get('units').hits,[2])
 assert.deepEqual(get('rounding').hits,[2])
 assert.deepEqual(get('rounding').yes,[])
 assert.deepEqual(get('rounding').no,[])
})

test('无原程序对照、无效标识、跨版本或取消都不会产生可用的覆盖凭据',local,async t=>{
 const f=await fixture(t),id=f.sites[0].id
 for(const v of [{coverageIds:[id,id]},{coverageIds:[]},{coverageIds:Array(25).fill(id)},
    {coverageIds:['malformed']},{mutationId:id},{source:f.input.source+' '},{caseCount:1},
    {signal:AbortSignal.abort()},{caseCount:0},{caseCount:6},{baselineStdout:'IR1 0 FAIL false\n'}]){
  const result=await f.run(v)
  assert.equal(result.status,'unavailable')
  assert.equal(result.coverage,undefined)
  assert.equal(result.stdout,'')
 }
 const mismatch=await f.run({baselineStdout:f.base.stdout.replace('PASS false','PASS true')})
 assert.equal(mismatch.status,'unavailable')
 assert.equal(mismatch.coverage,undefined)
 const expired=await f.run({timeoutMs:3})
 assert.equal(expired.status,'timeout')
 assert.equal(expired.coverage,undefined)
 await writeFile(f.file,code+' ')
 const changed=await f.run()
 assert.equal(changed.status,'unavailable')
 assert.equal(changed.coverage,undefined)
 releaseMutations(f.sites)
 assert.equal((await f.run()).status,'unavailable')
})
