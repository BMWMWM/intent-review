'use strict'
const {app,BrowserWindow,Menu,Tray,ipcMain,dialog,clipboard,Notification,globalShortcut,nativeImage,session}=require('electron')
const fs=require('node:fs'),path=require('node:path'),{pathToFileURL}=require('node:url'),{execFile}=require('node:child_process')
const {models,ask}=require('./model.cjs')
const product=require('../package.json').intentProduct || (process.argv.includes('--product=text')?'text':'code')
const code=product==='code',title=code?'编程验收助手':'改稿校对助手'
const home=path.join(__dirname,'..')
const entry=pathToFileURL(path.join(home,product,'index.html')).href
const importFile=rel=>import(pathToFileURL(path.join(home,rel)).href)
const isMac=process.platform==='darwin', linuxLike=process.platform!=='win32'
app.setName(title)
if(isMac&&process.argv.includes('--bridge'))app.dock?.hide()
function profileDirectory(){
 const fallback=path.join(app.getPath('appData'),'IntentReview-'+product)
 if(app.isPackaged)return fallback
 const flag=process.argv.indexOf('--user-data-dir')
 const requested=app.commandLine.getSwitchValue('user-data-dir')||
  process.argv.find(v=>v.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length)||
  (flag>=0?process.argv[flag+1]:'')
 if(!requested)return fallback
 const target=path.resolve(requested),cache=path.join(home,'.cache')
 const rel=path.relative(cache,target)
 if(!rel||rel.startsWith('..')||path.isAbsolute(rel))return fallback
 // Never follow a profile or cache symlink outside this development checkout.
 try{
  let dir=home
  for(const part of ['.cache',...rel.split(path.sep)]){
   dir=path.join(dir,part)
   try{fs.mkdirSync(dir,{mode:0o700})}catch(err){if(err.code!=='EEXIST')throw err}
   const info=fs.lstatSync(dir)
   if(info.isSymbolicLink()||!info.isDirectory())return fallback
  }
  if(fs.realpathSync(dir)!==path.join(fs.realpathSync(home),'.cache',rel))return fallback
  return dir
 }catch{return fallback}
}
app.setPath('userData',profileDirectory())
const settingsFile=path.join(app.getPath('userData'),'preferences.json')
const shortcuts=['','CommandOrControl+Shift+J','CommandOrControl+Shift+K','CommandOrControl+Shift+U','CommandOrControl+Shift+Y','CommandOrControl+Shift+9','CommandOrControl+Shift+8']
let prefs={hotkey:'',model:'',notifications:false,background:false}
let win,tray,quitting=false,selectionWorker=null,tracker=null,epoch=0,watch=null,tracking=null
let insight=null
let activeModel=null,activeList=null,plan=null,execution=null,runnerBusy=false,grantVersion=0
const reviewStore=code?require('./archive.cjs').archive(app.getPath('userData')):null
let review=null
const cleanups=new Set()
function stopReview(reason){
 review?.stop(reason)
 review=null
}
function releaseCache(){
 if(!plan?.checked?.kind)return
 const item=plan.checked
 const promise=importFile('desktop/framework.mjs').then(m=>m.revokeFramework(item)).catch(()=>{}).finally(()=>cleanups.delete(promise))
 cleanups.add(promise)
}
function revokeRunner(){
 plan?.mode?.stop()
 stopReview('运行授权已撤销，协作已停止。')
 releaseCache()
 grantVersion++
 plan=null
 execution?.abort()
 execution=null
}
function send(k,v){if(win && !win.isDestroyed() && win.webContents.getURL()===entry)win.webContents.send(k,v)}
function show(){if(!win||win.isDestroyed())return;if(win.isMinimized())win.restore();win.show();win.focus()}
function cancelSelection(){
 const worker=selectionWorker
 selectionWorker=null
 worker?.kill()
}
function stopTracking(){
 insight=null
 revokeRunner()
 epoch++
 tracking?.abort();tracking=null
 tracker?.close();tracker=null
 cancelSelection()
}
function drop(){
 stopTracking()
 watch=null
 activeModel?.abort()
 updateTray()
}
function icon(){
 const file=app.isPackaged?path.join(__dirname,'tray.png'):path.join(home,'packaging','icons',product+'.png')
 return nativeImage.createFromPath(file)
}
function updateTray(){
 syncWindow()
 if(!tray)return
 let items=[{label:'打开'+title,click:show}]
 if(code&&watch)items.push({label:watch.paused?'恢复跟踪':'暂停跟踪',click:()=>pause(!watch.paused).catch(()=>send('control','连接失败'))},
  {label:'关闭项目并清空',click:()=>{if(watch)closedProjects.add(watch.identity);drop();send('control','disconnected')}})
 items.push({type:'separator'},{label:'退出',click:()=>app.quit()})
 tray.setToolTip(title+(watch?(watch.paused?' · 已暂停':' · 跟踪中'):''))
 tray.setContextMenu(Menu.buildFromTemplate(items))
}
function setTray(){
 if(!prefs.background){tray?.destroy();tray=null;return}
 const img=icon()
 if(img.isEmpty()){prefs.background=false;return}
 if(!tray){tray=new Tray(img.resize({width:18,height:18}));tray.on('double-click',show)}
 updateTray()
}
function readSelection(){
 if(selectionWorker||quitting||!win||win.isDestroyed()||!prefs.hotkey)return
 if(win.isFocused()){send('selection','');return}
 const mine=epoch,key=prefs.hotkey
 const file=isMac?(app.isPackaged?path.join(__dirname,'selection-helper'):path.join(home,'.cache/selection-helper')):
  path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe')
 const args=isMac?[]:['-NonInteractive','-NoLogo','-NoProfile','-File',path.join(__dirname,'windows-selection.ps1')]
 const child=execFile(file,args,{timeout:3000,maxBuffer:53000,windowsHide:true,encoding:'utf8'},(e,out)=>{
   if(selectionWorker!==child)return
   selectionWorker=null
   if(quitting||mine!==epoch||key!==prefs.hotkey||!win||win.isDestroyed())return
   show();send('selection',e?'':out)
 })
 selectionWorker=child
}
function setKey(k){
 if(!shortcuts.includes(k))return false
 if(k===prefs.hotkey&&(!k||globalShortcut.isRegistered(k)))return true
 if(k&&!globalShortcut.register(k,readSelection))return false
 cancelSelection()
 if(prefs.hotkey)globalShortcut.unregister(prefs.hotkey)
 prefs.hotkey=k
 return true
}
function settings(){return {...prefs,product,platform:process.platform,shortcuts,hasProject:!!watch}}
function loadPreferences(){
 try{
  const v=JSON.parse(fs.readFileSync(settingsFile,'utf8'))
  prefs.background=v.background===true;prefs.notifications=code&&v.notifications===true
  prefs.model=typeof v.model==='string'?v.model.slice(0,150):''
  setKey(v.hotkey)
 }catch{}
 setTray()
}
function persist(){
 fs.mkdirSync(path.dirname(settingsFile),{recursive:true})
 fs.writeFileSync(settingsFile,JSON.stringify(prefs),{mode:0o600})
}
function handle(name,fn){
 ipcMain.handle(name,async(e,...args)=>{
   if(!win||e.sender!==win.webContents||e.senderFrame!==win.webContents.mainFrame||e.senderFrame.url!==entry)throw Error('未知窗口')
   try{return await fn(...args)}catch{return {ok:false,error:'操作未完成，请检查文件、范围或本机权限后重试。'}}
 })
}
// Only a project-specific opt-in may restore execution. An active workspace
// is never replaced by a notification from another project.
let storage=null,waking=false,ownsWindow=false
const closedProjects=new Set()
const live=code&&isMac?require('./presence.cjs').presence(app.getPath('userData')):null
function syncWindow(){
 if(ownsWindow&&!quitting)live?.update(watch?.identity||null,closedProjects,!!watch?.paused)
}
async function grants(){
 return storage??=importFile('desktop/trust.mjs').then(m=>m.trustStore(app.getPath('userData')))
}
async function eligibility(tree,source='codex'){
 if(!isMac||source!=='codex'||tree!==watch?.identity||watch?.paused||!watch?.sources.includes(source))return null
 const info=await (await getService()).list(tree)
 const client=info.values?.find(item=>item.source===source)
 if(!client?.remembered||!client.sessionReady||!client.feedbackReady||client.state!=='ready')return null
 return {revision:client.revision,command:cliCommand(),source,planningReady:client.planningReady===true}
}
function autoMessage(tree,phase,detail){
 if(tree===watch?.identity)send('automatic',{tree,phase,detail})
}
async function initiate(checked,profile,config,reuse){
 const {worktree:tree}=checked,mine=epoch
 const {automaticProject}=await importFile('desktop/automatic.mjs')
 const {runReviewer,runPlanner}=await importFile('desktop/reviewer.mjs')
 let isolation=null
 if(profile.isolated===true){
  if(!profile.planning||!isMac||checked.kind!=='maven')return false
  const {authorCases,parseIsolatedOutput,strengthenCases,localBoundaryCases}=await importFile('desktop/isolated-cases.mjs')
  const {runIsolatedJvm}=await importFile('desktop/isolated-jvm.mjs')
  isolation={author:authorCases,parse:parseIsolatedOutput,execute:runIsolatedJvm}
  if(profile.mutation===true){
   const {coverageCandidates,chooseCovered,releaseMutations}=await importFile('desktop/mutation.mjs')
   isolation.mutation={candidates:coverageCandidates,choose:chooseCovered,local:localBoundaryCases,release:releaseMutations,strengthen:strengthenCases}
  }
 }
 const store=await grants()
 if(mine!==epoch||!tracker||tree!==watch?.identity||watch.paused)return false
 const owner=plan
 if(owner?.checked!==checked||profile.planning&&!config.planningReady)return false
 const valid=()=>!quitting&&tracker&&watch?.identity===tree&&!watch.paused&&plan===owner&&mine===epoch
 const mode=automaticProject({checked,store,source:profile.source,allowRepair:profile.allowRepair,independent:profile.independent===true,memory:profile.memory===true,persistComparison:profile.persistComparison===true,reviewer:runReviewer,planning:profile.planning===true,planner:runPlanner,isolation,valid,
  refresh:()=>tracker?.refresh(),run:(revision,operator,roundId)=>runChecks(tree,revision,true,operator,roundId),
  checkConnection:async()=>{
   if(!valid())return false
   const current=await eligibility(tree,profile.source).catch(()=>null)
   return !!current&&valid()&&(!profile.planning||current.planningReady)&&current.revision===config.revision&&current.command===config.command
  },
  emit:data=>{if(valid())send('automatic',data)},
  onReview:data=>{if(valid())send('review',data)},
  abort:()=>{if(plan===owner)execution?.abort()}
 })
 owner.mode=mode
 void mode.begin(reuse)
 return true
}
async function restoreAutomatic(){
 if(!isMac||!watch||watch.paused||!tracker||quitting||plan||runnerBusy)return
 const mine=epoch,tree=watch.identity,root=watch.root
 const valid=()=>mine===epoch&&watch?.identity===tree&&!watch?.paused&&!quitting&&tracker
 let recovered
 try{
  const store=await grants()
  const profile=await store.lookup(tree)
  if(!profile||!valid())return
  autoMessage(tree,'restoring','正在核对保存的项目与运行环境。')
  const config=await eligibility(tree,profile.source)
  if(!config||profile.planning&&!config.planningReady)throw Error()
  recovered=await store.restore(root,tree,config)
  if(!recovered?.checked||!valid()||plan||runnerBusy)throw Error()
  const checked=recovered.checked
  const old=watch.reports
  watch.reports=[checked.reportPath]
  try{await tracker.setReports(watch.reports,{expectNew:true})}catch(err){if(valid())watch.reports=old;throw err}
  if(!valid()||plan||runnerBusy)throw Error()
  plan={checked,automatic:true,smart:true,lastAuto:'',triggers:[]}
  if(!await initiate(checked,recovered,config,true))throw Error()
 }catch{
  if(recovered?.checked&&plan?.checked===recovered.checked)revokeRunner()
  else if(recovered?.checked)await (await importFile('desktop/framework.mjs')).revokeFramework(recovered.checked).catch(()=>{})
  if(valid()&&!plan)autoMessage(tree,'invalid','未恢复执行权限。请核对接入配置、构建入口与本机环境，再重新授权。')
 }
}
async function openWorkspace(root,background=false){
 const current=epoch
 if(quitting||service?.busy()||runnerBusy||background&&watch)return {cancel:true}
 if(root===app.getPath('home')||root===path.parse(root).root)return {ok:false,error:'请选择具体的项目，不支持整个磁盘或个人目录。'}
 const {projectRoot}=await importFile('tracker/project.mjs')
 const identity=await projectRoot(root)
 if(background&&(closedProjects.has(identity.worktree)||!await canWake(identity)))return {cancel:true}
 let restored=[]
 if(isMac){
  const {remembered}=await importFile('desktop/connections.mjs')
  restored=await remembered(root,identity.worktree,cliCommand(),app.getPath('userData')).catch(()=>[])
 }
 if(current!==epoch||service?.busy()||quitting||runnerBusy||background&&watch)return {cancel:true}
 if(!background)closedProjects.delete(identity.worktree)
 if(watch){if(watch.identity!==identity.worktree)closedProjects.add(watch.identity);drop();send('control','disconnected')}
 let restore=null
 try{restore=reviewStore.get(identity.worktree)}catch{restore={failed:true}}
 watch={root,sources:restored,identity:identity.worktree,reports:restore?.report?[restore.report]:[],paused:false,restore}
 const mine=await connect()
 if(mine!==epoch)return {cancel:true}
 return {ok:true,worktree:identity.worktree}
}
async function canWake(project,comparison=false,planning=false){
 if(!isMac||!code||!app.isPackaged||closedProjects.has(project.worktree)||!live?.allows(project.worktree))return false
 const record=await (await grants()).lookup(project.worktree)
 if(!record||record.source!=='codex'||comparison&&record.persistComparison!==true||planning&&record.planning!==true)return false
 const {remembered}=await importFile('desktop/connections.mjs')
 return (await remembered(project.root,project.worktree,cliCommand(),app.getPath('userData'))).includes('codex')
}
async function wake(project){
 if(!await canWake(project))return false
 const {spawn}=require('node:child_process')
 const {send:request}=await importFile('tracker/bridge.mjs')
 const env={...process.env}
 for(const k of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH'])delete env[k]
 const child=spawn(process.execPath,['--trusted-workspace',project.root],{detached:true,stdio:'ignore',cwd:home,env})
 child.on('error',()=>{});child.unref()
 const until=Date.now()+7500
 while(Date.now()<until){
  await new Promise(resolve=>setTimeout(resolve,120))
  try{return await request(project,{source:'codex',type:'available'})==='ready'}catch{}
 }
 return false
}
async function wakeWindow(root){
 if(!root||!app.isPackaged||!isMac||!code||waking||watch||!win||win.isDestroyed()||quitting)return
 waking=true
 try{
  const result=await openWorkspace(root,true)
  if(result?.ok&&!win.isVisible())win.showInactive()
 }catch{}finally{waking=false}
}


async function connect(){
 if(!watch||watch.paused||quitting)return
 stopTracking()
 const mine=epoch,control=new AbortController()
 tracking=control
 const {root,reports,sources}=watch
 syncWindow()
 // The socket may accept a session before the first file scan completes.
 // Queue its response behind this exact connection, never a later project.
 let release
 const opened=new Promise(resolve=>{release=resolve})
 try{
  const {openTracker}=await importFile('tracker/index.mjs')
  const {projectRoot}=await importFile('tracker/project.mjs')
  if(!watch||watch.identity!==(await projectRoot(root)).worktree)throw Error('工作目录已更换')
  if(epoch!==mine)return
  let restored=watch.restore
  delete watch.restore
  const t=await openTracker(root,(s)=>{
   if(epoch!==mine||!watch||watch.paused)return
   const checked=plan?.checked
   if(checked&&(s.worktree!==checked.worktree||s.files[checked.entry]!==checked.hash||Object.entries(checked.guarded||{}).some(([file,hash])=>s.files[file]!==hash))){
    const persistent=!!plan.mode
    revokeRunner()
    send('control','runner-off')
    if(persistent)autoMessage(s.worktree,'invalid','构建入口或配置已变动，请重新核对授权。')
   }
   plan?.mode?.observe(s)
   review?.observe(s)
   send('state',{...s,sources:[...watch.sources],watchReports:[...watch.reports],savedReview:restored})
   restored=undefined
  },{reports,sources,intervalMs:3500,signal:control.signal,beforeComparison:()=>opened,feedback:async e=>{
    await opened
    if(mine!==epoch||quitting)return null
    return plan?.mode?.feedback(e)??review?.feedback(e)
  }})
  if(mine!==epoch){t.close();return}
  tracker=t
  await restoreAutomatic()
 }catch(e){if(mine!==epoch)return;drop();send('control','连接失败');throw e}
 finally{release()}
 updateTray()
 return mine
}
async function pause(yes){
 if(!watch)return {ok:false,error:'请先选择项目。'}
 if(!!yes===watch.paused)return {ok:true}
 watch.paused=!!yes
 if(yes){stopTracking();send('control','paused')}
 else{
  const mine=await connect()
  if(mine!==epoch||!watch||watch.paused||quitting)return {ok:true}
  send('control','resumed')
 }
 updateTray();return {ok:true}
}
function cliCommand(){
 const q=t=>"'"+t.replaceAll("'","'\\''")+"'"
 return q(process.execPath)+(app.isPackaged?'':' '+q(home))+' --bridge'
}
async function setSources(list){
 const mine=epoch,old=watch.sources
 if(old.includes('codex')&&!list.includes('codex')){
  const tree=watch.identity
  if(plan?.mode){revokeRunner();send('control','runner-off')}
  await (await grants()).clear(tree)
  autoMessage(tree,'off','已停止 Codex 自动验收。')
  if(epoch!==mine)return
 }
 if(review&&!old.every(s=>list.includes(s)))stopReview("接收来源已变更，本轮已停止。")
 watch.sources=[...new Set(list)]
 try{await tracker.setSources(watch.sources)}catch(e){if(mine===epoch)watch.sources=old;throw e}
}
let service
async function getService(){
 if(service)return service
 const {connector}=await importFile('desktop/connections.mjs')
 service??=connector({command:cliCommand(),userData:app.getPath('userData'),
  context:()=>watch&&tracker?{root:watch.root,tree:tracker.state?.worktree,tracker,paused:watch.paused,
    sources:()=>watch.sources,set:setSources}:null,
  confirm:async options=>(await dialog.showMessageBox(win,options)).response===0})
 return service
}
async function runChecks(tree,revision,automatic,owner=null,roundId=null){
   if(plan?.mode?owner!==plan.mode:(review?.active()&&owner!==review)||(owner&&owner!==review))return {ok:false,error:'本轮由协作验收统一调度。'}
   const saved=plan,mine=epoch
   if(!saved||!tracker||!watch||watch.identity!==tree||execution||runnerBusy||watch.paused||
      saved.checked.reportPath!==watch.reports[0]||(automatic&&!saved.automatic))return {ok:false,error:'请确认项目、报告与测试授权。'}
   const controller=new AbortController()
   execution=controller
   try{
    const {run}=await importFile('desktop/test-runner.mjs')
    const current=await tracker.refresh()
    if(mine!==epoch||saved!==plan||controller.signal.aborted)return {cancel:true}
    if(!current?.complete||current.snapshot!==revision)return {ok:false,error:'运行前项目已变化，等待稳定后再试。'}
    // Count a project review and its one permitted repair as a single
    // admission. Baseline rebuilds and unrelated triggers are still limited.
    if(automatic&&(!roundId||saved.activeRound!==roundId)){
      const now=Date.now()
      saved.triggers=saved.triggers.filter(t=>now-t<60000)
      if((!saved.smart&&saved.lastAuto===revision)||saved.triggers.length>=4)return {ok:false,error:'短时间内已多次尝试，停止重复运行。请手动复验。'}
      saved.triggers.push(now)
      saved.activeRound=roundId
    }
    saved.lastAuto=revision
    const execute=saved.checked.kind?(await importFile('desktop/framework.mjs')).runFramework:run
    const cold=!!saved.checked.kind&&!saved.started&&(!owner||saved.mode===owner)
    saved.started=true;saved.last=null
    const result=await execute(saved.checked,{signal:controller.signal,timeoutMs:cold?300000:120000})
    if(saved!==plan||mine!==epoch||controller.signal.aborted)return {cancel:true}
    await tracker.refresh()
    if(saved!==plan||mine!==epoch||controller.signal.aborted)return {cancel:true}
    if(saved.checked.kind)saved.last=result
    return result
   }catch(error){
    if(controller.signal.aborted||mine!==epoch||saved!==plan)return {cancel:true}
    const persistent=!!saved.mode
    revokeRunner()
    if(persistent){
     send('control','runner-off')
     autoMessage(tree,'invalid','工程配置或运行环境已变化，或测试执行超时。请重新核对后授权。')
    }
    return {ok:false,revoked:true,error:['FRAMEWORK_ERROR','REPORT_CONFLICT'].includes(error?.code)?error.message:error?.message?.includes('超时')?'运行超时，授权已停止。':'入口变化、权限受限或执行失败，授权已停止。请检查后重新选择。'}
   }finally{if(execution===controller)execution=null}
 }
function initIPC(){
 handle('settings',settings)
 handle('configure',v=>{
  if(!setKey(v.hotkey))return {ok:false,error:'快捷键已被占用，请换一个组合。'}
  if(typeof v.model==='string'&&v.model.length<151){
   if(v.model!==prefs.model)activeModel?.abort()
   prefs.model=v.model
  }
  prefs.background=v.background===true
  prefs.notifications=code&&v.notifications===true
  setTray();persist()
  return {ok:true,...settings()}
 })
 handle('copy',t=>{if(typeof t!=='string'||!t||t.length>200000)return false;clipboard.writeText(t);return true})
 handle('models',async()=>{
  activeList?.abort();activeList=new AbortController()
  try{return {ok:true,models:await models(activeList.signal)}}catch{return {ok:false,error:'没有发现可用的本机 Ollama 服务。离线规则仍可使用。'}}
 })
 handle('language',async(input)=>{
  activeModel?.abort();activeModel=new AbortController()
  return ask(product,prefs.model,input,activeModel.signal)
 })
 handle('cancel-model',()=>{activeModel?.abort();activeList?.abort()})
 if(!code)return
 handle('choose-project',async()=>{
  const current=epoch
  const r=await dialog.showOpenDialog(win,{title:'选择授权读取的项目目录',properties:['openDirectory','dontAddToRecent']})
  if(r.canceled||quitting||current!==epoch||service?.busy())return {cancel:true}
  return openWorkspace(r.filePaths[0])
 })
 handle('auto-control',async(tree,action,payload)=>{
  if(!tracker||watch?.identity!==tree||watch.paused||runnerBusy)return {ok:false,error:'请先恢复当前项目。'}
  if(action==='forget'){
   const store=await grants()
   if(watch?.identity!==tree)return {cancel:true}
   if(plan?.mode){revokeRunner();send('control','runner-off')}
   try{await store.clear(tree)}catch{return {ok:false,error:'本次执行已停止，但未能清除授权，请检查本机权限。'}}
   autoMessage(tree,'off','已删除本项目的自动执行授权。')
   return {ok:true}
  }
  const mode=plan?.mode
  if(!mode)return {ok:false,error:'未恢复自动验收，请核对设置。'}
  if(action==='comparison-on'||action==='comparison-off'){
   const enable=action==='comparison-on'
   if(enable){
    const answer=await dialog.showMessageBox(win,{type:'question',title:'本次项目核对',defaultId:1,cancelId:1,noLink:true,
     message:'核对重启前已打开的 Codex 会话？',
     detail:'项目　'+watch.root+'\n仅本次打开期间有效。接入发送工具后，助手用绑定项目和轮次的指纹核对本轮引文。匹配成功后才可按本项目原有权限运行独立审查和记忆。指纹本身不能启动测试，不读取历史对话。',
     buttons:['本次允许核对','取消']})
    if(answer.response!==0||watch?.identity!==tree||plan?.mode!==mode)return {cancel:true}
   }
   return mode.setComparison(enable)?{ok:true}:{ok:false,error:'请等待本轮结束并确认项目已就绪。'}
  }
  if(['rules','changeRule','clearMemory'].includes(action)){
   try{
    const library=await mode.library(action,payload)
    if(library&&watch?.identity===tree&&plan?.mode===mode)return {ok:true,library}
   }catch(e){
    return {ok:false,error:e.code==='RULE_ERROR'?e.message:'未能更新规则，请刷新规则库并核对摘要和用例。'}
   }
   return {ok:false,error:'请等本轮结束，确认本项目已开启业务规则库。'}
  }
  if(action==='rebuild'&&!mode.busy()){void mode.begin(false);return {ok:true}}
  if(action==='cancel'){mode.stopRound();return {ok:true}}
  return {ok:false,error:'已有任务进行中。'}
 })
 handle('refresh',async()=>{if(!tracker)return {ok:false,error:'当前没有跟踪中的项目。'};await tracker.refresh();return {ok:true}})
 handle('disconnect',()=>{if(watch)closedProjects.add(watch.identity);drop();send('control','disconnected');return {ok:true}})
 handle('pause',pause)
 handle('choose-report',async(clear)=>{
   if(plan?.mode)return {ok:false,error:'自动验收期间请使用专用报告。'}
  if(!tracker||!watch)return {ok:false,error:'请先选择并恢复项目。'}
   const current=epoch
   let files=[]
   if(!clear){
     const r=await dialog.showOpenDialog(win,{title:'选择本项目内的测试报告',defaultPath:watch.root,filters:[{name:'测试报告',extensions:['xml']}],properties:['openFile','dontAddToRecent']})
     if(r.canceled||current!==epoch)return {cancel:true}
     const rel=path.relative(watch.root,r.filePaths[0])
     if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||!rel.toLowerCase().endsWith('.xml'))return {ok:false,error:'只能读取当前项目内的 XML 报告。'}
     files=[rel.split(path.sep).join('/')]
   }
   revokeRunner();send('control','runner-off')
   const old=watch.reports;watch.reports=files
   try{await tracker.setReports(files)}catch(e){if(current===epoch)watch.reports=old;throw e}
   return current===epoch?{ok:true,report:files[0]}:{cancel:true}
 })
 handle('review-history',async(tree,action,rows)=>{
  if(!watch||watch.identity!==tree)return {ok:false,error:'请先选择当前项目。'}
  if(action==='save')reviewStore.save(tree,rows,watch.reports[0])
  else if(action==='clear')reviewStore.clear(tree)
  else return {ok:false,error:'无效的留存操作。'}
  return {ok:true}
 })
 handle('scan-source',async(tree,version)=>{
  if(!tracker||watch?.paused||tree!==watch?.identity||runnerBusy)return {ok:false,error:'项目暂时不可用。'}
  const mine=epoch,state=await tracker.refresh()
  if(mine!==epoch||state?.snapshot!==version||!state.complete)return {ok:false,error:'项目快照已变化或不完整，请刷新。'}
  const {inspectSources}=await importFile('desktop/insight.mjs')
  const result=await inspectSources(watch.root,state)
  if(mine!==epoch||tracker?.state?.snapshot!==version)return {ok:false,error:'源码在读取期间发生了变化，请重新分析。'}
  insight=result
  return {ok:true,view:result.view}
 })
 handle('generate-source',async(tree,version,ids)=>{
  if(!tracker||!insight||watch?.paused||tree!==watch?.identity||insight.state.worktree!==tree||
     insight.state.snapshot!==version||runnerBusy||execution)return {ok:false,error:'请先分析当前版本，等运行结束后再生成。'}
  const mine=epoch,saved=insight,grant=grantVersion
  const valid=()=>mine===epoch&&grant===grantVersion&&!execution&&!quitting&&saved===insight&&tree===watch?.identity
  runnerBusy=true
  try{
   const {selectPlans,writePlans}=await importFile('desktop/insight.mjs')
   const {scripts,selected}=selectPlans(saved,ids)
   const file=selected[0].file
   const approval=await dialog.showMessageBox(win,{type:'question',title:'写入自动生成的测试',defaultId:1,cancelId:1,noLink:true,
    message:`在本项目新增 ${scripts.length} 个测试文件？`,
    detail:`项目　${watch.root}\n规则来源　${file}\n共 ${selected.length} 条断言。目标文件\n${scripts.slice(0,5).map(s=>s.relative).join('\n')}${scripts.length>5?'\n其他文件使用同一命名规则。':''}\n\n只新增，不覆盖已有文件。请核对项目文档中的预期。写入后会停用原运行授权，执行工程测试需另行确认。`,
    buttons:['写入测试文件','取消']})
   if(approval.response!==0||!valid())return {cancel:true}
   if(plan){revokeRunner();send('control','runner-off')}
   const result=await writePlans(saved,ids,()=>mine===epoch&&saved===insight&&!execution&&!quitting)
   insight=null
   if(mine!==epoch)return {cancel:true}
   const state=await tracker.refresh()
   return {ok:true,...result,snapshot:state?.snapshot}
  }catch(e){
   const files=e.written||[]
   return {ok:false,error:files.length?'生成中断。已写入 '+files.join('、')+'，请核对其余文件。':'未能生成测试。请检查是否重名、目录受限或源码已变化。'}
  }finally{runnerBusy=false}
 })
 handle('grant-framework',async(tree,kind,custom,automaticOptions)=>{
  const persistent=isMac&&automaticOptions?.remember===true
  const repair=persistent&&automaticOptions.allowRepair===true
  const independent=persistent&&automaticOptions.independent===true
  const memory=persistent&&automaticOptions.memory===true
  const planning=independent&&automaticOptions.planning===true
  const isolated=planning&&kind==='maven'&&automaticOptions.isolated===true
  if(automaticOptions?.isolated===true&&!isolated)return {ok:false,error:'隔离测试需要在 Mac 上选择 Maven，并开启独立审查和开发前规划。'}
  const mutation=isolated&&automaticOptions.mutation===true
  if(automaticOptions?.mutation===true&&!mutation)return {ok:false,error:'请先开启独立隔离测试。'}
  const persistComparison=(memory||independent)&&automaticOptions.persistComparison===true
  const labels={maven:'Maven',gradle:'Gradle',pytest:'pytest'}
  if(!Object.hasOwn(labels,kind)||!tracker||watch?.identity!==tree||watch.paused||runnerBusy||execution)return {ok:false,error:'请先打开工程并等候当前测试结束。'}
  const mine=epoch,version=grantVersion,root=watch.root
  const same=()=>mine===epoch&&grantVersion===version&&watch?.identity===tree&&!quitting&&!execution
  runnerBusy=true
  try{
   const config=persistent?await eligibility(tree):null
   const reviewerPath=independent?await (await importFile('desktop/reviewer.mjs')).findReviewer():''
   if(independent&&!reviewerPath)return {ok:false,error:'找不到已安装的 Codex 可执行程序，请检查桌面版或关闭独立审查。'}
   const settings={...config,allowRepair:repair,independent,memory,planning,isolated,mutation,persistComparison,reviewerPath}
   if(!same())return {cancel:true}
   if(planning&&!config?.planningReady)return {ok:false,error:'请先更新并审核支持开发前规划的 Codex 提交通知。'}
   if(persistent&&!config)return {ok:false,error:'请先更新并审核 Codex 的自动验收通知配置。'}
   const {prepareFramework,explicitJvmEntry}=await importFile('desktop/framework.mjs')
   let executable,checked
   if(custom==='location'){
    if(!persistent)return {cancel:true}
    try{executable=explicitJvmEntry(kind,automaticOptions.location)}
    catch{return {ok:false,error:'请填写本机已安装的发行版目录或启动文件的完整路径。'}}
   }else if(custom){
    const pick=await dialog.showOpenDialog(win,{title:kind==='pytest'?'选择已安装 pytest 的 Python 解释器或虚拟环境目录':'选择已安装的 '+labels[kind]+' 入口或发行版目录',defaultPath:root,
      properties:custom==='directory'?['openDirectory','dontAddToRecent']:['openFile','dontAddToRecent']})
    if(!same()||pick.canceled)return {cancel:true}
    executable=pick.filePaths[0]
    if(custom==='directory'){
     const win32=process.platform==='win32'
     const tools={pytest:win32?'Scripts/python.exe':'bin/python',maven:win32?'bin/mvn.cmd':'bin/mvn',gradle:win32?'bin/gradle.bat':'bin/gradle'}
     executable=path.join(executable,tools[kind])
    }
   }
   checked=await prepareFramework(root,kind,{executable})
   if(!same()||checked.worktree!==tree)return {cancel:true}
   const approval=await dialog.showMessageBox(win,{type:'warning',title:'授权工程测试',defaultId:1,cancelId:1,noLink:true,
    message:persistent?'允许此项目以后自动验收？':'允许本次会话运行 '+labels[kind]+' 工程测试？',
    detail:`项目　${root}\n入口　${checked.entry}\n环境　${checked.runtimeLabel}\n${checked.runtimePath}\n结果　${checked.reportPath}${independent?'\n独立审查　'+reviewerPath+'\n开发后独立审查每轮一次，使用本机 Codex 登录与额度。已核对的业务文字、相关源码、测试片段及启用的历史摘要会发给 Codex 的模型服务。只读临时会话，不执行项目命令。':''}${persistent?(memory?'\n业务规则库　仅本机保存最多一百条规则及关联用例名、时间和最近五版历史。':'\n业务记忆关闭。确认后清除本项目原有业务记忆。'):''}${persistComparison?'\n跨会话自动恢复　重启后仍允许已接入的发送工具用本项目和轮次的指纹唤醒助手并核对引文。仅在匹配后使用已授权的审查和规则记录能力，不读取历史对话。':''}${planning?'\n开发前规划　额外使用一次本机 Codex，将业务原文和符合条件的本项目历史规则摘要发给模型服务。提交时最多等候约 80 秒。'+(persistComparison?'已接入的发送工具可在转交前唤醒助手并提交这一轮原文。':''):''}${isolated?'\n独立隔离测试　额外使用一次本机 Codex，将必要的公开接口声明和验收场景交给模型生成测试。在本机系统沙箱内用所选 JDK 编译运行当前 Java 源码副本、依赖和独立断言，禁用网络，不改工程。'+(repair?'若原会话测试通过但隔离断言可复现失败，也可反馈给原会话核实并请求一次修复。':'仅展示独立测试结果。'):''}${mutation?'\n路径覆盖与变异测试　只在隔离副本采集独立断言实际经过的位置和判断方向。每轮选择最多三处已执行的单点变化。优先在本机补强，仍有可验证缺口时允许使用本机 Codex 额外补强一次。模型接收必要的业务文字、方案、公开接口、未覆盖条件和变异类别，不接收变异代码或执行输出。变异结果本身不能触发修复。':''}\n\n确认后运行整个测试套件。代码或测试变化后会自动复验。工程和依赖以当前账户运行，可读写文件、访问网络或下载依赖。请仅在可信项目和可信环境启用。首次最多五分钟，复验最多两分钟。${checked.warning||''}\n\n${persistent?'保存到本机。今后打开同一项目或收到该项目的 Codex 启动与提交事件时可自动唤醒助手，核对环境后恢复测试授权，必要时自动重建基准。每次开发任务可请原会话补写测试。'+(repair?'新增测试失败时，会向原会话反馈用例名并请求一次业务修复。':'仅补测，不请求修复。')+'配置或运行环境变更时停止恢复，可在自动验收设置中撤销。':'暂停、切换项目、退出或发现构建配置变化时停止授权。'}`,
    buttons:[persistent?(repair?'允许自动验收和修复':'允许自动补测'):'允许工程测试','取消']})
   if(approval.response!==0||!same())return {cancel:true}
   const state=await tracker.refresh()
   if(!same()||!state?.complete||Object.entries(checked.guarded).some(([file,hash])=>state.files[file]!==hash))return {ok:false,error:'构建配置有变化，请重新授权。'}
   const old=watch.reports
   watch.reports=[checked.reportPath]
   try{await tracker.setReports(watch.reports,{expectNew:true})}catch(err){if(same())watch.reports=old;throw err}
   if(!same())return {cancel:true}
   if(persistent){
    const verified=await eligibility(tree)
    if(!same()||!verified||planning&&!verified.planningReady||config.revision!==verified.revision)return {ok:false,error:'接入配置已改变，请重新确认。'}
    const store=await grants()
    await store.save(checked,settings)
    if(!same()){await store.clear(tree);return {cancel:true}}
   }
   plan?.mode?.stop()
   stopReview();releaseCache()
   plan={checked,automatic:true,smart:true,lastAuto:'',triggers:[]}
   if(persistent){
    runnerBusy=false
    if(!await initiate(checked,settings,config,false))return {cancel:true}
   }
   return {ok:true,persistent,entry:checked.entry,report:checked.reportPath,runtimeLabel:checked.runtimeLabel,automatic:true,smart:true,kind}
  }catch(e){
   return {ok:false,error:['FRAMEWORK_ERROR','REPORT_CONFLICT','RUNTIME_UNAVAILABLE'].includes(e.code)?e.message:'未能确认工程或运行环境，请检查入口和工具安装。'}
  }finally{runnerBusy=false}
 })

 handle('choose-runner',async(tree,automatic,options)=>{
   const mode=options?.kind
   const smart=['recommend','browse','generate'].includes(mode)
   if(plan?.mode)return {ok:false,error:'请先在自动验收设置中撤销当前授权。'}
   if(!tracker||!watch||watch.identity!==tree||watch.paused||(!smart&&!watch.reports.length)||runnerBusy||execution)return {ok:false,error:'请先打开项目并等候当前检查结束。'}
   const mine=epoch,version=grantVersion,root=watch.root
   let selected=watch.reports[0],report=selected,entry,generated
   const same=()=>mine===epoch&&version===grantVersion&&watch?.identity===tree&&watch.reports[0]===selected&&!quitting
   runnerBusy=true
   try{
    if(smart){
     const {recommend}=await importFile('code/contracts.mjs')
     const rec=recommend(tracker.state?.files||{},selected)
     report=selected||'结果.xml'
     if(mode==='recommend'){
      if(!rec.entry||rec.entry!==options.entry||options.report!==rec.report)return {ok:false,error:'推荐入口或报告已变化，请重新选择。'}
      entry=path.join(root,rec.entry);report=rec.report
     }
     if(mode==='generate'){
      const {generate,saveGenerated}=await importFile('desktop/generator.mjs')
      const info=generate(options.titles)
      if(!same()||!Object.hasOwn(tracker.state.files,info.file))return {cancel:true}
      const w=await dialog.showMessageBox(win,{type:'question',title:'生成可执行用例',defaultId:1,cancelId:1,noLink:true,
       message:'在当前项目生成测试文件？',
       detail:`${root}\n\n从 ${info.file} 生成 ${options.titles.length} 条断言。创建 ${info.entry}，不会覆盖已有代码。请确认这些预期来自真实要求。\n\n${options.titles.slice(0,5).join('\n')}${options.titles.length>5?'\n其余请核对验收清单。':''}\n\n生成后还需单独授权运行。取消运行时保留生成的文件。`,
       buttons:['生成测试文件','取消']})
      if(w.response!==0||!same()||execution)return {cancel:true}
      generated=await saveGenerated(root,tree,options.titles)
      entry=path.join(root,generated.entry);report=generated.report
     }
    }
    if(!entry){
     const r=await dialog.showOpenDialog(win,{title:'选择项目中的 Node.js、Python 或 Java 测试入口',defaultPath:root,filters:[{name:'本机测试入口',extensions:['mjs','cjs','js','py','java']}],properties:['openFile','dontAddToRecent']})
     if(r.canceled||!same())return {cancel:true}
     entry=r.filePaths[0]
    }
    if(!same())return {cancel:true}
    const {prepare}=await importFile('desktop/test-runner.mjs')
    const checked=await prepare(root,entry,report)
    if(!same()||checked.worktree!==tree)return {cancel:true}
    if(generated){
      const {digest}=await importFile('tracker/project.mjs')
      if(checked.hash!==digest(generated.source))return {ok:false,error:'生成的测试文件已变化，未授权运行。'}
    }
    const auto=automatic===true
    const behavior=smart?'有验收要求时运行，之后新要求或代码变化稳定时自动复验。仅自动关联唯一同名用例。':auto?'确认后立即运行，随后在跟踪的代码变化稳定时自动重跑。':'确认后立即运行，之后仅在你点击运行时重跑。'
    const d=await dialog.showMessageBox(win,{type:'warning',title:'运行本机测试',defaultId:1,cancelId:1,noLink:true,
      message:auto?'允许此项目自动运行指定测试？':'允许本轮运行指定测试？',
      detail:`项目　${root}\n脚本　${checked.entry}\n运行环境　${checked.runtimeLabel}\n${checked.runtimePath}\n更新报告　${report}${checked.runtimeLabel.includes('unittest')?'\n运行本文件中的标准单元测试，由助手写入报告。':''}\n\n${behavior}每次最多运行两分钟。\n\n请确认脚本、依赖和用例断言可信。它们以当前账户权限运行，可以读写文件和访问网络。授权仅本次有效，入口变化、换报告、切换项目、暂停跟踪或退出时撤销。`,
      buttons:[auto?'允许自动运行':'允许手动运行','取消']})
    if(d.response!==0||!same()||execution)return {cancel:true}
    const state=await tracker.refresh()
    if(!same()||execution)return {cancel:true}
    if(!state?.complete||state.worktree!==tree||state.files[checked.entry]!==checked.hash)
     return {ok:false,error:'无法确认测试入口与项目快照一致，请选择跟踪范围内的脚本并重新授权。'}
    if(selected!==report){
     const old=watch.reports
     watch.reports=[report];selected=report
     try{await tracker.setReports(watch.reports,{expectNew:true})}catch(e){if(same())watch.reports=old;throw e}
     if(!same()||execution)return {cancel:true}
    }
    plan?.mode?.stop();stopReview();releaseCache()
    plan={checked,automatic:auto,smart,lastAuto:'',triggers:[]}
    return {ok:true,entry:checked.entry,report,runtimeLabel:checked.runtimeLabel,automatic:auto,smart}
   }catch(error){return {ok:false,error:error?.code==='RUNTIME_UNAVAILABLE'?error.message:'不能使用此入口或报告，请核对项目路径、文件格式和是否重名。'}}
   finally{runnerBusy=false}
 })

 handle('stop-runner',tree=>{
   if(tree!==watch?.identity)return {ok:false}
   revokeRunner()
   return {ok:true}
 })
 handle('run-checks',(tree,revision,automatic)=>runChecks(tree,revision,automatic))
 handle('open-review',async(tree,source,allowRepair)=>{
  const selected=plan,mine=epoch
  if(selected?.mode)return {ok:false,error:'本项目自动验收已启动。'}
  if(!['codex','claude'].includes(source)||!selected?.checked.kind||!tracker||!watch||tree!==watch.identity||
    !watch.sources.includes(source)||execution||runnerBusy||watch.paused||review?.active())
   return {ok:false,error:'请先接入目标工具并完成一次工程测试。'}
  if(!selected.last?.ok||!selected.last?.confirmedVersion||selected.last.snapshot!==tracker.state?.snapshot)
   return {ok:false,error:'请先完成当前版本的整套测试，解决已有失败后再开启协作。'}
  const valid=()=>mine===epoch&&plan===selected&&!quitting&&watch?.identity===tree&&!watch.paused&&watch.sources.includes(source)
  runnerBusy=true
  try{
   const {createReview,suiteOf}=await importFile('desktop/collaboration.mjs')
   const summary=suiteOf(selected.last).counts
   const current=await (await getService()).list(tree)
   const item=current.values?.find(it=>it.source===source)
   if(!valid()||!item?.feedbackReady||item.state!=='ready')return {ok:false,error:'请在接入工具中更新本项目的通知配置，并在客户端审核。'}
   const client=source==='codex'?'Codex':'Claude Code'
   const repair=allowRepair===true
   const answer=await dialog.showMessageBox(win,{type:'warning',title:'本轮 AI 协作',defaultId:1,cancelId:1,noLink:true,
    message:repair?'允许原会话补测并尝试修复一次？':'允许原会话补测并提交验收？',
    detail:`项目　${watch.root}\n开发工具　${client}\n已授权环境　${selected.checked.runtimeLabel}\n原有用例　${summary.total} 项，跳过 ${summary.skipped} 项\n\n助手会引导本项目的下一次开发请求阅读业务逻辑并新增测试，也可使用本轮专用说明。提交时自动运行工程测试。${repair?'新增用例失败时，向同一会话返回失败数量和用例短名，请它只改业务实现一次，再独立复验。':'仅记录结果，不请求修复。'}\n\n不传递原始日志。原工具仍按自己的权限执行，可能修改项目。请确保只有目标会话在开发。仅限一轮，20 分钟内有效，可随时停止。`,
    buttons:[repair?'允许一次修复':'允许补测','取消']})
   if(answer.response!==0||!valid())return {cancel:true}
   const state=await tracker.refresh()
   if(!valid()||state?.snapshot!==selected.last.snapshot||!state.complete)return {ok:false,error:'工程已变化，请先复验。'}
   let currentReview
   currentReview=await createReview({baseline:selected.last,source,allowRepair:repair,root:watch.root,
    valid,refresh:()=>tracker?.refresh(),
    run:revision=>runChecks(tree,revision,true,currentReview),
    notify:data=>{
     if(review!==currentReview)return
     send('review',{...data,tree,tag:currentReview.tag})
     if(!currentReview.active()){
      if(data.phase==='stopped')execution?.abort()
      review=null
     }
    }})
   if(!valid()){currentReview.stop();return {cancel:true}}
   review=currentReview
   return {ok:true,source,repair,guidance:review.guidance,marker:review.marker,tag:review.tag,total:summary.total,skipped:summary.skipped}
  }catch{return {ok:false,error:'未能核对工程、测试和接入配置，请刷新项目后重试。'}}
  finally{runnerBusy=false}
 })
 handle('close-review',tree=>{
  if(tree!==watch?.identity)return {ok:false}
  stopReview()
  return {ok:true}
 })

 handle('connections',async tree=>isMac?(await getService()).list(tree):{ok:false,error:'此系统请使用本地报告。'})
 handle('change-connection',async request=>isMac?(await getService()).change(request):{ok:false,error:'此系统请使用本地报告。'})
 handle('sources',async list=>{
   if(!linuxLike||!tracker||!watch||!Array.isArray(list)||!list.every(x=>['claude','qwen','codex','cursor','manual'].includes(x)))return {ok:false,error:'请确认项目已在跟踪且来源受支持。'}
   const current=tracker
   const manager=isMac?await getService():null
   if(!watch||tracker!==current||manager?.busy())return {ok:false,error:'项目已变化或正在更新配置，请重试。'}
   manager?.forgetDisabled(watch.identity,list)
   await setSources(list)
   return {ok:true}
 })
 handle('instructions',async s=>{
   if(!watch||!linuxLike||!['claude','qwen','codex','cursor','manual'].includes(s))return {ok:false}
   const {setup}=await importFile('tracker/setup.mjs')
   const cmd=cliCommand()
   return {ok:true,config:s==='manual'?cmd:setup(s,watch.root,cmd)}
 })
 handle('notify',n=>{
  if(!prefs.notifications||!tracker||win.isFocused()||!Number.isSafeInteger(n)||n<=0||!Notification.isSupported())return
  let note=new Notification({title,body:`本轮有 ${n} 项需要复核。打开查看依据。`,silent:true})
  note.on('click',show);note.show()
 })
}
async function boot(){
 const index=process.argv.indexOf('--bridge')
 if(code&&index>=0){
   const {runCli}=await importFile('tracker/cli.mjs')
   return app.exit(await runCli(process.argv.slice(index+1),{canWake,wake,canWakeComparison:project=>canWake(project,true),canWakePlanning:project=>canWake(project,true,true)}))
 }
 const launch=process.argv.indexOf('--trusted-workspace')
 const target=code&&app.isPackaged&&launch>0?process.argv[launch+1]:''
 if(!app.requestSingleInstanceLock({target})){
  // The original instance has already received the wake request. There
  // are no windows, runners or grants to drain in this short-lived process.
  // On macOS a normal quit before app readiness can leave it resident.
  if(target)return app.exit(0)
  app.quit();return
 }
 ownsWindow=true;syncWindow()
 app.on('second-instance',(_event,_args,_cwd,extra)=>{if(extra?.target)void wakeWindow(extra.target);else show()})
 await app.whenReady()
 session.defaultSession.setPermissionRequestHandler((_a,_b,grant)=>grant(false))
 session.defaultSession.setPermissionCheckHandler(()=>false)
 session.defaultSession.on('will-download',e=>e.preventDefault())
 if(code){try{reviewStore.prune()}catch{}}
 initIPC();loadPreferences()
 Menu.setApplicationMenu(Menu.buildFromTemplate([
  ...(isMac?[{label:title,submenu:[{role:'about',label:'关于'+title},{type:'separator'},{role:'hide',label:'隐藏'},{role:'quit',label:'退出'}]}]:[]),
  {label:'编辑',submenu:[{label:'撤销',role:'undo'},{label:'重做',role:'redo'},{type:'separator'},{label:'剪切',role:'cut'},{label:'复制',role:'copy'},{label:'粘贴',role:'paste'},{label:'全选',role:'selectAll'}]},
  {label:'窗口',submenu:[{label:'最小化',role:'minimize'},{label:'关闭',role:'close'},{role:'quit',label:'退出'}]}
 ]))
 win=new BrowserWindow({title,width:1230,height:855,minWidth:760,minHeight:540,show:false,backgroundColor:code?'#f1f4f9':'#f2f6f4',
  autoHideMenuBar:!isMac,icon:icon(),webPreferences:{preload:path.join(__dirname,'preload.cjs'),backgroundThrottling:!code,sandbox:true,nodeIntegration:false,contextIsolation:true,spellcheck:false,webviewTag:false,devTools:!app.isPackaged}})
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
 win.webContents.on('will-navigate',e=>e.preventDefault())
 win.webContents.on('render-process-gone',()=>{drop();app.quit()})
 win.on('close',e=>{if(!quitting&&prefs.background&&tray){e.preventDefault();win.hide()}else drop()})
 win.on('closed',()=>{win=null;app.quit()})
 win.once('ready-to-show',()=>{if(target)win.showInactive();else win.show()})
 app.on('activate',show)
 await win.loadURL(entry)
 if(target)await wakeWindow(target)
}
app.on('before-quit',e=>{
 if(quitting)return
 quitting=true;drop();activeList?.abort()
 if(cleanups.size){
  e.preventDefault()
  Promise.allSettled([...cleanups]).finally(()=>app.quit())
 }
})
app.on('will-quit',()=>{if(ownsWindow)live?.clear();globalShortcut.unregisterAll()})
boot().catch(()=>{console.error('桌面程序启动失败，请检查包内资源或权限。');app.exit(1)})

