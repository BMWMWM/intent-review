import test from 'node:test'
import assert from 'node:assert/strict'
import {copyFile,mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {contract,groupsFor,recommend} from '../code/contracts.mjs'
import {analyzePrompt} from '../code/requirements.mjs'
import {generate,saveGenerated} from '../desktop/generator.mjs'
import {prepare,run} from '../desktop/test-runner.mjs'
import {projectRoot} from '../tracker/project.mjs'

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'生成验收脚本 '))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const {worktree}=await projectRoot(root)
  return {root,worktree,save:titles=>saveGenerated(root,worktree,titles)}
}

async function planFor(t,root,{entry,report}){
  try{
    const plan=await prepare(root,entry,report)
    t.diagnostic(plan.runtimeLabel)
    return plan
  }catch(err){
    if(err.code!=='RUNTIME_UNAVAILABLE'||!/\.(py|java)$/.test(entry))throw err
    t.skip(err.message)
  }
}

for(const [language,folder,file,threshold] of [
  ['Python','Python折扣','discount.py',100],
  ['Java','Java运费','Shipping.java',50],
  ['Node.js',null,'postage.mjs',50]
]){
  test(language+' 从三条需求生成真实断言，首次仅临界值失败，修复后全部通过',async t=>{
    const {root,worktree,save}=await fixture(t)
    const target=join(root,file)
    let text
    if(folder){
      const dir=new URL('../examples/'+folder+'/',import.meta.url)
      for(const name of ['README.md',file])await copyFile(new URL(name,dir),join(root,name))
      const guide=await readFile(join(root,'README.md'),'utf8')
      text=guide.split('```text')[1].split('```')[0].trim()
    }else{
      await writeFile(target,'export function fee(total){return total > 50 ? 0 : 6}')
      text='postage.mjs 的 fee(49) 应返回 6\npostage.mjs 的 fee(50) 应返回 0\npostage.mjs 的 fee(51) 应返回 0'
    }
    const {proposals}=analyzePrompt(text)
    const titles=proposals.map(row=>row.title)
    assert.deepEqual(titles,text.split(/\r?\n/))
    assert.equal(titles.length,3)
    const [specs]=groupsFor(proposals,{[file]:true})
    assert.deepEqual(specs.map(c=>c.args[0]),[threshold-1,threshold,threshold+1])
    const generated=await save(titles)
    const {entry,report,source}=generated
    assert.equal(generated.language,language)
    assert.equal(generated.file,file)
    assert.equal(await readFile(join(root,entry),'utf8'),source)
    assert.deepEqual(recommend({[file]:true,[entry]:true}),{entry,report,count:1})
    assert.ok(!(await readdir(root)).includes(report))
    const plan=await planFor(t,root,generated)
    if(!plan)return
    const first=await run(plan)
    assert.equal(first.exitCode,1,first.error)
    assert.equal(first.ok,false)
    assert.equal(first.worktree,worktree)
    assert.equal(first.confirmedVersion,true,first.error)
    assert.equal(first.report.path,report)
    const results=xml=>Array.from(xml.matchAll(/<testcase name=["']([^"']+)["']>(.*?)<\/testcase>/gs),
      ([,title,body])=>[title,body.startsWith('<failure')?'失败':body?'异常':'通过'])
    assert.deepEqual(results(first.report.xml),titles.map((title,i)=>[title,i===1?'失败':'通过']))
    const original=await readFile(target,'utf8')
    const fixed=original.replace('total > '+threshold,'total >= '+threshold)
    assert.notEqual(fixed,original)
    await writeFile(target,fixed)
    const second=await run(plan)
    assert.equal(second.ok,true,second.error)
    assert.equal(second.exitCode,0)
    assert.equal(second.confirmedVersion,true)
    assert.notEqual(second.snapshot,first.snapshot)
    assert.equal(second.files[entry],first.files[entry])
    assert.notEqual(second.files[file],first.files[file])
    assert.deepEqual(results(second.report.xml),titles.map(title=>[title,'通过']))
    assert.deepEqual(await save(titles),generated)
    assert.equal(await readFile(join(root,report),'utf8'),second.report.xml)
  })
}

