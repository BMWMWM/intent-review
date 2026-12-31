import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,realpath,mkdir,rm,writeFile,readFile,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {authorCases,parseIsolatedOutput} from '../desktop/isolated-cases.mjs'
import {planningPrompt,parseOpinion} from '../desktop/reviewer.mjs'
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
  public boolean isConnected(DateRange other){return true;}
  public boolean overlaps(DateRange other){return true;}
  public DateRange union(DateRange other){return this;}
  public LocalDate getStart(){return null;}
  public LocalDate getEndInclusive(){return null;}
  public static DateRange ofClosed(LocalDate first, LocalDate last){return null;}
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

const event=(scenario,expected)=>({scenario,expected,basis:'门店排班应当保留',prior:0})
const day=n=>'LocalDate.of(2024,4,'+n+')'
const interval=(a,b)=>'DateRange.of('+day(a)+','+day(b)+')'
const left=interval(1,3),right=interval(3,5)
const pair='门店排班第一段2024年4月1日到2024年4月3日，第二段2024年4月3日到2024年4月5日，同一天交接。'
const initial='门店排班从2024年04月01日到2024年04月03日，查询开始日。'
const final=initial.replace('开始日','撤班日')
const query=n=>left+'.contains('+day(n)+')'
const row=(index,expression,expected)=>({index,expression,expected})
test('首日、撤班日与相邻区间可绑定到单一明确的业务判断',unix,async t=>{
 const {run}=await setup(t)
 const plan=[
  event(initial,'当天上班。'),event(final,'当天不上班。'),event(pair,'同日交接可以连起来。'),event(pair,'不能算重复值班。'),
  event(initial,'没有例外，包含开始日。')
 ]
 const cases=[row(1,query(1),'true'),row(2,query(3),'false'),row(3,left+'.isConnected('+right+')','true'),
  row(4,left+'.overlaps('+right+')','false'),row(5,query(1).replaceAll('.of(2024,4,1)','.parse("2024-04-01")'),'true')]
 const result=await run(cases,{plan})
 assert.equal(result.cases.length,5)
 assert.ok(result.cases.every(r=>r.feedback))
 const wrong=cases.map(r=>({...r,expected:r.expected==='true'?'false':'true'}))
 await assert.rejects(run(wrong,{plan}))
})
test('不能仅以日期集合相同证明查询参数、端点或交接次序正确',unix,async t=>{
 const {run}=await setup(t)
 const plan=[event(initial,'包含开始日。'),event(final,'不包含撤班日。'),event(final,'当天不上班。'),
  event(pair,'合并后为4天。'),event(initial,'不能不包含开始日。')]
 const cases=[row(1,query(3),'true'),row(2,query(1),'false'),row(3,query(3).replace('.of(','.ofClosed('),'false'),
  row(4,interval(1,5)+'.union('+right+').lengthInDays()','4'),row(5,query(1),'false')]
 await assert.rejects(run(cases,{plan}),{reviewFailure:'ungrounded'})
})
test('年、月、周、日及混合周期必须与导入数据一致',unix,async t=>{
 const {run}=await setup(t)
 const data=[['1年','P1Y','2025-01-30'],['1个月','P1M','2024-02-29'],['1周','P1W','2024-02-06'],
  ['1天','P1D','2024-01-31'],['一个月加一天','P1M1D','2024-03-01']]
 const plan=data.map(([unit,,d])=>event('门店排班导入从2024年01月30日开始，周期为'+unit+'。','撤班日期为'+d+'。'))
 const parsed=p=>'DateRange.parse("2024-01-30/'+p+'").getEnd()'
 const cases=data.map(([,p,d],i)=>row(i+1,parsed(p),d))
 assert.equal((await run(cases,{plan})).cases.length,5)
 await assert.rejects(run(cases.map(r=>({...r,expression:parsed('P2M1D')})),{plan}))
 const wrong=['DateRange.of(LocalDate.parse("2024-01-30"),Period.of(0,1,1)).getEnd()',
  parsed('P1M'),parsed('P1M1D').replace('getEnd','getStart'),parsed('P1M1D').replace('getEnd','getEndInclusive')]
 for(const expression of wrong)await assert.rejects(run([row(5,expression,'2024-03-01')],{plan}))
})
test('两位月日可核对，不猜测省略的年份或多位中文计数',unix,async t=>{
 const {run}=await setup(t)
 const plan=[event(initial,'实际天数不应该是2天。'),event(initial,'实际天数为二十二天。'),
  event(initial,'撤班日为24年04月03日。'),event(initial,'撤班日为4月3日。')]
 await assert.rejects(run([row(1,left+'.lengthInDays()','2'),row(2,left+'.lengthInDays()','2'),
  row(3,left+'.getEnd()','2024-04-03'),row(4,left+'.getEnd()','2024-04-03')],{plan}))
})
test('含有效日期的反例可核对，号码、无效日期、密钥和路径仍受保护',()=>{
 const raw={summary:'门店按实际天数结算。',kind:'gap',reason:'已有断言只覆盖月内排班。',prior:0,
  scenario:'门店排班在2024-02-29开始。',expected:'撤班日为2024-03-01。',basis:'实际天数结算',
  implementation:'DateRange.java',nearest:'simpleDays',difference:'新增场景跨越闰年二月的末日。',novelty:'distinct'}
 const run=expected=>parseOpinion(JSON.stringify({...raw,expected}),[],request,
  {implementations:[{file:'DateRange.java'}],tests:[{name:'simpleDays'}]})
 assert.equal(run(raw.expected).anchored,true)
 for(const text of ['日期2023-02-29。','日期2024-02-2908。','电话13812345678。','密码2024-02-29。','文件路径/var/tmp。']){
  assert.throws(()=>run(text))
 }
})
