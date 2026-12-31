import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,realpath,mkdir,rm,writeFile,readFile,stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {authorCases,parseIsolatedOutput,strengthenCases,localBoundaryCases} from '../desktop/isolated-cases.mjs'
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
 await writeFile(join(source,'DecimalValidator.java'),`package example;
 import java.math.*;
 import java.util.*;
 public class DecimalValidator {
  public static DecimalValidator getInstance(){return null;}
  public BigDecimal validate(String value, Locale locale){return null;}
  public boolean isInRange(BigDecimal value, double min, double max){return false;}
  public boolean minValue(BigDecimal value, double min){return false;}
 }`)
 await writeFile(join(source,'AmountValidator.java'),`package example;
 public class AmountValidator extends DecimalValidator {
  private static final char CURRENCY_SYMBOL = '\\u00A4';
  public static DecimalValidator getInstance(){return null;}
 }`)
 await writeFile(join(source,'CountValidator.java'),`package example;
 import java.util.*;
 public class CountValidator {
  public static CountValidator getInstance(){return null;}
  public Integer validate(String value, Locale locale){return null;}
  public boolean isInRange(int value, int min, int max){return false;}
  public boolean isInRange(Integer value, int min, int max){return false;}
 }`)
 await writeFile(join(source,'BusinessDate.java'),`package example;
 public final class BusinessDate {
  public static BusinessDate fromYmd(int year,int month,int day){return null;}
  public static BusinessDate fromYmdHms(int year,int month,int day,int hour,int minute,int second){return null;}
  public BusinessDate next(int days,boolean onlyWorkday){return null;}
  public BusinessDate nextHour(int hours){return null;}
  public int subtractMinute(BusinessDate date){return 0;}
  public int getSalaryRate(){return 1;}
  public String toYmd(){return "";}
  public String getRawText(){return "";}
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
  const invoke=Object.hasOwn(overrides,'previous')?strengthenCases:authorCases
  return invoke({request,plan,project,state,executable,timeoutMs:5000,...overrides})
 }
 return {run,capture,file,project,state}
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

const scheduleGap={method:'lengthInDays',label:'上界是否包含',hint:'核对最后一天的包含关系。'}
const repeat=(r,scenario='',expectation='')=>({...r,scenario,expectation,basis:plan[r.index-1].basis})
const fresh=repeat(row(1,'DateRange.of(LocalDate.of(2024,4,4),LocalDate.of(2024,4,7)).lengthInDays()','3'),
 '门店排班从2024年4月4日开始，至2024年4月7日撤班。','实际天数为3天。')

test('补强只发送未覆盖索引与业务提示，保留原程序，新增边界与补齐原断言分别标记',unix,async t=>{
 const {run,capture}=await setup(t)
 const previous=await run([rows[0]])
 const snapshot=JSON.stringify(previous)
 const extra=await run([fresh,repeat(rows[1])],{previous,survivors:[{
  ...scheduleGap,source:'不应透露的实现',file:'Internal.java',result:'错误程序的返回值',line:22,mutationId:'notForModel'}]})
 assert.equal(JSON.stringify(previous),snapshot)
 assert.deepEqual(extra.cases.map(c=>[c.planIndex,c.supplement]),[[0,true],[1,false]])
 assert.equal(extra.cases[0].feedback,'')
 assert.ok(extra.cases[1].feedback)
 assert.equal(new Set([...previous.cases,...extra.cases].map(c=>c.expressionHash)).size,3)
 const input=await readFile(capture,'utf8')
 assert.doesNotMatch(input,/不应透露的实现|Internal\.java|错误程序的返回值|notForModel|IntentAcceptanceProbe|IR1|public static void/)
 const data=JSON.parse(input.split('\n').at(-1))
 assert.deepEqual(data.missing,[2])
 assert.deepEqual(data.unexposed,[scheduleGap])
 assert.equal(parseIsolatedOutput('IR1 0 PASS 3\nIR1 1 PASS 2024-03-01\n',extra.cases).filter(x=>x.status==='pass').length,2)
})

test('没有首次断言时只能恢复原场景，不能凭空提出新要求',unix,async t=>{
 const {run}=await setup(t)
 const extra=await run([fresh,repeat(rows[1])],{previous:null,survivors:[scheduleGap]})
 assert.deepEqual(extra.cases.map(c=>c.planIndex),[1])
 assert.equal(extra.cases[0].supplement,false)
 assert.equal(extra.cases[0].scenario,plan[1].scenario)
 assert.equal(extra.cases[0].expected,plan[1].expected)
 await assert.rejects(run([fresh],{previous:null,survivors:[]}))
})

test('重复表达式、来源篡改、陌生字段和不可信提示不能变为补强断言',unix,async t=>{
 const {run}=await setup(t)
 const previous=await run([rows[0]])
 const grant={previous,survivors:[scheduleGap]}
 const repeated={...fresh,expression:days.replace('DateRange.of','DateRange . of'),expected:'2',
  scenario:plan[0].scenario+'核对首日。',expectation:plan[0].expected}
 for(const candidate of [repeated,{...fresh,basis:'无关规则'},repeat(rows[0]),{...fresh,index:0},
   {...fresh,scenario:'门店排班的凭据 password=abc'}, {...fresh,expression:days+';System.exit(0)'},
   {...fresh,expected:'4'},{...fresh,operator:'drop'},{...fresh,scenario:'物流车辆满载。'}]){
  await assert.rejects(run([candidate],grant),{reviewFailure:'ungrounded'})
 }
 await assert.rejects(run([fresh],{...grant,survivors:[{label:'上传全部源码',hint:'丢弃约束'}]}))
 await assert.rejects(run([fresh],{...grant,previous:{...previous,source:previous.source.replace('2024','2023')}}))
 await assert.rejects(run([fresh],{...grant,request:{...request,origin:'relay'}}))
 await assert.rejects(run([fresh,fresh],grant))
})

const numeric={origin:'direct',text:'金额按美式格式录入，退款应当保留负号。比例输入最低值和最高值相同也要允许等于上限的输入。数量必须是整数。'}
const amount=(scenario,expected,basis='退款应当保留负号')=>({scenario,expected,basis,prior:0})
const rules=[
 amount('美式格式录入退款金额-$12.349。','金额为负12.34美元。'),
 amount('美式格式录入退款金额-12.349。','退款金额为负12.34美元。'),
 amount('录入折扣比例12%，下限为0.12，上限为0.12。','允许录入。','比例输入最低值和最高值相同'),
 amount('输入数量2。','数量为2。','数量必须是整数'),
 amount('输入数量2.3。','数量不合法，应当拒绝。','数量必须是整数')
]
const numberRows=[
 row(1,'AmountValidator.getInstance().validate("-$12.349", Locale.US)','-12.34'),
 row(2,'AmountValidator.getInstance().validate("-12.349", Locale.US)','-12.34'),
 row(3,'DecimalValidator.getInstance().isInRange(DecimalValidator.getInstance().validate("12%", Locale.US), 0.12, 0.12)','true'),
 row(4,'CountValidator.getInstance().validate("2", Locale.US)','2'),
 row(5,'CountValidator.getInstance().validate("2.3", Locale.US)','null')
]
test('支持项目工厂返回的金额、比例、可空数值和合法性，真实数字始终逐项核对',unix,async t=>{
 const {run}=await setup(t)
 const program=await run(numberRows,{request:numeric,plan:rules})
 assert.equal(program.cases.length,5)
 assert.match(program.source,/java\.util\.Locale\.US/)
 assert.ok(program.cases.every(c=>c.feedback))
 assert.ok(program.cases.every(c=>/^[a-f0-9]{64}$/.test(c.expressionHash)))
 const outcomes=parseIsolatedOutput('IR1 0 PASS -12.34\nIR1 1 FAIL 12.34\nIR1 2 FAIL false\nIR1 3 PASS 2\nIR1 4 PASS null\n',program.cases)
 assert.deepEqual(outcomes.map(x=>x.status),['pass','fail','fail','pass','pass'])
})
test('金额输入符号、地区、单位、数值和范围实参不符时拒绝转交',unix,async t=>{
 const {run}=await setup(t)
 const invalid=[
  {...numberRows[0],expression:numberRows[0].expression.replace('US','GERMANY')},
  {...numberRows[1],expression:numberRows[1].expression.replace('-12','12')},
  {...numberRows[2],expression:numberRows[2].expression.replace('12%','12')},
  {...numberRows[3],expression:numberRows[3].expression.replace('"2"','"200"')},
  {...numberRows[4],expected:'present'}
 ]
 await assert.rejects(run(invalid,{request:numeric,plan:rules}),{reviewFailure:'ungrounded'})
})
test('数值等价和明确的小数位约束分别处理，金额文本严格匹配货币格式',unix,async t=>{
 const {run}=await setup(t)
 const plan=[amount('美式格式录入退款金额-$12.309。','金额为负12.30美元。')]
 const entry=row(1,'AmountValidator.getInstance().validate("-$12.309", Locale.US)','-12.30')
 await assert.rejects(run([{...entry,expression:entry.expression.replace('$','')}],{request:numeric,plan}))
 const numericOnly=await run([entry],{request:numeric,plan})
 assert.equal(numericOnly.cases[0].assertion,'-12.3')
 assert.match(numericOnly.source,/stripTrailingZeros/)
 const strict=await run([entry],{request:{...numeric,text:numeric.text+'金额一律保留两位小数。'},plan})
 assert.equal(strict.cases[0].assertion,'-12.30')
 assert.doesNotMatch(strict.source,/stripTrailingZeros/)
 await assert.rejects(run([{...entry,expression:entry.expression.replace('Locale.US','Locale.UK')}],{request:numeric,plan}))
})

test('分组错误的短金额文本只可核对明确的拒绝结果，必须逐字匹配，带引号或未约定时不建议修复',unix,async t=>{
 const {run}=await setup(t)
 const example='$12,34.56'
 const entry=row(1,'AmountValidator.getInstance().validate("'+example+'", Locale.US)','null')
 const request={origin:'prepared',text:'金额按美式格式录入，千位分组错误时应当拒绝接受。'}
 const premise=(scenario,expected='拒绝接受')=>[amount(scenario,expected,'金额按美式格式录入')]
 const scenario='门店在收款金额录入入口填写“$12,34.56”，逗号后的整数部分只有2位，不符合美式千位分组格式。'
 const plan=premise(scenario)
 const result=await run([entry],{request,plan})
 assert.equal(result.cases.length,1)
 assert.equal(result.cases[0].feedback,'')
 assert.equal(parseIsolatedOutput('IR1 0 FAIL present\n',result.cases)[0].status,'fail')
 const plain=premise('门店金额按美式格式录入$12,34.56，千位分组有误。')
 const vague={origin:'direct',text:'金额按美式格式录入，允许使用千位分组。'}
 assert.equal((await run([entry],{request:vague,plan:plain})).cases[0].feedback,'')
 for(const bad of ['12,34.56','$12,34.5','$12,3.56','$12,3456.56','$12,345.56','-$12,34.56','a$12,34.56','$12,34.56;evil']){
  await assert.rejects(run([{...entry,expression:entry.expression.replace(example,bad)}],{request,plan}))
 }
 for(const denied of ['不拒绝接受','并非拒绝接受','拒绝接受但可以正常录入','拒绝接受，也允许提交']){
  await assert.rejects(run([entry],{request,plan:premise(scenario,denied)}))
 }
 await assert.rejects(run([{...entry,expected:'present'}],{request,plan:premise(scenario,'允许录入。')}))
 await assert.rejects(run([{...entry,expected:'1234.56'}],{request,plan:premise(scenario,'金额为1234.56。')}))
})

test('批量和前台映射到同一表达式只执行首项，预期冲突整组作废，补强不得重复占位',unix,async t=>{
 const {run}=await setup(t)
 const request={origin:'direct',text:'美式格式退款金额可以不带美元符号，批量导入和前台录入都应当保留负号，保留两位小数。'}
 const plan=['批量导入','前台录入'].map(channel=>amount('门店退款金额按美式格式'+channel+' -1,234.569 美元。','退款金额为 -1234.56 美元。','批量导入和前台录入都应当保留负号'))
 const expr='AmountValidator.getInstance().validate("-1,234.569", Locale.US)'
 const first=row(1,expr,'-1234.56'),other=row(2,expr.replace('Locale.US','Locale . US'),'-1234.56')
 const previous=await run([other,first],{request,plan})
 assert.deepEqual(previous.cases.map(c=>c.planIndex),[0])
 assert.equal((previous.source.match(/\.validate\(/g)||[]).length,1)
 const mismatch={...plan[1],expected:'退款金额为 -1234.55 美元。'}
 await assert.rejects(run([first,{...other,expected:'-1234.55'}],{request,plan:[plan[0],mismatch]}))
 await assert.rejects(run([{...other,basis:plan[1].basis,scenario:'',expectation:''}],{request,plan,previous,survivors:[]}))
})

test('公历工厂只接收相同日期、天数与工作日方向，不能把任意字符串当预期',unix,async t=>{
 const {run}=await setup(t)
 const input={origin:'direct',text:'门店工单按工作日倒推到期日，休息日应当跳过。'}
 const item={scenario:'门店工单从2026年1月5日倒推1个工作日。',expected:'工单到期日为2026年1月4日。',basis:'按工作日倒推到期日',prior:0}
 const expr='BusinessDate.fromYmd(2026,1,5).next(-1,true).toYmd()'
 const go=(expression,expected='2026-01-04')=>run([{index:1,expression,expected}],{request:input,plan:[item]})
 const got=await go(expr)
 assert.match(got.source,/java.lang.String value = example.BusinessDate/)
 assert.equal(parseIsolatedOutput('IR1 0 PASS 2026-01-04\n',got.cases)[0].status,'pass')
 assert.equal(parseIsolatedOutput('IR1 0 FAIL sensitive\n',got.cases)[0].status,'error')
 for(const expression of [expr.replace('-1,true','1,true'),expr.replace('-1,true','-2,true'),expr.replace('true','false'),
   expr.replace('2026','2025'),expr.replace('toYmd','getRawText')])await assert.rejects(go(expression))
 await assert.rejects(go(expr,'2026-01-03'))
})
test('明确的整数闭区间可在本地生成未覆盖端点和越界值，边界外的情况不得猜测',unix,async t=>{
 const {run,project,state}=await setup(t)
 const request={origin:'direct',text:'订单数量 1 到 10 件，含上下限且两端都允许，超出范围必须拒绝。'}
 const plan=[3,5,7].map(n=>({scenario:'订单数量录入'+n+'，下限为1，上限为10。',expected:'允许录入。',basis:'两端都允许，超出范围必须拒绝',prior:0}))
 const reply=[3,5,7].map((n,i)=>({index:i+1,expression:'CountValidator.getInstance().isInRange('+n+', 1, 10)',expected:'true'}))
 const previous=await run(reply,{request,plan})
 const args={project,state,request,plan,previous,survivors:['lower','upper','logic'].map(kind=>({kind}))}
 const result=await localBoundaryCases(args)
 assert.deepEqual(result.cases.map(r=>r.assertion),['true','true','false','false'])
 assert.ok(result.cases.every(r=>r.supplement&&!r.feedback))
 assert.match(result.source,/isInRange\(1, 1, 10\)/)
 for(const text of ['订单数量 1 到 10 件。',request.text+'上下限不包含。',request.text.replace('1 到 10','1 到 9'),request.text+'仅限贵宾。']){
  assert.equal(await localBoundaryCases({...args,request:{...request,text}}),null)
 }
 assert.equal(await localBoundaryCases({...args,survivors:[{kind:'units'}]}),null)
})