test('只接受同一文件的常量参数和预期值，拒绝表达式、对象、越界路径和数量',async t=>{
  const {save,root}=await fixture(t)
  await writeFile(join(root,'Calc.mjs'),'export function add(a,b){return a+b}')
  const valid='Calc.mjs 的 add(2,3) 应返回 5'
  for(const title of [
    'Calc.mjs 的 add(process.exit(9),3) 应返回 5',
    'Calc.mjs 的 add(2,3) 应返回 2+3',
    'Calc.mjs 的 add({"值":2},3) 应返回 5',
    'Calc.mjs 的 add(1,2,3,4,5,6,7,8,9) 应返回 45',
    '../Calc.mjs 的 add(2,3) 应返回 5',
    'Calc.mjs 的 constructor(1) 应返回 1',
    'Calc.py 的 __import__("os") 应返回 1',
    'Calc.java 的 main("参数") 应返回 1'
  ]){
    assert.equal(contract(title),undefined)
    await assert.rejects(save([valid,title]))
  }
  for(const titles of [[],[valid,valid],[valid,'Other.mjs 的 add(2,3) 应返回 5'],
    Array.from({length:31},(_,i)=>'Calc.mjs 的 add(0,'+i+') 应返回 '+i)]){
    assert.throws(()=>generate(titles))
  }
  assert.deepEqual(await readdir(root),['Calc.mjs'])
})

for(const [file,body,payload] of [
  ['Echo.mjs','export function echo(x){return x}','"); throw Error("不应执行"); //'],
  ['Echo.py','def echo(x): return x','"); raise RuntimeError("不应执行") #'],
  ['Echo.java','public class Echo { public static String echo(String x){return x;} public static boolean echo(boolean x){return x;} }','"); throw new Error("不应执行"); //']
]){
  test(file+' 引号、命令样式的字符串和标签按普通数据传递，布尔值按原类型比较',async t=>{
    const {root,save}=await fixture(t)
    await writeFile(join(root,file),body)
    const literal=JSON.stringify(payload+' <片段>&')
    const generated=await save([file+' 的 echo('+literal+') 应返回 '+literal,file+' 的 echo(true) 应返回 true'])
    assert.ok(!generated.source.includes(payload))
    const plan=await planFor(t,root,generated)
    if(!plan)return
    const result=await run(plan)
    assert.equal(result.ok,true,result.error)
    assert.equal(result.confirmedVersion,true)
    assert.match(result.report.xml,/&lt;片段&gt;&amp;/)
    assert.doesNotMatch(result.report.xml,/<failure|<error|<片段>/)
  })
}

test('生成时拒绝不同工作树、覆盖已有报告或改写用户编辑过的脚本',async t=>{
  const {root,save}=await fixture(t)
  const titles=['Calc.mjs 的 add(2,3) 应返回 5']
  const {entry,report}=generate(titles)
  const script=join(root,entry),path=join(root,report)
  await writeFile(join(root,'Calc.mjs'),'export function add(a,b){return a+b}')
  await assert.rejects(saveGenerated(root,'其他项目',titles))
  await writeFile(path,'保留原有报告')
  await assert.rejects(save(titles))
  assert.equal(await readFile(path,'utf8'),'保留原有报告')
  assert.ok(!(await readdir(root)).includes(entry))
  await rm(path)
  await save(titles)
  await writeFile(script,'保留用户修改')
  await assert.rejects(save(titles))
  assert.equal(await readFile(script,'utf8'),'保留用户修改')
})

test('仅推荐根目录唯一入口，多个标准测试不擅自选择',()=>{
  const one=recommend({'test_cost.py':true,'src/test.other.py':true})
  assert.deepEqual(one,{entry:'test_cost.py',report:'结果.xml',count:1})
  assert.equal(recommend({'test_cost.py':true,'price_test.py':true}).entry,'')
  assert.equal(recommend({'price_test.py':true},'目录/报告.xml').report,'目录/报告.xml')
  assert.equal(recommend({'模块/test_cost.py':true}).count,0)
})
