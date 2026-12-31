// Project integration has a separate consent boundary from read-only tracking.
// Only native code supplies paths and the executable. Never accept a command from the page.
import fs from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {projectRoot} from '../tracker/project.mjs'
import {preview,apply,remove,paths} from '../tracker/integration.mjs'
import {hookSources} from '../tracker/setup.mjs'
import {detect} from './detect.cjs'

const clients={codex:'Codex',claude:'Claude Code',cursor:'Cursor',qwen:'Qwen Code'}
const changed=()=>new Error('当前项目或配置已变化，请重新打开接入工具。')
const isClient=k=>typeof k==='string'&&hookSources.includes(k)
const errorFor=e=>e?.code||!e?.message||/[<>]/.test(e.message)?'无法操作配置，已停止。请检查路径、文件格式和写入权限。':e.message
function records(userData,worktree){
 if(!/^[0-9a-f]{64}$/.test(worktree))throw changed()
 const directory=path.join(userData,'connections')
 const file=path.join(directory,worktree+'.json')
 if(fs.existsSync(directory)&&!fs.lstatSync(directory).isDirectory())throw changed()
 let data={}
 try{
  const info=fs.lstatSync(file)
  if(!info.isFile()||info.size>131072||info.nlink!==1)throw changed()
  data=JSON.parse(fs.readFileSync(file,'utf8'))
  if(typeof data!=='object'||!data||Array.isArray(data))throw changed()
 }catch(e){if(e.code!=='ENOENT')throw new Error('本机接入记录不可读，请先检查权限。不会替换原配置。')}
 return {data,save(){
   fs.mkdirSync(directory,{recursive:true,mode:0o700})
   if(!fs.lstatSync(directory).isDirectory())throw changed()
   const tmp=path.join(directory,randomUUID()+'.tmp')
   try{
    fs.writeFileSync(tmp,JSON.stringify(data),{mode:0o600,flag:'wx'})
    fs.renameSync(tmp,file)
   }finally{try{fs.unlinkSync(tmp)}catch{}}
 }}
}
async function inspect(root,source,cmd,previous,options){
 try{return await preview(root,source,cmd,previous,options)}
 catch(e){return {state:'conflict',message:errorFor(e),path:paths[source],events:[],managed:false}}
}
// Remembered sources only resume on explicit re-selection of the same directory.
// A missing, changed or moved handler requires a new preview.
export async function remembered(root,worktree,cmd,userData){
 const {data}=records(userData,worktree)
 const active=[]
 for(const source of hookSources){
  const item=data[source]
  if(!item?.auto||item.command!==cmd)continue
  const check=await inspect(root,source,cmd,item.receipt)
  if(check.state==='ready'&&check.revision===item.revision)active.push(source)
 }
 return active
}

