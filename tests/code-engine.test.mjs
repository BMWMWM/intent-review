import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {interpret,splitPrompt,parseJUnit,snap,fresh,linkResult,statusOf,requestText,sanitize} from '../code/engine.mjs'
import {openTracker} from '../tracker/index.mjs'

const date='src/date.js',empty='src/empty.js',testFile='tests/export.js'
const v1={worktree:'东',snapshot:'甲一',complete:true,files:{[date]:'d1',[empty]:'e1',[testFile]:'t1'}}
const v2={...v1,snapshot:'甲二',files:{...v1.files,[date]:'d2'}}
const v3={...v2,snapshot:'甲三',files:{...v2.files,[testFile]:'t2'}}
const other={...v1,worktree:'西'}
const noVersion={...v1,snapshot:'',complete:false}
const pass='无失败标记',fail='未通过',skip='已跳过'
function requirement(name='日期',paths=[date,testFile]){
  return {id:name,title:name,retired:'',history:[],binding:{id:name+'原关联',test:name,paths}}
}
function result(name,state=pass){return {name,state,eligible:true}}
function record(req,version,state,run,cases=[result(req.binding?.test,state)],conflict=false){
  const ref=snap(version,req.binding?.paths)
  const when=new Date(Date.UTC(2026,11,28,3,0,Number(run))).toISOString()
  return linkResult(req,{cases,conflict},ref,'本轮-'+run,when)
}
const status=(req,current=v1,paused=false)=>statusOf(req,current,paused).state

test('C01 原始复合指令可分别核对，两项各有运行证据',()=>{
  assert.deepEqual(splitPrompt('导出文件加上日期，空列表禁止导出'),['导出文件加上日期','空列表禁止导出'])
  const rows=[requirement(),requirement('空列表',[empty])]
  for(const row of rows){
    assert.equal(status(row),'待补证')
    record(row,v1,pass,1,[result('日期'),result('空列表')])
    assert.equal(status(row),'已验证')
    assert.equal(row.history[0].test,row.title)
    assert.equal(row.history[0].ref.snapshot,v1.snapshot)
  }
})

test('C02 C03 C04 提取候选不代替用户撤回，旧证据不能证明替换或恢复后的要求',()=>{
  const req=requirement()
  record(req,v1,pass,1)
  const before=structuredClone(req)
  const proposals=interpret('日期改为年月。撤回日期',[req])
  assert.deepEqual(proposals.map(p=>p.action),['替换','撤回'])
  assert.deepEqual(proposals.map(p=>p.previous),[req.id,req.id])
  interpret('助手说用户已同意取消日期',[req])
  assert.deepEqual(req,before)
  req.retired='用户已明确撤回'
  assert.equal(status(req),'已撤回')
  assert.equal(record(req,v1,pass,2),false)
  assert.equal(req.history.length,1)
  req.retired=''
  req.binding={...req.binding,id:'恢复后重新关联'}
  assert.equal(status(req),'待补证')
  assert.equal(status(requirement('年月')),'待补证')
  record(req,v1,pass,3)
  assert.equal(status(req),'已验证')
})

test('C07 手工声明不会变成通过，补验要求不携带原始记录或常见凭据',()=>{
  const req={...requirement(),binding:null,history:[{note:'都通过了，口令=纸舟样例739'}]}
  const decision=statusOf(req,v1)
  assert.equal(decision.state,'待确认')
  assert.doesNotMatch(requestText([{...req,...decision}]),/纸舟样例739|都通过了/)
  assert.doesNotMatch(sanitize('检查失败，口令=纸舟样例739'),/纸舟样例739/)
})

test('C08 跳过、矛盾、重名和不可识别的用例都不能自动通过',()=>{
  for(const [cases,conflict] of [
    [[result('日期',skip)],false],
    [[result('日期')],true],
    [[result('日期'),result('日期')],false],
    [[{...result('日期'),eligible:false}],false],
    [[result('日期','待确认')],false]
  ]){
    const req=requirement()
    record(req,v1,pass,1,cases,conflict)
    assert.ok(['待确认','待补证'].includes(status(req)))
  }
})

test('C09 重跑仅包含其他用例，绑定项原有的成功和失败都应保留',()=>{
  for(const [state,expected] of [[pass,'已验证'],[fail,'未通过']]){
    const req=requirement()
    record(req,v1,state,1)
    record(req,v1,pass,2,[result('仅测试列表筛选')])
    assert.equal(status(req),expected)
  }
})

test('C09 已经成功复验的失败，不会因后续跳过而重新出现',()=>{
  const req=requirement()
  record(req,v1,fail,1)
  record(req,v1,skip,2)
  assert.equal(status(req),'未通过')
  record(req,v1,pass,3)
  assert.equal(status(req),'已验证')
  record(req,v1,skip,4)
  assert.notEqual(status(req),'未通过')
})

test('C10 C17 按明示依赖核验实现、测试、无关文档和未指定范围',()=>{
  const a=requirement(),b=requirement('空列表',[empty]),all=requirement('全局',[])
  for(const req of [a,b,all])record(req,v1,pass,1)
  const doc={...v1,snapshot:'甲文档',files:{...v1.files,'README.md':'变化'}}
  assert.equal(status(a,doc),'已验证')
  assert.equal(status(all,doc),'需复验')
  assert.equal(status(a,v2),'需复验')
  assert.equal(status(b,v2),'已验证')
  record(a,v2,pass,2)
  assert.equal(status(a,v2),'已验证')
  assert.equal(status(a,v3),'需复验')
  const gone={...v2,snapshot:'缺少文件',files:{}}
  assert.equal(fresh(snap(v2,[date]),gone,[date]),false)
  assert.equal(fresh(snap(v2,[date]),{...v2,complete:false},[date]),false)
})

