// 从项目根目录执行 node tests/text-desktop.mjs。
// 使用项目或 Node 运行时里的 Playwright，也可用 PLAYWRIGHT_DIR 指向 playwright 包目录。
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const root = fileURLToPath(new URL('../', import.meta.url))
const expected = pathToFileURL(path.join(root, 'text/index.html')).href
const executablePath = require('electron')
const { _electron: electron } = process.env.PLAYWRIGHT_DIR
  ? require(path.resolve(process.env.PLAYWRIGHT_DIR))
  : require(require.resolve('playwright', {paths:[root, path.dirname(process.execPath)]}))

const source = await readFile(path.join(root, 'desktop/main.cjs'), 'utf8')
assert.match(source, /user-data-dir/, '主进程尚未支持隔离配置，跳过启动以免读取用户偏好。')
const cache = path.join(root, '.cache')
await mkdir(cache, {recursive:true})
assert.equal(await realpath(cache),path.join(await realpath(root),'.cache'),'临时目录不能指向其他位置')
const profile = await mkdtemp(path.join(cache, 'text-smoke-'))

async function verify(app) {
  const first = await app.firstWindow()
  first.setDefaultTimeout(7000)
  await first.waitForURL(expected)
  await first.waitForLoadState('domcontentloaded')
  const issues = []
  first.on('pageerror', error => issues.push(error.name))
  first.on('console', msg => { if (msg.type()==='error') issues.push('渲染错误') })
  first.on('request', request => { if (/^https?:/i.test(request.url())) issues.push('外部请求') })

  const runtime = await app.evaluate(({app, BrowserWindow})=>{
    const windows=BrowserWindow.getAllWindows()
    const {sandbox,nodeIntegration,contextIsolation}=windows[0].webContents.getLastWebPreferences()
    return {profile:app.getPath('userData'),count:windows.length,sandbox,nodeIntegration,contextIsolation}
  })
  assert.equal(await realpath(runtime.profile),await realpath(profile),'需要独立临时配置目录')
  assert.equal(runtime.count,1)
  assert.ok(runtime.sandbox && runtime.contextIsolation && !runtime.nodeIntegration)
  assert.equal(await first.title(),'改稿校对')
  const at=selector=>first.locator(selector)
  await at('#ir-btn').waitFor()
  const config=await first.evaluate(async ()=>{
    const methods=['settings','configure','onSelection','copy','language','cancelModel']
    if (!methods.every(key=>typeof window.desktop?.[key]==='function')) return null
    return window.desktop.settings()
  })
  assert.equal(config?.product,'text')
  assert.equal(config.hotkey,'')
  assert.equal(config.model,'')
  assert.equal(config.background,false)
  for (const id of ['original','draft','instruction']) assert.equal(await at('#'+id).inputValue(),'')
  console.log('改稿校对 · 独立配置、窗口、沙箱与桌面桥接正常')

  await at('#ir-btn').click()
  await at('#ir-modal').waitFor()
  assert.equal(await at('#ir-keys').inputValue(),'')
  assert.equal(await at('#ir-model').inputValue(),'')
  assert.equal(await at('#ir-tray').isChecked(),false)
  // 保存未变更的默认值。快捷键、模型和驻留都保持关闭。
  await at('#ir-modal .ir-primary').click()
  await at('#ir-modal').waitFor({state:'hidden'})
  assert.deepEqual(await first.evaluate(()=>window.desktop.settings()),config)
  const saved=JSON.parse(await readFile(path.join(profile,'preferences.json'),'utf8'))
  assert.equal(saved.hotkey,'')
  assert.equal(saved.model,'')
  console.log('改稿校对 · 设置读取、保存与隔离目录校验通过')

  // 只向本次窗口发送固定样例，覆盖主进程到预加载脚本和页面之间的消息链。
  const send=text=>app.evaluate(({BrowserWindow},value)=>{
    const windows=BrowserWindow.getAllWindows()
    if(windows.length!==1) throw Error('意外的窗口数量')
    windows[0].webContents.send('selection',value)
  },text)
  const original='第一批准备20套教材。\n备用教材另备20套。'
  const revised=original.replaceAll('20套','25套')
  await send(original)
  await first.waitForFunction(s=>document.getElementById('original').value===s,original)
  await send('')
  await at('#feedback').filter({hasText:'手动粘贴'}).waitFor()
  assert.equal(await at('#original').inputValue(),original)
  await at('#instruction').fill('仅把第一段的20套改为25套')
  await send(revised)
  await at('#result').waitFor()
  assert.equal(await at('#originalView').textContent(),original)
  assert.equal(await at('#draftView').textContent(),revised)
  assert.match(await at('#summary').textContent(),/1 处待处理，1 处按要求修改/)
  assert.match(await at('#issues').textContent(),/疑似多改/)
  await at('#restore').click()
  assert.equal(await at('#draftView').textContent(),original.replace('20套','25套'))
  await at('#undo').click()
  assert.equal(await at('#draftView').textContent(),revised)
  await at('#ignore').click()
  assert.match(await at('#pending').textContent(),/待处理 0/)
  await at('#edit').click()
  await at('#draft').fill(revised.replace('另备25套','另备30套'))
  await at('#check').click()
  await at('#result').waitFor()
  assert.match(await at('#issues').textContent(),/30套/)
  assert.equal(await at('#copy').isEnabled(),true)
  await at('#reset').click()
  await at('#confirm').click()
  await at('#editor').waitFor()
  assert.equal(await at('#draftView').textContent(),'')
  for (const id of ['original','draft','instruction']) assert.equal(await at('#'+id).inputValue(),'')
  assert.equal(app.windows().length,1)
  assert.deepEqual(issues,[])
  console.log('改稿校对 · 选区消息、手动回退、恢复撤销、忽略、重检和清空通过')
}

let application
try {
  const env={...process.env}
  delete env.ELECTRON_RUN_AS_NODE
  application=await electron.launch({
    executablePath, cwd:root, env, timeout:20000,
    args:['--user-data-dir='+profile,'--disable-background-networking','--disable-component-update',root,'--product=text']
  })
  await verify(application)
} finally {
  await application?.close()
  await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200})
}
