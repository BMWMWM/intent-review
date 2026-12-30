import test from 'node:test'
import assert from 'node:assert/strict'
import {armAll,eligibleForRun,evaluateReport,observeTurn,pendingTurn,autoDelay} from '../code/verification.mjs'
import {snap} from '../code/engine.mjs'

const project={complete:true,worktree:'当前',snapshot:'版本',files:{'文件.js':'摘要'}}
const report={path:'结果.xml',hash:'首次',mtimeMs:123,cases:['甲','乙'].map(name=>({name,eligible:true}))}
const rows=()=>[{id:'要求甲'},{id:'要求乙'}]
const arm=(r,pairs,xml=report)=>armAll(r,pairs,project,xml,()=>crypto.randomUUID(),231,snap)
const both=[['要求甲','甲'],['要求乙','乙']]

test('批量登记一次完成、不采信老结果，原有影响范围和代次只在同报告同用例时保留',()=>{
 const r=rows()
 assert.equal(arm(r,both),2)
 const id=r[0].binding.id
 assert.deepEqual(r[1].binding.paths,[])
 assert.equal(r[1].binding.waiting,true)
 assert.equal(r[1].binding.baseline.hash,report.hash)
 r[0].binding.paths=['文件.js']
 arm(r,both)
 assert.equal(r[0].binding.id,id)
 assert.equal(r[0].binding.baseline.ref.files['文件.js'],'摘要')
 arm(r,both,{...report,path:'其他.xml'})
 assert.notEqual(r[0].binding.id,id)
 assert.deepEqual(r[0].binding.paths,[])
 assert.equal(eligibleForRun(r,report.path).length,0)
})

test('同名、重复占用、要求撤回、无效快照均不会写入部分关联',()=>{
 const r=rows()
 assert.throws(()=>arm(r,[both[0],['要求乙','甲']]))
 assert.throws(()=>arm(r,[both[0],both[0]]))
 assert.throws(()=>arm(r,both,{...report,conflict:true}))
 assert.throws(()=>arm(r,both,{...report,cases:[...report.cases,report.cases[1]]}))
 assert.throws(()=>armAll(r,both,{...project,complete:false},report))
 assert.deepEqual(r,rows())
 arm(r,both)
 const before=structuredClone(r)
 assert.throws(()=>arm(r,[['要求乙','甲']]))
 assert.throws(()=>arm(r,[['要求乙',''],['要求甲','']]))
 assert.deepEqual(r,before)
 r[1].retired='取消'
 assert.throws(()=>arm(r,both))
})

test('跳过旧关联后新要求可独占该用例，历史中的冲突用例不自动复验',()=>{
 const r=rows()
 arm(r,both)
 r[1].binding.test='甲'
 assert.deepEqual(eligibleForRun(r,report.path),[])
 arm(r,[['要求甲',''],['要求乙','甲']])
 assert.equal(r[0].binding,null)
 assert.deepEqual(eligibleForRun(r,report.path),[r[1]])
})

test('仅有结束通知或成功 XML 都不代表通过，非零退出必须有失败明细',()=>{
 const run={confirmedVersion:true,complete:true,snapshot:'甲',exitCode:0}
 assert.equal(evaluateReport(report,run),'')
 for(const bad of [{exitCode:2},{complete:false},{confirmedVersion:false},{snapshot:''}])
  assert.ok(evaluateReport(report,{...run,...bad}))
 assert.ok(evaluateReport({...report,conflict:true},run))
 assert.equal(evaluateReport({cases:[{state:'未通过'}]},{...run,exitCode:1}),'')
})

test('跨轮次、跨来源、先到结束和缺失结束的调度，命令行不等结束通知',()=>{
 const m=new Map()
 const emit=(type,id,source='codex')=>observeTurn(m,{type,sessionId:'甲',taskId:id,at:new Date().toISOString(),source})
 emit('prompt','1','manual')
 emit('stop','1')
 emit('prompt','1')
 assert.equal(pendingTurn(m),false)
 emit('prompt','2')
 emit('stop','2','cursor')
 assert.equal(pendingTurn(m),true)
 assert.equal(autoDelay({pending:true,ended:true}),15000)
 emit('error','2')
 assert.equal(pendingTurn(m),false)
 emit('prompt','')
 emit('stop','')
 assert.equal(pendingTurn(m),false)
 emit('prompt','')
 assert.equal(pendingTurn(m),true)
 assert.equal(autoDelay({pending:false,ended:true}),2200)
 assert.equal(autoDelay({pending:false,ended:false}),6500)
 for(let n=0;n<150;n++)emit('prompt',String(n))
 assert.equal(m.size,100)
})
