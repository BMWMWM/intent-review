// Real local compilation with a tiny synthetic project. No AI session, Maven
// execution, external dependency repository or network service is necessary.
import test from 'node:test'
import assert from 'node:assert/strict'
import {tmpdir} from 'node:os'
import {copyFile,link,mkdir,mkdtemp,readFile,realpath,rm,stat,symlink,writeFile} from 'node:fs/promises'
import {join,dirname} from 'node:path'
import {digest,projectRoot,scan} from '../tracker/project.mjs'
import {runtimeFor} from '../desktop/runtime.mjs'
import {runIsolatedJvm} from '../desktop/isolated-jvm.mjs'

const mac=process.platform==='darwin'
const driver=body=>'public final class Trial {public static void main(String[] a) throws Exception {'+body+'}}'
const control=driver('System.out.print(shop.Sale.amount());')
const jvm=mac?await runtimeFor(process.cwd(),'Test.java'):null
const local={skip:!jvm||parseInt(jvm.label.slice(5))<17}
const unavailable=async options=>{
 const data=await runIsolatedJvm(options)
 assert.equal(data.status,'unavailable')
 assert.equal(data.stdout,'')
}
async function fixture(t){
 const work=await realpath(await mkdtemp(join(tmpdir(),'intent-check-jvm-')))
 t.after(()=>rm(work,{recursive:true,force:true}))
 const root=join(work,'计价练习')
 const file=join(root,'src/main/java/shop/Sale.java')
 await mkdir(dirname(file),{recursive:true})
 await mkdir(join(root,'src/main/resources/shop'),{recursive:true})
 await writeFile(join(root,'src/main/resources/shop/label.txt'),'单价')
 await writeFile(join(root,'src/main/java/module-info.java'),'module demo { requires unavailable.module; }')
 await writeFile(join(root,'pom.xml'),'<project/>')
 await writeFile(file,'package shop; public class Sale{ public static int amount(){return 32;} }')
 const project=await projectRoot(root)
 const state=await scan(project,new Map(),null,()=>{},()=>{})
 const input={project,state,java:jvm?.file,source:control,className:'Trial'}
 return {work,root,file,project,state,input,run:(source,rest)=>runIsolatedJvm({...input,source,...rest})}
}

test('没有有效本机环境、取消、路径或版本证据有误时禁止执行',async t=>{
 const {input,root,project,state,file,work}=await fixture(t)
 for(const change of [{java:'/usr/bin/java'},{java:file},{className:'../Trial'},
  {state:{...state,worktree:'different'}},{state:{...state,snapshot:'old'}},
  {state:{...state,complete:false}},{state:{...state,files:{...state.files,'src/main/java/shop/Sale.java':'fake'}}},
  {project:{...project,root:join(root,'src')}},{signal:AbortSignal.abort()},{timeoutMs:-1},
  {source:'A'.repeat(66000)},{dependencies:Array(81).fill('x')}]){
  await unavailable({...input,...change})
 }
 if(!mac)return
 const jar=join(work,'dep.jar'),other=join(work,'hard.jar'),alias=join(work,'alias.jar')
 await writeFile(jar,Buffer.from([80,75,3,4]))
 await symlink(jar,alias)
 await unavailable({...input,dependencies:[alias]})
 await link(jar,other)
 await unavailable({...input,dependencies:[other]})
 await link(file,join(work,'outside.java'))
 await unavailable(input)
})