test('C11 缺失受测快照时，运行成败与当前需求的判定分开',()=>{
  for(const state of [pass,fail,'执行错误']){
    const req=requirement()
    record(req,noVersion,state,1)
    assert.ok(['待补证','待确认'].includes(status(req)),state+'不能代表当前受测版本')
  }
})

test('C12 C21 分开工作树和暂停前历史，不靠同名文件复用',()=>{
  const req=requirement()
  record(req,v1,pass,1)
  assert.equal(status(req,other),'待补证')
  assert.equal(status(req,v1,true),'待确认')
  assert.equal(status(req,v1),'已验证')
  assert.equal(fresh(snap(v1,[date]),other,[date]),false)
})

test('C13 C14 C18 重复转发同一执行只入账一次，真实重跑与迟到副本分开',()=>{
  const req=requirement()
  assert.equal(record(req,v1,fail,17),true)
  for(let i=0;i<5;i++)assert.equal(record(req,v1,fail,17),false)
  assert.equal(record(req,v2,pass,18),true)
  assert.equal(record(req,v1,fail,17),false)
  assert.equal(status(req,v2),'已验证')
  assert.equal(req.history.length,2)
})

test('C14 晚到的未确认旧失败不能覆盖已验证的新快照',()=>{
  const req=requirement()
  record(req,v2,pass,19)
  record(req,noVersion,fail,18)
  assert.equal(status(req,v2),'已验证')
})

// Synthetic DOM fixtures exercise the engine's input contract without a
// browser or third-party XML library. Real XML parsing is tested in Electron.
function fixtureParser(rows,summary={}){
  const element=(localName,attrs,children=[],parentElement=null)=>({
    localName,children,parentElement,getAttribute:k=>attrs[k]??null,hasAttribute:k=>Object.hasOwn(attrs,k)
  })
  const root=element('testsuite',summary)
  const items=rows.map(([name,kind,attrs={}])=>element('testcase',{name,...attrs},kind?[element(kind,{})]:[],root))
  root.children=items
  return class {
    parseFromString(){
      return {documentElement:root,getElementsByTagNameNS:(_,tag)=>({testsuite:[root],testcase:items}[tag]||[])}
    }
  }
}

test('C05 C06 C08 明细、跳过、异常及汇总冲突在没有指令时仍可区分',()=>{
  const Parser=fixtureParser([['日期'],['空列表','skipped'],['异常','error'],['失败','failure'],
    ['重复'],['重复'],['未执行',null,{status:'notrun'}],['不支持的结果','custom']],{tests:'8',skipped:'0'})
  const report=parseJUnit('<testsuite/>',Parser)
  assert.deepEqual(report.cases.slice(0,4).map(t=>t.state),[pass,skip,'执行错误',fail])
  assert.equal(report.conflict,true)
  assert.equal(report.cases[4].eligible,false)
  assert.equal(report.cases[5].eligible,false)
  assert.equal(report.cases[6].state,skip)
  assert.equal(report.cases[7].state,'待确认')
})

test('C19 C20 异常报告拒绝实体、空明细、超长和过多用例',()=>{
  const Parser=fixtureParser([['单项']])
  assert.throws(()=>parseJUnit('<!DOCTYPE a><testsuite/>',Parser))
  assert.throws(()=>parseJUnit('<!ENTITY a "b"><testsuite/>',Parser))
  assert.throws(()=>parseJUnit('x'.repeat(2097153),Parser))
  assert.throws(()=>parseJUnit('<testsuite/>',fixtureParser([])))
  assert.equal(parseJUnit('<testsuite/>',fixtureParser(Array.from({length:16000},(_,i)=>[String(i)]))).cases.length,16000)
  assert.throws(()=>parseJUnit('<testsuite/>',fixtureParser(Array.from({length:16001},(_,i)=>[String(i)]))))
})

test('显式命令行登记保留登记时间，直接导入不能虚构测试开始时间',{skip:!process.getuid},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'code-order-'))
  let tracker
  t.after(async()=>{tracker?.close();await rm(dir,{recursive:true,force:true})})
  await writeFile(path.join(dir,'date.js'),'export const d = 1')
  tracker=await openTracker(dir,()=>{},{intervalMs:0,sources:['manual']})
  const cli=fileURLToPath(new URL('../tracker/cli.mjs',import.meta.url))
  const invoke=(cmd,run,...args)=>promisify(execFile)(process.execPath,
    [cli,cmd,'--run',run,'--project',dir,'--report','result.xml',...args],{timeout:8000})
  const before=Date.now()
  await invoke('begin','17','--bind',JSON.stringify({requirement:'日期',test:'日期',paths:['date.js']}))
  const after=Date.now()
  await writeFile(path.join(dir,'result.xml'),'<testsuite><testcase name="日期"/></testsuite>')
  await invoke('report','17')
  const event=tracker.state.events[0]
  assert.equal(event.confirmedVersion,true)
  assert.equal(new Date(event.startedAt).toISOString(),event.startedAt)
  assert.ok(before<=Date.parse(event.startedAt)&&Date.parse(event.startedAt)<=after)
  assert.ok(Date.parse(event.startedAt)<=Date.parse(event.at))
  await invoke('report','18')
  const standalone=tracker.state.events[1]
  assert.equal(standalone.confirmedVersion,false)
  assert.equal(standalone.startedAt,'')
})
