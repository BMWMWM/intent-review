import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,realpath,mkdir,rm,writeFile,readFile,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {authorCases,parseIsolatedOutput} from '../desktop/isolated-cases.mjs'
import {planningPrompt} from '../desktop/reviewer.mjs'
import {projectRoot,scan} from '../tracker/project.mjs'

const request={origin:'direct',text:'门店排班应当保留撤班当天之前的日期，按实际天数结算。'}
const plan=[{scenario:'门店排班从2024年12月31日至2025年1月2日。',expected:'实际天数为2天。',basis:'按实际天数结算',prior:0},
 {scenario:'门店排班从2024年1月30日开始，持续一个月加一天。',expected:'撤班日期为2024-03-01。',basis:'门店排班应当保留',prior:0}]
const days='DateRange.of(LocalDate.of(2024,12,31),LocalDate.parse("2025-01-02")).lengthInDays()'
const end='DateRange.of(LocalDate.of(2024,1,30),Period.of(0,1,1)).getEnd()'
const rows=[{index:1,expression:days,expected:'2'},{index:2,expression:end,expected:'2024-03-01'}]
const unix={skip:process.platform==='win32'}
async function setup(t){
 const dir=await realpath(await mkdtemp(join(tmpdir(),'intent-expressions-')))
 t.after(()=>rm(dir,{recursive:true,force:true}))
 const root=join(dir,'app')
 const source=join(root,'src/main/java/example')
 await mkdir(source,{recursive:true})
 await writeFile(join(root,'pom.xml'),'<project/>')
 const file=join(source,'DateRange.java')
 await writeFile(file,`package example;
 import java.time.*;
 public final class DateRange {
  public static DateRange of(LocalDate start, LocalDate end){return null;}
  public static DateRange of(LocalDate start, Period duration){return null;}
  public LocalDate getEnd(){return null;}
  public int lengthInDays(){return 23518;}
  public boolean contains(LocalDate date){return true;}
  public static DateRange parse(String text){return null;}
  public String getPassword(){return "sensitive data";}
  private int getHiddenNumber(){return 2;}
  public int getFilePath(){return 2;}
  // public int getCommentNumber(){return 111;}
  String fake="public int getStringNumber() { return 1; }";
  public static class Helper {public int getNested(){return 1;}}
 }`)
 const project=await projectRoot(root)
 const state=await scan(project,new Map(),null,()=>{},()=>{})
 const capture=join(dir,'input')
 const executable=join(dir,'codex')
 const script=join(dir,'double.cjs')
 const quote=s=>"'"+s.replaceAll("'","'\\''")+"'"
 await writeFile(executable,'#!/bin/sh\nexec '+quote(process.execPath)+' '+quote(script)+' "$@"\n',{mode:0o700})
 const run=async(cases=rows,overrides={})=>{
  await writeFile(script,`const fs=require('node:fs')
   fs.writeFileSync(${JSON.stringify(capture)},fs.readFileSync(0))
   fs.writeFileSync(process.argv[process.argv.indexOf('--output-last-message')+1],${JSON.stringify(JSON.stringify({cases}))})`)
  return authorCases({request,plan,project,state,executable,timeoutMs:5000,...overrides})
 }
 return {run,capture,file}
}
test('只提交公开声明，重建为独立的有类型断言，保留真实索引与可核实预期',unix,async t=>{
 const {run,capture}=await setup(t)
 const result=await run()
 assert.equal(result.cases.length,2)
 assert.deepEqual(result.cases.map(c=>c.planIndex),[0,1])
 assert.ok(result.cases[1].feedback.includes(plan[1].expected))
 assert.match(result.source,/java.time.LocalDate value = example.DateRange.of/)
 const text=await readFile(capture,'utf8')
 assert.match(text,/static DateRange DateRange.of/)
 assert.doesNotMatch(text,/sensitive data|23518|getPassword|getHiddenNumber|getFilePath|getCommentNumber|getStringNumber|getNested|example\.|\/Users\//)
 const out=parseIsolatedOutput('IR1 0 FAIL 1\nIR1 1 PASS 2024-03-01\n',result.cases)
 assert.deepEqual(out,[{status:'fail',actual:'1'},{status:'pass',actual:'2024-03-01'}])
})
test('越权调用、拼接、未声明方法、假造输入、伪造预期与重复索引不会进入程序',unix,async t=>{
 const {run}=await setup(t)
 for(const expression of ['2','System.exit(0)','DateRange.of().getClass()',
  days+'; System.exit(0)',days.replace('2024','2023'),days.replace('lengthInDays','getCommentNumber'),
  days.replace('lengthInDays','getPassword'),days.replace('lengthInDays','getNested'),
  days.replace('lengthInDays','getHiddenNumber'),days.replace('lengthInDays','getFilePath'),
  days.replace('2025-01-02','/home/demo/.env'),days.replace('2025-01-02','2025-01-02\\u0022')]){
  const result=await run([{...rows[0],expression},rows[1]])
  assert.deepEqual(result.cases.map(c=>c.planIndex),[1],expression)
 }
 await assert.rejects(run([{...rows[0],expected:'3'}]))
 await assert.rejects(run([rows[0],rows[0]]))
})
test('项目版本失效、只读、带敏感原文或无计划不得调用模型',unix,async t=>{
 const {run,capture,file}=await setup(t)
 for(const overrides of [{request:{...request,origin:'relay'}},{request:{...request,text:'只解释，不要改动文件。'}},
  {plan:[]},{request:{...request,text:request.text+' 密码为秘密。'}},{signal:AbortSignal.abort()}]){
  await assert.rejects(run(undefined,overrides))
 }
 await writeFile(file,'package example;')
 await assert.rejects(run())
 await assert.rejects(stat(capture))
})
test('异常和异常输出不能形成可自动反馈的业务失败',()=>{
 const cases=[{type:'int',assertion:'2'}]
 for(const text of ['IR1 0 FAIL 2','IR1 0 PASS 3','IR1 0 FAIL /etc/path','IR1 0 ERROR','IR1 1 FAIL 3','IR1 0 FAIL 1\nIR1 0 FAIL 1','IR1 0 FAIL 1234567','']){
  assert.deepEqual(parseIsolatedOutput(text,cases),[{status:'error'}])
 }
})
test('规划仅放行有效完整日期，不接受日期形状的敏感编号',()=>{
 assert.ok(planningPrompt({...request,text:request.text+'开始于2024-02-29。'}))
 for(const unsafe of ['2025-02-29','2024-01-01234567','13812345678','2023-13-01','密码=2024-01-01','/private/app']){
  assert.throws(()=>planningPrompt({...request,text:request.text+unsafe}))
 }
})

test('布尔断言核对判断方向，不能把不包含反向转交为包含',unix,async t=>{
 const {run}=await setup(t)
 const plan=[{scenario:'门店排班从2024年12月31日至2025年1月2日，判断撤班日。',expected:'不包含撤班当天。',basis:'门店排班应当保留',prior:0}]
 const row={index:1,expression:days.replace('lengthInDays()','contains(LocalDate.of(2025,1,2))'),expected:'false'}
 const result=await run([row],{plan})
 assert.equal(result.cases[0].assertion,'false')
 assert.ok(result.cases[0].feedback)
 await assert.rejects(run([{...row,expected:'true'}],{plan}))
})
