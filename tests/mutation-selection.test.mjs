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
