import {lstat,realpath,mkdir,writeFile} from 'node:fs/promises'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {projectRoot,trackedBytes,scan,digest} from '../tracker/project.mjs'
import {runtimeFor,runtimeUnchanged} from './runtime.mjs'
import {analyzeSources} from '../code/source-analysis.mjs'
import {javaExamples} from '../code/java-examples.mjs'

const changed=()=>{throw Error('项目或测试已变化，请再次分析。')}
const inspectionLimit=4*1024*1024
const sensitive=/(?:password|secret|authorization|bearer |access.token|api.key|sk-|ghp_|github_pat_|密码|口令|密钥)/i
async function pythonDocs(root,files){
 const py=await runtimeFor(root,'intent.py')
 if(!py||!await runtimeUnchanged(py))throw Error()
 const helper=fileURLToPath(new URL('./doc-examples.py',import.meta.url))
 // Never import a project to discover its behavior. An isolated interpreter
 // parses a size-limited source subset through stdin and returns literals only.
 return new Promise((resolve,reject)=>{
  const child=spawn(py.file,['-I','-S','-B','-X','utf8',helper],{cwd:path.dirname(helper),shell:false,env:{LANG:'en_US.UTF-8',NODE_V8_COVERAGE:''},windowsHide:true,stdio:['pipe','pipe','ignore']})
  const chunks=[]
  let size=0
  const timer=setTimeout(()=>child.kill('SIGKILL'),8000)
  child.stdout.on('data',chunk=>{size+=chunk.length;if(size>1024*1024)child.kill('SIGKILL');else chunks.push(chunk)})
  child.once('error',err=>{clearTimeout(timer);reject(err)})
  child.once('close',code=>{
   clearTimeout(timer)
   try{
    if(code!==0||size>1024*1024)throw Error()
    const rows=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if(!Array.isArray(rows)||rows.length>100)throw Error()
    resolve(rows)
   }catch{reject(Error())}
  })
  child.stdin.on('error',()=>{})
  child.stdin.end(JSON.stringify(files.filter(f=>f.path.endsWith('.py'))))
 })
}
const sourceFile=n=>/\.(?:py|java|[cm]?[jt]sx?)$/i.test(n)||/(^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?)$/.test(n)
export async function inspectSources(root,state){
 const project=await projectRoot(root)
 if(project.worktree!==state.worktree||!state.complete)changed()
 const entries=Object.keys(state.files).filter(sourceFile).sort()
 const files=[]
 let total=0
 for(const name of entries.slice(0,500)){
  if(total>=inspectionLimit)break
  const bytes=await trackedBytes(project,name,state.files[name])
  if(bytes.length>256*1024||bytes.length+total>inspectionLimit)continue
  total+=bytes.length
  files.push({path:name,text:bytes.toString('utf8')})
 }
 const audit=analyzeSources(files.filter(f=>!f.path.endsWith('.xml')&&!/\.gradle(?:\.kts)?$/.test(f.path)))
 let py=[],warning=''
 if(files.some(f=>f.path.endsWith('.py'))){
  try{py=await pythonDocs(project.root,files)}catch{warning='未能解析 Python 文档示例。请确认已安装 Python 3，静态规则仍可查看。'}
 }
 const java=javaExamples(files)
 const available=new Set(files.map(f=>f.path))
 const examples=[...py.map(r=>({...r,kind:'pytest'})),...java.map(r=>({...r,kind:'java',reason:'方法注释中的示例'}))]
  .filter(r=>available.has(r.file)&&!sensitive.test(r.title)&&r.title.length<=420)
  .map(r=>({...r,id:digest(JSON.stringify([r.file,r.title,r.test]))}))
 const extra=entries.length-files.length
 const hidden=new Set()
 // Do not present ambiguous examples with contradictory expected values.
 const prior=new Map()
 for(const e of examples){
  const key=e.file+'\n'+(e.inputKey||e.call||e.title.split(' 应返回 ')[0])
  if(prior.has(key)&&(prior.get(key).expected??prior.get(key).title)!==(e.expected??e.title)){hidden.add(e.id);hidden.add(prior.get(key).id)}
  prior.set(key,e)
 }
 const plans=examples.filter(e=>!hidden.has(e.id))
 if(hidden.size)warning+=' 部分示例存在相互冲突的预期，已跳过。'
 const view={...audit,skipped:(audit.skipped||0)+extra,truncated:audit.truncated||extra>0,warning,
  snapshot:state.snapshot,worktree:state.worktree,examples:plans.map(({source,relative,...data})=>data)}
 return {project,state,plans,view}
}

