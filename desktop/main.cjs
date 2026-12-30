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
let activeModel=null,activeList=null
function send(k,v){if(win && !win.isDestroyed() && win.webContents.getURL()===entry)win.webContents.send(k,v)}
function show(){if(!win||win.isDestroyed())return;if(win.isMinimized())win.restore();win.show();win.focus()}
function cancelSelection(){
 const worker=selectionWorker
 selectionWorker=null
 worker?.kill()
}
function stopTracking(){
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
 if(!tray)return
 let items=[{label:'打开'+title,click:show}]
 if(code&&watch)items.push({label:watch.paused?'恢复跟踪':'暂停跟踪',click:()=>pause(!watch.paused).catch(()=>send('control','连接失败'))},
  {label:'关闭项目并清空',click:()=>{drop();send('control','disconnected')}})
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
async function connect(){
 if(!watch||watch.paused||quitting)return
 stopTracking()
 const mine=epoch,control=new AbortController()
 tracking=control
 const {root,reports,sources}=watch
 try{
  const {openTracker}=await importFile('tracker/index.mjs')
  const {projectRoot}=await importFile('tracker/project.mjs')
  if(!watch||watch.identity!==(await projectRoot(root)).worktree)throw Error('工作目录已更换')
  if(epoch!==mine)return
  const t=await openTracker(root,(s)=>{
   if(epoch!==mine||!watch||watch.paused)return
   send('state',{...s,sources:[...watch.sources],watchReports:[...watch.reports]})
  },{reports,sources,intervalMs:3500,signal:control.signal})
  if(mine!==epoch){t.close();return}
  tracker=t
 }catch(e){if(mine!==epoch)return;drop();send('control','连接失败');throw e}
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
  const root=r.filePaths[0]
  if(root===app.getPath('home')||root===path.parse(root).root)return {ok:false,error:'请选择具体的项目，不支持整个磁盘或个人目录。'}
  const {projectRoot}=await importFile('tracker/project.mjs')
  const identity=await projectRoot(root)
  let restored=[]
  if(isMac){
   const {remembered}=await importFile('desktop/connections.mjs')
   restored=await remembered(root,identity.worktree,cliCommand(),app.getPath('userData')).catch(()=>[])
  }
  if(current!==epoch||service?.busy()||quitting)return {cancel:true}
  const switching=!!watch; drop();if(switching)send('control','disconnected')
  watch={root,sources:restored,identity:identity.worktree,reports:[],paused:false}
  const mine=await connect()
  if(mine!==epoch)return {cancel:true}
  return {ok:true}
 })
 handle('refresh',async()=>{if(!tracker)return {ok:false,error:'当前没有跟踪中的项目。'};await tracker.refresh();return {ok:true}})
 handle('disconnect',()=>{drop();send('control','disconnected');return {ok:true}})
 handle('pause',pause)
 handle('choose-report',async(clear)=>{
   if(!tracker||!watch)return {ok:false,error:'请先选择并恢复项目。'}
   const current=epoch
   let files=[]
   if(!clear){
     const r=await dialog.showOpenDialog(win,{title:'选择本项目内的测试报告',defaultPath:watch.root,filters:[{name:'测试报告',extensions:['xml']}],properties:['openFile','dontAddToRecent']})
     if(r.canceled||current!==epoch)return {cancel:true}
     const rel=path.relative(watch.root,r.filePaths[0])
     if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||!rel.toLowerCase().endsWith('.xml'))return {ok:false,error:'只能读取当前项目内的 XML 报告。'}
     files=[rel]
   }
   const old=watch.reports;watch.reports=files
   try{await tracker.setReports(files)}catch(e){if(current===epoch)watch.reports=old;throw e}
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
   return app.exit(await runCli(process.argv.slice(index+1)))
 }
 if(!app.requestSingleInstanceLock()){app.quit();return}
 app.on('second-instance',show)
 await app.whenReady()
 session.defaultSession.setPermissionRequestHandler((_a,_b,grant)=>grant(false))
 session.defaultSession.setPermissionCheckHandler(()=>false)
 session.defaultSession.on('will-download',e=>e.preventDefault())
 initIPC();loadPreferences()
 Menu.setApplicationMenu(Menu.buildFromTemplate([
  ...(isMac?[{label:title,submenu:[{role:'about',label:'关于'+title},{type:'separator'},{role:'hide',label:'隐藏'},{role:'quit',label:'退出'}]}]:[]),
  {label:'编辑',submenu:[{label:'撤销',role:'undo'},{label:'重做',role:'redo'},{type:'separator'},{label:'剪切',role:'cut'},{label:'复制',role:'copy'},{label:'粘贴',role:'paste'},{label:'全选',role:'selectAll'}]},
  {label:'窗口',submenu:[{label:'最小化',role:'minimize'},{label:'关闭',role:'close'},{role:'quit',label:'退出'}]}
 ]))
 win=new BrowserWindow({title,width:1230,height:855,minWidth:760,minHeight:540,show:false,backgroundColor:code?'#f1f4f9':'#f2f6f4',
  autoHideMenuBar:!isMac,icon:icon(),webPreferences:{preload:path.join(__dirname,'preload.cjs'),sandbox:true,nodeIntegration:false,contextIsolation:true,spellcheck:false,webviewTag:false,devTools:!app.isPackaged}})
 win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
 win.webContents.on('will-navigate',e=>e.preventDefault())
 win.webContents.on('render-process-gone',()=>{drop();app.quit()})
 win.on('close',e=>{if(!quitting&&prefs.background&&tray){e.preventDefault();win.hide()}else drop()})
 win.on('closed',()=>{win=null;app.quit()})
 win.once('ready-to-show',()=>win.show())
 app.on('activate',show)
 await win.loadURL(entry)
}
app.on('before-quit',()=>{quitting=true;drop();activeList?.abort()})
app.on('will-quit',()=>globalShortcut.unregisterAll())
boot().catch(()=>{console.error('桌面程序启动失败，请检查包内资源或权限。');app.exit(1)})

