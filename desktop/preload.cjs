const {contextBridge, ipcRenderer: ipc}=require('electron')
const call=channel=>(...args)=>ipc.invoke(channel,...args)
const receive=channel=>fn=>{
  const listener=(_event,payload)=>fn(payload)
  ipc.on(channel,listener)
  return ()=>ipc.removeListener(channel,listener)
}
contextBridge.exposeInMainWorld('desktop',{
  settings:call('settings'), configure:call('configure'), copy:call('copy'), language:call('language'),
  models:call('models'), cancelModel:call('cancel-model'), onSelection:receive('selection'),
  chooseProject:call('choose-project'), chooseReport:call('choose-report'), disconnect:call('disconnect'),
  connections:call('connections'), changeConnection:call('change-connection'),
  scanSource:call('scan-source'), generateSource:call('generate-source'),grantFramework:call('grant-framework'),
  autoControl:call('auto-control'),onAutomatic:receive('automatic'),
  openReview:call('open-review'),closeReview:call('close-review'),onReview:receive('review'),
  reviewHistory:call('review-history'), chooseRunner:call('choose-runner'), runChecks:call('run-checks'),
  stopRunner:call('stop-runner'), sources:call('sources'), refresh:call('refresh'), pause:call('pause'), notify:call('notify'),
  onUpdate:receive('state'), onControl:receive('control'), instructions:call('instructions')
})

