// Synthetic records exercise the in-memory admission checks. The real
// Java runner and output match are covered in coverage-jvm.test.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {projectRoot,scan,digest} from '../tracker/project.mjs'
import {coverageCandidates,coverageSite,recordCoverage,chooseCovered,mutationFor,mutationCandidates,releaseMutations} from '../desktop/mutation.mjs'

const driver=call=>'public final class Probe { public static void main(String[] args) { System.out.println('+call+'); } }'
const simple='package retail; public class Stock { public static boolean admit(int n,int min,int max) { return n>=min&&n<=max; } }'
const body='retail.Stock.admit(5,1,10)'
const java='/synthetic/java',stamp='test-only'
const dependenciesHash=digest('[]')
async function fixture(t,files={'retail/Stock.java':simple},call=body){
 const root=await mkdtemp(join(tmpdir(),'ir-coverage-select-'))
 t.after(()=>rm(root,{force:true,recursive:true}))
 await writeFile(join(root,'pom.xml'),'<project/>')
 for(const [file,text] of Object.entries(files)){
  const dest=join(root,'src/main/java',file)
  await mkdir(dirname(dest),{recursive:true})
  await writeFile(dest,text)
 }
 const project=await projectRoot(root)
 const state=await scan(project,new Map(),null,()=>{},()=>{})
 const source=driver(call),input={project,state,source,dependenciesHash}
 const issue=async(overrides={})=>{
  const batch=await coverageCandidates({...input,...overrides})
  t.after(()=>releaseMutations(batch))
  return batch
 }
 const candidates=await issue(),ids=candidates.map(c=>c.id)
 const sites=ids.map(id=>coverageSite(id,state,source))
 const bind=()=>sites.forEach(c=>c.bind(dependenciesHash,java,stamp))
 const record=profiles=>recordCoverage(ids,state,source,profiles)
 return {input,candidates,ids,sites,bind,record,state,source,issue,root}
}