test('隔离编译生产源码和资源，同一测试验证不同正式版本，不采用项目已有二进制',local,async t=>{
 const {input,project,file,root,run}=await fixture(t)
 const out=join(root,'target','classes','shop')
 await mkdir(out,{recursive:true})
 await writeFile(join(out,'Sale.class'),'invalid')
 const source=driver('System.out.print(new String(shop.Sale.class.getResourceAsStream("label.txt").readAllBytes(), "UTF-8")+shop.Sale.amount());')
 const initial=await run(source)
 assert.equal(initial.status,'ok')
 assert.equal(initial.stdout,'单价32')
 assert.equal(initial.dependenciesHash,digest('[]'))
 await writeFile(file,'package shop;public class Sale{public static int amount(){return 34;}}')
 await unavailable(input)
 const next=await scan(project,new Map(),null,()=>{},()=>{})
 const after=await run(source,{state:next})
 assert.equal(after.status,'ok')
 assert.equal(after.stdout,'单价34')
 assert.equal(after.dependenciesHash,initial.dependenciesHash)
 assert.equal((await readFile(join(out,'Sale.class'),'utf8')),'invalid')
 await assert.rejects(stat(join(root,'Trial.java')),{code:'ENOENT'})
})

test('测试进程只读隔离目录，禁止读取原项目、写工作区、启动命令和使用网络',local,async t=>{
 const {root,work,run}=await fixture(t)
 const external=join(work,'canary')
 await writeFile(external,'private')
 const source=`import java.nio.file.*;
import java.net.*;
public final class Trial {
 interface Request { void run() throws Exception; }
 static void blocked(Request request) throws Exception {
   try {request.run();throw new AssertionError("allowed");}
   catch (SecurityException | java.io.IOException expected) { }
 }
 public static void main(String[] args) throws Exception {
  blocked(()-> Files.readString(Path.of(${JSON.stringify(join(root,'pom.xml'))})));
  blocked(()-> Files.readString(Path.of(${JSON.stringify(external)})));
  blocked(()-> Files.writeString(Path.of(${JSON.stringify(join(root,'output.txt'))}),"unexpected"));
  blocked(()-> Files.writeString(Path.of("local.txt"),"unexpected"));
  blocked(()-> new ProcessBuilder("/usr/bin/true").start().waitFor());
  blocked(()-> new ProcessBuilder(System.getProperty("java.home")+"/bin/java","--version").start().waitFor());
  blocked(()-> {try(ServerSocket socket=new ServerSocket(0,1,InetAddress.getLoopbackAddress())){}});
  if(System.getenv("PATH")!=null || System.getenv("JAVA_TOOL_OPTIONS")!=null)throw new AssertionError();
  System.out.print(System.getProperty("user.dir"));
 }
}`
 const result=await run(source)
 assert.equal(result.status,'ok')
 assert.match(result.stdout,/intent-isolated-/)
 await assert.rejects(stat(result.stdout),{code:'ENOENT'})
 await assert.rejects(stat(join(root,'output.txt')),{code:'ENOENT'})
})

test('编译失败、运行失败、输出过大、超时和中断都不给出可误用的通过结果',local,async t=>{
 const {run}=await fixture(t)
 for(const [source,status] of [
  ['invalid','compile'],
  [driver('System.out.print("partial");throw new Error("bad");'),'runtime'],
  [driver('System.out.println("x".repeat(17000));'),'runtime']
 ]){
  const row=await run(source)
  assert.equal(row.status,status)
  assert.equal(row.stdout,'')
 }
 const sleep=driver('Thread.sleep(20000);')
 assert.equal((await run(sleep,{timeoutMs:1250})).status,'timeout')
 const signal=AbortSignal.timeout(400)
 assert.equal((await run(sleep,{signal})).status,'unavailable')
})

test('核对单独拷贝的 jar 内容，不将原路径作为类路径暴露给进程',local,async t=>{
 const {work,input}=await fixture(t)
 const jar=join(work,'test.jar')
 const src=join(dirname(input.java),'../lib/jrt-fs.jar')
 try{await copyFile(src,jar)}catch(err){if(err.code==='ENOENT')return t.skip('未安装可供复制的模块适配包');throw err}
 const result=await runIsolatedJvm({...input,dependencies:[jar],source:driver('System.out.print(System.getProperty("java.class.path"));')})
 assert.equal(result.status,'ok')
 assert.equal(result.dependenciesHash,digest(JSON.stringify([digest(await readFile(jar))])))
 assert.ok(!result.stdout.includes(work))
 assert.match(result.stdout,/lib0\.jar/)
})
