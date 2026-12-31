import test from 'node:test'
import assert from 'node:assert/strict'
import {join,dirname} from 'node:path'
import {mkdtemp,mkdir,realpath,writeFile,readFile,rm,symlink,copyFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {projectRoot,scan,digest} from '../tracker/project.mjs'
import {runtimeFor} from '../desktop/runtime.mjs'
import {mutationCandidates,releaseMutations,mutationFor} from '../desktop/mutation.mjs'
import {runIsolatedJvm} from '../desktop/isolated-jvm.mjs'

const mac=process.platform==='darwin'
const jdk=mac?await runtimeFor(process.cwd(),'Test.java'):null
const local={skip:!jdk||parseInt(jdk.label.slice(5))<17}
const unit='src/main/java/shop/'
const code='package shop; public class Sale { public static boolean accepts(int value,int min,int max) { return value >= min && value <= max; } }'
const driver=call=>'public final class Trial { public static void main(String[] args){System.out.println('+call+');} }'
const basic=driver('shop.Sale.accepts(2,1,4)')
async function fixture(t,files={'Sale.java':code},source=basic){
 const dir=await realpath(await mkdtemp(join(tmpdir(),'ir-mutant-')))
 t.after(()=>rm(dir,{force:true,recursive:true}))
 const root=join(dir,'账款 测试')
 await mkdir(join(root,unit),{recursive:true})
 await writeFile(join(root,'pom.xml'),'<project/>')
 for(const [file,content] of Object.entries(files))await writeFile(join(root,unit,file),content)
 const project=await projectRoot(root)
 const snapshot=()=>scan(project,new Map(),null,()=>{},()=>{})
 const state=await snapshot()
 const input={project,state,source,className:'Trial',java:jdk?.file}
 const candidates=await mutationCandidates(input)
 t.after(()=>releaseMutations(candidates))
 return {root,dir,candidates,input,snapshot,run:(mutationId,rest={})=>runIsolatedJvm({...input,mutationId,...rest})}
}

test('每个候选只变动一个实际被调用的条件，保留原源码、换行、注释及字符串',async t=>{
 const custom=code.replace('return value','// return value > max;\r\n String tip = "value < max"; /* && */ return value')+
  '\r\n'
 const f=await fixture(t,{'Sale.java':custom,'Other.java':code.replace('Sale','Other')})
 const rows=f.candidates
 assert.equal(rows.length,3)
 for(const item of rows){
  assert.equal(item.file,'Sale.java')
  assert.equal(item.line,2)
  assert.equal(item.method,'accepts')
  assert.equal(Object.isFrozen(item),true)
  assert.match(item.hint,/\p{Script=Han}/u)
  assert.doesNotMatch(JSON.stringify(item),/\/(?:Users|src)|tip|return|value/)
 }
 const changed=rows.map(row=>mutationFor(row.id,f.input.state).apply(Buffer.from(custom)).toString())
 assert.deepEqual(new Set(changed),new Set([custom.replace('>=','>'),custom.replace('<=','<'),custom.replace('min &&','min ||')]))
 assert.equal(await readFile(join(f.root,unit,'Sale.java'),'utf8'),custom)
 const one=await mutationCandidates({...f.input,limit:1})
 assert.equal(one.length,1)
 releaseMutations(one)
 assert.throws(()=>mutationFor(one[0].id,f.input.state))
})

test('识别工厂、继承与重载，优先选择当前调用委托的普通业务条件',async t=>{
 const source=driver('shop.Store.getInstance().check(7,8)')
 const f=await fixture(t,{
  'Store.java':'package shop; public class Store extends Parent { public static Parent getInstance(){ return new Store(); } }',
  'Parent.java':`package shop; public abstract class Parent {
   public boolean check(int num, int maximum) { return maxValue(num,maximum); }
   public boolean maxValue(String num,String max){return true;}
   public boolean maxValue(int num,int max){return num <= max;}
   public boolean unused(){return false;}
  }`},source)
 assert.deepEqual(f.candidates.map(c=>[c.file,c.line,c.method]),[['Parent.java',4,'maxValue']])
})

test('算术、单位、精度和舍入均来自固定变换，不能要求任意替换',async t=>{
 const bodies=[
  ['public static int calculate(int amount){ return amount + 2; }','增减方向'],
  ['public static int calculate(int amount){ return amount * 100; }','比例换算'],
  ['public static int calculate(int amount){ int scale = 0; scale += 2; return scale; }','精度调整'],
  ['public static int calculate(int amount){ return java.math.BigDecimal.valueOf(amount).setScale(2, java.math.RoundingMode.DOWN).intValue(); }','舍入方向']
 ]
 for(const [body,label] of bodies){
  const f=await fixture(t,{'Sale.java':'package shop; public class Sale{'+body+'}'},driver('shop.Sale.calculate(4)'))
  assert.equal(f.candidates[0]?.label,label)
 }
})

test('跳过循环、敏感类和调用、注释或字符串伪造的入口，不回退到无关方法',async t=>{
 for(const body of [
  'int i=0;for(int n=0;n<value;n++){ i++; } return value;',
  'while(value>min){value--;}return value;',
  'if(isAuthorized()) return value>=min;return false;',
  'String s="return value>=min;";/* return value<max; */ return value;',
  'return value'+'\\u003e'+'min;'
 ]){
  const f=await fixture(t,{'Sale.java':code.replace('return value >= min && value <= max;',body)})
  assert.equal(f.candidates.length,0)
 }
 const file=await fixture(t,{'PasswordGate.java':code.replace('Sale','PasswordGate')},driver('shop.PasswordGate.accepts(2,1,4)'))
 assert.deepEqual(file.candidates,[])
 const f=await fixture(t)
 for(const source of [driver('"shop.Sale.accepts(2,1,4)"'),driver('false /*shop.Sale.accepts(2,1,4)*/'),driver('shop.Other.accepts(1,2,3)')])
  assert.deepEqual(await mutationCandidates({...f.input,source}),[])
})

test('伪造、跨工程、撤销、源码替换或失效句柄不能使用，注入字段不作为位置依据',async t=>{
 const f=await fixture(t), other=await fixture(t)
 const row=f.candidates[0],s=f.input.state
 for(const fake of ['../Sale.java',{},randomUUID(),{...row,to:'bad'}])assert.throws(()=>mutationFor(fake,s))
 assert.throws(()=>mutationFor(row.id,other.input.state))
 assert.throws(()=>mutationFor(row.id,s).apply(Buffer.from(code+' ')))
 const input=f.input
 for(const extra of [{state:{...s,complete:false}},{signal:AbortSignal.abort()},{limit:4},{limit:0},{source:'x'.repeat(65537)}])
  assert.deepEqual(await mutationCandidates({...input,...extra}),[])
 const file=join(f.root,unit,'Sale.java')
 await rm(file)
 await symlink(join(other.root,unit,'Sale.java'),file)
 assert.deepEqual(await mutationCandidates(input),[])
 const variant=mutationFor(row.id,s)
 releaseMutations(f.candidates)
 assert.throws(()=>variant.apply(Buffer.from(code)))
})

test('沙箱内原测试漏检，补充边界后同一变异源码及字节码可检出，原版复跑不受影响',local,async t=>{
 const f=await fixture(t)
 const [lower,upper,logic]=f.candidates
 const base=await f.run(undefined)
 assert.equal(base.status,'ok')
 assert.equal(base.stdout,'true\n')
 assert.equal(base.mutationApplied,undefined)
 const missed=await f.run(lower.id)
 assert.equal(missed.status,'ok')
 assert.equal(missed.mutationId,lower.id)
 assert.equal(missed.mutationApplied,true)
 assert.equal(missed.mutationHash,digest(code.replace('>=','>')))
 assert.match(missed.mutationClassHash,/^[a-f0-9]{64}$/)
 assert.equal(missed.stdout,base.stdout)
 const source=driver('shop.Sale.accepts(1,1,4)')
 const [killed,unchanged]=await Promise.all([f.run(lower.id,{source}),f.run(undefined,{source})])
 assert.equal(killed.stdout,'false\n')
 assert.equal(unchanged.stdout,'true\n')
 assert.equal(killed.mutationHash,missed.mutationHash)
 assert.equal(killed.mutationClassHash,missed.mutationClassHash)
 assert.equal(killed.dependenciesHash,base.dependenciesHash)
 assert.equal((await f.snapshot()).snapshot,f.input.state.snapshot)
 assert.equal(await readFile(join(f.root,unit,'Sale.java'),'utf8'),code)
 const jar=join(f.dir,'runtime.jar')
 await copyFile(join(dirname(jdk.file),'../lib/jrt-fs.jar'),jar)
 assert.equal((await f.run(lower.id,{dependencies:[jar]})).status,'unavailable')
 for(const candidate of [randomUUID(),null,'../Sale.java',false,{},'']){
  const rejected=await f.run(candidate)
  assert.equal(rejected.status,'unavailable')
  assert.equal(rejected.mutationApplied,undefined)
 }
 const cancelled=await f.run(logic.id,{signal:AbortSignal.abort()})
 assert.equal(cancelled.status,'unavailable')
 assert.equal(cancelled.mutationApplied,undefined)
 const compile=await f.run(upper.id,{source:'invalid'})
 assert.equal(compile.status,'compile')
 assert.equal(compile.mutationApplied,undefined)
 releaseMutations([lower])
 assert.equal((await f.run(lower.id)).status,'unavailable')
 await writeFile(join(f.root,unit,'Sale.java'),code+'\n')
 assert.equal((await f.run(upper.id,{state:await f.snapshot()})).status,'unavailable')
})
