import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir,mkdtemp,writeFile,readFile,rm,readdir,symlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {projectRoot,scan} from '../tracker/project.mjs'
import {runtimeFor} from '../desktop/runtime.mjs'
import {inspectSources,selectPlans,writePlans} from '../desktop/insight.mjs'
import {detectFrameworks} from '../code/insights-view.mjs'

const doc=`def charge(cost, vip=False, voucher=False):
    """
    >>> charge(99, False, True)
    80
    >>> charge(120)
    100
    voucher (bool): If True, the vip option is ignored.
    """
    if cost >= 100:
        return cost - 20
    return cost
`
async function fixture(t,text=doc,tests=''){
 const folder=await mkdtemp(join(tmpdir(),'insight-'))
 t.after(()=>rm(folder,{recursive:true,force:true}))
 const root=join(folder,'示例')
 await mkdir(join(root,'src'),{recursive:true})
 await writeFile(join(root,'src/pricing.py'),text)
 if(tests){
  await mkdir(join(root,'tests'))
  await writeFile(join(root,'tests/test_pricing.py'),tests)
 }
 const project=await projectRoot(root)
 const state=await scan(project,new Map(),null,()=>{},()=>{})
 const run=async()=>inspectSources(root,await scan(project,new Map(),null,()=>{},()=>{}))
 const data=await inspectSources(root,state)
 return {root,folder,data,run,project,state}
}
const python=await runtimeFor(tmpdir()+'/intent-review-cases','sample.py')
const enabled={skip:!python&&'未安装受支持的系统 Python'}
test('源码分析只读，不导入项目；根据文档示例和参数优先级生成新断言',enabled,async t=>{
 const {data,root,run}=await fixture(t,'raise RuntimeError("扫描时不能导入")\n'+doc,
  'import pytest\nfrom pricing import charge\n@pytest.mark.parametrize("args, expected", [([99,False,True],80)])\ndef test_cost(args, expected):\n    assert charge(*args) == expected\n')
 assert.equal(data.plans.length,3)
 const novel=data.plans.filter(x=>x.relation)
 assert.equal(novel.length,1)
 assert.match(novel[0].title,/vip=True, voucher=True.*80/)
 assert.equal(novel[0].evidence,'')
 assert.match(data.plans.find(r=>r.title.includes('vip=False')).evidence,/test_pricing/)
 assert.deepEqual(await readdir(join(root,'tests')),['test_pricing.py'])
 const ids=novel.map(r=>r.id)
 const {written}=await writePlans(data,ids)
 const body=await readFile(join(root,written[0]),'utf8')
 assert.match(body,/expected = 80/)
 assert.match(body,/assert actual == expected/)
 assert.doesNotMatch(body,/RuntimeError|cost - 20/)
 const repeat=await run()
 assert.ok(repeat.plans.find(p=>p.id===ids[0]).evidence)
 await assert.rejects(writePlans(repeat,ids))
})
test('拒绝伪造标识、跨项目变化、空选项和已有文件',enabled,async t=>{
 const {root,data}=await fixture(t)
 const id=data.plans[0].id
 for(const invalid of [[],['a'],[id,id],Array(31).fill(id)])assert.throws(()=>selectPlans(data,invalid))
 const {scripts}=selectPlans(data,[id])
 const target=join(root,scripts[0].relative)
 await writeFile(target,'这里有用户文件')
 await assert.rejects(writePlans(data,[id]))
 assert.equal(await readFile(target,'utf8'),'这里有用户文件')
})
test('未找到独立预期、表达式、条件例外、矛盾和敏感值不得直接转成断言',enabled,async t=>{
 const input=doc.replace('>>> charge(120)','>>> charge(99, False, True)').replace('is ignored.','is ignored unless overridden.')
   .replace('    100\n','    100\n    >>> charge(open("a"))\n    0\n    >>> charge("password=abcdefg")\n    1\n')
 const {data}=await fixture(t,input)
 assert.equal(data.plans.length,0)
 assert.match(data.view.warning,/冲突/)
 assert.ok(data.view.rules.length>0)
 assert.doesNotMatch(JSON.stringify(data.view),/abcdefg/)
})
test('生成文件不能越过测试目录链接或在暂停后继续写入',enabled,async t=>{
 const {data,root,folder}=await fixture(t,doc,'# empty')
 const ids=[data.plans[0].id]
 await assert.rejects(writePlans(data,ids,()=>false))
 await rm(join(root,'tests'),{recursive:true})
 const alt=join(folder,'outside')
 await mkdir(alt)
 await symlink(alt,join(root,'tests'),'dir')
 await assert.rejects(writePlans(data,ids))
 assert.deepEqual(await readdir(alt),[])
})
test('可同时识别三种工程；不将构建输出和普通脚本视为自动启动依据',()=>{
 assert.deepEqual(detectFrameworks({'pom.xml':'x','build.gradle.kts':'x','tests/test_orders.py':'x'}),['pytest','maven','gradle'])
 assert.deepEqual(detectFrameworks({'app.py':'x','mod/pom.xml':'x','settings.json':'x'}),[])
})