const hit=(c,hits=[1],yes=[],no=[])=>({id:c.id,hits,yes,no})
test('同一行短路条件逐点授权，未执行和未映射位置均不能生成变异',async t=>{
 const {state,candidates,sites,bind,record}=await fixture(t)
 assert.deepEqual(candidates.map(c=>c.kind),['lower','upper','logic'])
 assert.ok(candidates.every(c=>c.line===1&&c.file==='Stock.java'&&Object.isFrozen(c)))
 assert.equal(new Set(sites.map(s=>s.at)).size,3)
 const [left,right,condition]=candidates
 for(const c of candidates)assert.throws(()=>mutationFor(c.id,state))
 assert.throws(()=>record([hit(left)]))
 bind()
 const rows=record([hit(left,[1,2],[],[1,2]),hit(right,[])])
 assert.ok(Object.isFrozen(rows)&&Object.isFrozen(rows[0])&&Object.isFrozen(rows[0].no))
 assert.throws(()=>rows[0].no.push(4))
 assert.throws(()=>record(rows))
 assert.throws(()=>mutationFor(left.id,state))
 assert.deepEqual(chooseCovered(candidates,rows),[left])
 for(const id of [right.id,condition.id])assert.throws(()=>mutationFor(id,state))
 assert.equal(mutationFor(left.id,state).apply(Buffer.from(simple)).toString(),simple.replace('>=','>'))
})
test('程序、项目、依赖、运行时、批次和记录身份必须相符，撤销立即生效',async t=>{
 const f=await fixture(t),g=await fixture(t)
 const [a,b]=f.candidates,selected=f.sites[0]
 assert.throws(()=>coverageSite(a.id,g.state,f.source))
 assert.throws(()=>coverageSite(a.id,f.state,f.source+' '))
 assert.throws(()=>coverageSite(a.id,{...f.state,complete:false},f.source))
 assert.throws(()=>selected.bind(digest('different'),java,stamp))
 f.bind();g.bind()
 assert.throws(()=>selected.bind(dependenciesHash,java,stamp+'2'))
 assert.throws(()=>selected.bind(dependenciesHash,java+'2',stamp))
 const other=await f.issue()
 const foreign=coverageSite(other[0].id,f.state,f.source)
 foreign.bind(dependenciesHash,java,stamp)
 assert.throws(()=>recordCoverage([a.id,other[0].id],f.state,f.source,[hit(a)]))
 for(const bad of [[hit(a),hit(a)],[hit(a,[0])],[hit(a,[1,1])],[hit(a,[1,6])],[hit(b,[1],[2])],
   [hit(b,[1,2],[1])],[hit(other[0])],[hit(g.candidates[0])]]){
  assert.throws(()=>f.record(bad))
 }
 const measured=f.record([hit(a),hit(b)])
 assert.deepEqual(chooseCovered(f.candidates,measured.map(x=>({...x}))),[])
 assert.deepEqual(chooseCovered(f.candidates.map(c=>({...c})),measured),[])
 assert.deepEqual(chooseCovered(f.candidates,[...measured,...measured]),[])
 assert.deepEqual(chooseCovered(f.candidates,measured,4),[])
 assert.deepEqual(chooseCovered([b],measured),[b])
 assert.deepEqual(chooseCovered(f.candidates,measured),[b])
 const handle=mutationFor(b.id,f.state)
 releaseMutations(f.candidates)
 assert.throws(()=>handle.apply(Buffer.from(simple)))
 assert.deepEqual(chooseCovered(f.candidates,measured),[])
 assert.throws(()=>selected.guard())
})
test('扩大的是探测范围，实际变异最多三处，先挑不同输入与判断方向',async t=>{
 const conditions=Array.from({length:34},(_,i)=>'n >= '+(1000+i)).join(' && ')
 const text=simple.replace('n>=min&&n<=max',conditions)
 const {issue,candidates,input,record,bind,state}=await fixture(t,{'retail/Stock.java':text})
 assert.equal(candidates.length,24)
 for(const limit of [0,-1,25,1.2])assert.deepEqual(await issue({limit}),[])
 assert.deepEqual(await issue({signal:AbortSignal.abort()}),[])
 assert.deepEqual(await issue({dependenciesHash:'not a digest'}),[])
 const previous=await mutationCandidates(input)
 t.after(()=>releaseMutations(previous))
 assert.equal(previous.length,3)
 assert.throws(()=>coverageSite(previous[0].id,state,input.source))
 bind()
 const selected=candidates.filter(r=>r.kind==='edge').at(-1)
 const profiles=record(candidates.map(c=>c===selected?hit(c,[1,2],[1],[2]):hit(c,[1],[1])))
 const choice=chooseCovered(candidates,profiles)
 assert.equal(choice.length,3)
 assert.ok(choice.includes(selected))
 assert.equal(new Set(choice.map(x=>x.kind)).size,2)
 for(const c of candidates.filter(c=>!choice.includes(c)))assert.throws(()=>mutationFor(c.id,state))
})
test('仅追踪已引用的跨包委托，循环方法只改循环外的明确布尔入口',async t=>{
 const source='package retail;\nimport dateutil.CalendarMath;\npublic class Stock { public static int after(int count,boolean business){if (!business) { return plain(count); } while(count>0){ if(count==3)count--; count--; } return 1;} public static int plain(int n){return CalendarMath.advance(n);} }'
 const helper='package dateutil; public final class CalendarMath { public static int advance(int year){ if(1900==year) return 3; if(year>=2000) return 2; return 1; } public static int unused(int amount){return amount + 2;} }'
 const f=await fixture(t,{'retail/Stock.java':source,'dateutil/CalendarMath.java':helper},'retail.Stock.after(5,true)')
 assert.deepEqual(f.candidates.filter(s=>s.file==='Stock.java').map(c=>c.kind),['mode'])
 assert.ok(f.candidates.some(s=>s.file==='CalendarMath.java'&&s.kind==='factor'))
 assert.ok(!f.candidates.some(s=>s.method==='unused'))
 assert.deepEqual(f.candidates.flatMap(s=>s.year?[s.year]:[]).sort(),[1900,2000])
 const amount=await fixture(t,{'retail/Stock.java':simple.replace('n>=min&&n<=max','n>=2000')})
 assert.ok(amount.candidates.every(x=>!x.year))
})