function pytestFile(selected,names){
 const base=Object.keys(names).some(n=>n.startsWith('tests/'))?'tests/':Object.keys(names).some(n=>n.startsWith('test/'))?'test/':''
 const body=selected.map(r=>`def ${r.test}():
    from ${r.module} import ${r.symbol} as subject
    expected = ${r.expected}
    actual = subject${r.call.slice(r.symbol.length)}
    assert type(actual) is type(expected)
    assert actual == expected
`).join('\n\n')
 const source='# Generated from explicit documentation examples. Keep the original expected values.\n\n'+body
 return {relative:base+'test_intent_review_'+digest(source).slice(0,12)+'.py',source}
}
export function selectPlans(insight,ids){
 if(!Array.isArray(ids)||!ids.length||ids.length>30||new Set(ids).size!==ids.length)changed()
 const selected=ids.map(id=>insight.plans.find(p=>p.id===id))
 if(selected.some(r=>!r||r.file!==selected[0].file||r.kind!==selected[0].kind)||new Set(selected.map(r=>r.test)).size!==selected.length)changed()
 const scripts=selected[0].kind==='pytest'?[pytestFile(selected,insight.state.files)]:selected.map(({relative,source})=>({relative,source}))
 if(new Set(scripts.map(s=>s.relative)).size!==scripts.length)changed()
 return {scripts,selected}
}
async function checkPath(project,name,create){
 if(!name||name.length>450||!/^((?:[\p{L}\p{N}_-]+\/)*)(?:test_intent_review_[a-z0-9]+\.py|[a-zA-Z][a-zA-Z0-9_]*Test\.java)$/u.test(name))changed()
 const pieces=name.split('/')
 let dir=project.root
 for(const piece of pieces.slice(0,-1)){
  dir=path.join(dir,piece)
  let info=await lstat(dir).catch(err=>{if(err.code!=='ENOENT')throw err})
  if(!info&&!create)return
  if(!info){await mkdir(dir,{mode:0o755});info=await lstat(dir)}
  if(!info.isDirectory()||info.dev!==project.stat.dev||await realpath(dir)!==dir)changed()
  if(await lstat(path.join(dir,'.git')).catch(err=>{if(err.code!=='ENOENT')throw err}))changed()
 }
 const file=path.join(project.root,name)
 if(await lstat(file).catch(err=>{if(err.code!=='ENOENT')throw err}))changed()
}

export async function writePlans(insight,ids,valid=()=>true){
 const {scripts,selected}=selectPlans(insight,ids)
 const {project,state}=insight
 const guard=()=>{if(!valid())changed()}
 const current=await scan(project,new Map(),null,guard,()=>{})
 if(!current.complete||current.snapshot!==state.snapshot)changed()
 for(const s of scripts)await checkPath(project,s.relative,false)
 const written=[]
 try{
  for(const s of scripts){
   guard()
   if((await projectRoot(project.root)).worktree!==project.worktree)changed()
   await checkPath(project,s.relative,true)
   guard()
   await writeFile(path.join(project.root,s.relative),s.source,{flag:'wx',mode:0o600})
   written.push(s.relative)
  }
 }catch{
  throw Object.assign(Error('写入中断，请检查已生成的文件。'),{written})
 }
 return {written,links:selected.map(({title,file,line,test,reason,kind},i)=>({title,file,line,test,reason,kind,
  script:scripts[kind==='pytest'?0:i].relative}))}
}