export function connector({context,command,userData,confirm}){
 let changing=false
 const valid=async ctx=>{
  if(!ctx?.tracker||context()?.tracker!==ctx.tracker||ctx.paused||
    (await projectRoot(ctx.root)).worktree!==ctx.tree||context()?.tracker!==ctx.tracker)throw changed()
 }
 const detail=async(ctx,source,options)=>{
  const store=records(userData,ctx.tree)
  const item=store.data[source]||{}
  const plan=await inspect(ctx.root,source,command,item.receipt,options)
  return {store,item,plan}
 }
 async function list(tree){
  const ctx=context()
  if(ctx?.tree!==tree)throw changed()
  await valid(ctx)
  const found=await detect().catch(()=>({}))
  const values=await Promise.all(hookSources.map(async source=>{
   const {item,plan}=await detail(ctx,source)
   const {state,managed,message,revision,events}=plan
   return {source,path:paths[source],state,message,feedbackReady:!!plan.feedbackReady,sessionReady:!!plan.sessionReady,planningReady:!!plan.planningReady,managed:!!managed,revision,events,
     known:!!found[source],remembered:!!item.auto&&revision===item.revision&&state==='ready'&&item.command===command}
  }))
  await valid(ctx)
  return {ok:true,values}
 }
 async function change({source,tree,revision,action,sessionStart=false,planning=false}={}){
  if(changing)return {ok:false,error:'正在更新接入设置，请稍候。'}
  const ctx=context()
  if(!isClient(source)||!ctx||ctx.tree!==tree||!['enable','disable','remove'].includes(action))throw changed()
  if(typeof planning!=='boolean'||planning&&!sessionStart)throw changed()
  if(typeof sessionStart!=='boolean'||(sessionStart&&(source!=='codex'||action!=='enable')))throw changed()
  changing=true
  try{
   await valid(ctx)
   const {store,item,plan}=await detail(ctx,source,{sessionStart,planning})
   if(sessionStart&&plan.state==='conflict')throw new Error(plan.message)
   if(action!=='disable'){
    if(plan.state==='conflict'||!plan.revision||revision!==plan.revision)throw changed()
    if(action==='remove'&&!plan.managed)throw new Error('无法确认由助手添加的条目，请手动核对。')
    const removing=action==='remove'
    const writeInfo=sessionStart&&plan.state!=='ready'?plan.message:
      plan.state==='partial'&&plan.managed?plan.message:plan.state==='ready'?'本项目已存在匹配配置，不重复写入。':
      '只合并当前项目中本助手需要的通知项，保留其他设置。不要将含本机路径的配置提交到共享仓库。'
    const ok=await confirm({
     type:'question',title:'编程验收助手',
     message:removing?'移除 '+clients[source]+' 的项目接入？':'允许 '+clients[source]+' 接入当前项目？',
     detail:`${path.join(ctx.root,paths[source])}\n\n${removing?
      '停止接收并移除助手添加的通知项。原有配置和手工添加的条目会保留。':
      writeInfo+(planning?'\n开发前规划需将 Codex 提交通知等待上限调至 110 秒。请在 Codex 中审核新的项目通知。':'')+'\n\n启用后接收本轮新指令及结束状态。部分工具还会转发末条回复片段。下次主动打开同一项目时，若配置未变会恢复接收。可随时停用或移除。不会代替你确认客户端信任。'}`,
     buttons:[removing?'确认移除':'确认接入','取消'],defaultId:1,cancelId:1,noLink:true
    })
    if(!ok)return {cancel:true}
   }
   await valid(ctx)
   let receipt=item.receipt||null
   if(action==='enable'){
    // Check local storage before touching a project. Avoid adopting existing manual configuration.
    store.save()
    receipt=await apply(ctx.root,source,command,revision,receipt,{sessionStart,planning})
    const updated=await inspect(ctx.root,source,command,receipt)
    store.data[source]={command,receipt,auto:updated.state==='ready',revision:updated.revision}
    store.save()
    if(updated.state!=='ready'||(sessionStart&&!updated.sessionReady)||(planning&&!updated.planningReady))throw new Error('配置未能确认，请刷新检查。未开启接收。')
    await valid(ctx)
    await ctx.set([...new Set([...ctx.sources(),source])])
    await valid(ctx)
    if(ctx.tracker.state?.listening===false)return {ok:false,error:'项目通知已配置，但本机接收未启动。请检查同一项目是否已在其他窗口打开，关闭后重新接入。'}
    return {ok:true}
   }
   if(store.data[source]){
    store.data[source].auto=false
    store.save()
   }
   await ctx.set(ctx.sources().filter(k=>k!==source))
   if(action==='remove'){
    await valid(ctx)
    await remove(ctx.root,source,receipt,revision)
    delete store.data[source];store.save()
   }
   return {ok:true}
  }catch(e){return {ok:false,error:errorFor(e)}}
  finally{changing=false}
 }
 const forgetDisabled=(tree,sources)=>{
   const store=records(userData,tree)
   let changed=false
   for(const key of hookSources)if(store.data[key]?.auto&&!sources.includes(key)){
    store.data[key].auto=false;changed=true
   }
   if(changed)store.save()
 }
 return {list,change,forgetDisabled,busy:()=>changing}
}