// A lower-priority direct comparison competes for the final slot with a
// higher static priority condition reached through two layers of delegates.
const delegates={'retail/Stock.java':`package retail; public class Stock {
 public static boolean exact(int n){return n==7;}
 public static boolean check(int n){return middle(n);}
 public static boolean middle(int n){return distant(n);}
 public static boolean distant(int n){return n>=0 && n<10;}
}`}
const pair='retail.Stock.exact(12) | retail.Stock.check(12)'
test('只剩受委托的实现时，金额精度比较不应被较浅的空白处理挤掉',async t=>{
 const source=`package retail; public class Stock {
  public static boolean price(String s,int n){return parse(s,n);}
  public static boolean parse(String s,int n){String text=s.trim();return scale(n);}
  public static boolean scale(int n){return n==2;}
 }`
 const f=await fixture(t,{'retail/Stock.java':source},'retail.Stock.price("100",2)')
 const scale=f.candidates.find(c=>c.kind==='equal')
 const space=f.candidates.find(c=>c.kind==='whitespace')
 assert.equal(scale.depth,2)
 assert.equal(space.depth,1)
 f.bind()
 const profile=f.record([hit(space),hit(scale,[1],[],[1])])
 assert.deepEqual(chooseCovered([space,scale],profile,1),[scale])
})
async function measuredDispatch(t){
 const f=await fixture(t,delegates,pair)
 const direct=f.candidates.find(c=>c.kind==='equal')
 const deep=f.candidates.find(c=>c.kind==='logic')
 assert.equal(direct.depth,0)
 assert.equal(deep.depth,2)
 assert.ok(deep.priority>direct.priority)
 f.bind()
 return {direct,deep,record:f.record,state:f.state}
}
test('只剩一个名额时，直接入口优先于仅见一侧的深层逻辑',async t=>{
 for(const value of [true,false]){
  const {direct,deep,record,state}=await measuredDispatch(t)
  const measured=record([hit(direct,[1],[],[1]),hit(deep,[1],value?[1]:[],value?[]:[1])])
  assert.deepEqual(chooseCovered([deep,direct],measured,1),[direct])
  assert.throws(()=>mutationFor(deep.id,state))
 }
})
test('深层条件走过两侧时保留竞争优先级，不因调用深度被排除',async t=>{
 const {direct,deep,record}=await measuredDispatch(t)
 const measured=record([hit(direct,[1,2],[],[1,2]),hit(deep,[1,2],[1],[2])])
 assert.deepEqual(chooseCovered([direct,deep],measured,1),[deep])
})
test('深层单向是唯一命中时仍允许选取，同时保留已有预算限制',async t=>{
 const {direct,deep,record,state}=await measuredDispatch(t)
 const measured=record([hit(direct,[]),hit(deep,[1],[],[1])])
 assert.deepEqual(chooseCovered([direct,deep],measured),[deep])
 assert.ok(mutationFor(deep.id,state))
 assert.throws(()=>mutationFor(direct.id,state))
})
test('先经委托再直接调用与反序均取最浅深度，并同步更新下游优先级',async t=>{
 for(const [method,depth] of [['distant',0],['middle',1]]){
  const first='retail.Stock.check(12)',second='retail.Stock.'+method+'(5)'
  const candidates=[]
  for(const call of [first+' | '+second,second+' | '+first]){
   const f=await fixture(t,delegates,call)
   const targets=f.candidates.filter(c=>c.method==='distant')
   assert.equal(targets.length,3)
   assert.ok(targets.every(c=>c.depth===depth))
   candidates.push(targets.map(c=>[c.kind,c.depth,c.priority]).sort())
  }
  assert.deepEqual(candidates[0],candidates[1])
 }
})
