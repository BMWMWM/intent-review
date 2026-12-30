// The native picker and consent dialog own the authorization. A plan is valid
// only by object identity in this process. This runs trusted local code with the
// user's privileges, including any dependencies the selected script imports.
import { execFile, spawn } from 'node:child_process'
import { closeSync, writeSync } from 'node:fs'
import Module from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { digest, projectRoot, relativeName, reportFile, scan, testEntry } from '../tracker/project.mjs'
import { launchSource, runtimeFor, runtimeUnchanged } from './runtime.mjs'

const plans = new WeakMap()
const active = new Set()
const windows = process.platform === 'win32'
class RunnerError extends Error {}
const fail = message => { throw new RunnerError(message) }
const changed = () => fail('项目或测试脚本已变化，请重新选择并授权。')
const unsafe = () => fail('请选择项目内的普通测试脚本和报告，不能使用链接、嵌套项目或敏感文件。')
const stamp = report => report && [report.hash,report.mtimeMs].join(':')

async function baseline(project, name, guard) {
  try { return stamp(await reportFile(project,name,guard)) }
  catch (err) {
    guard()
    if (err.code === 'ENOENT') return null
    fail('报告路径不可用，请选择项目内的普通测试报告或尚未创建的报告路径。')
  }
}

export async function prepare(root, entryPath, reportPath) {
  try {
    if (typeof root !== 'string' || !path.isAbsolute(root) || /^[/\\]{2}/.test(root)) unsafe()
    const project = await projectRoot(root)
    const entry = relativeName(project,entryPath)
    const name = relativeName(project,reportPath)
    const hash = digest(await testEntry(project,entry))
    await baseline(project,name,()=>{})
    const runtime = await runtimeFor(project.root,entry,name)
    if (!runtime) {
      const name = /\.py$/i.test(entry)?'Python 3':'JDK 11 或更高版本'
      const err = new RunnerError('未在受支持的本机安装目录找到 '+name+'，请检查安装后重试。')
      err.code = 'RUNTIME_UNAVAILABLE'
      throw err
    }
    const plan = Object.freeze({root:project.root,worktree:project.worktree,entry,reportPath:name,hash,
      runtimeLabel:runtime.label,runtimePath:runtime.file})
    plans.set(plan,{project,runtime})
    return plan
  } catch (err) {
    if (err instanceof RunnerError) throw err
    unsafe()
  }
}

// Recheck immediately inside the Node child, including changes made during
// process startup. Electron's synchronous loader hook serves the checked bytes
// as the real main module, preserving relative imports, argv and require.main.
async function preload() {
  const {worktree,hash,reportPath,previous} = JSON.parse(process.env.INTENT_REVIEW_RUN)
  delete process.env.INTENT_REVIEW_RUN
  process.execArgv.splice(0,2)
  const project = await projectRoot(process.cwd())
  if (project.worktree !== worktree || await baseline(project,reportPath,()=>{}) !== previous) changed()
  const entry = process.argv[1]
  const bytes = await testEntry(project,entry)
  if (digest(bytes) !== hash) changed()
  // Do not attribute another writer's XML to a child that failed preflight.
  // Use a separate one-byte pipe so no project output is ever collected.
  const ready = () => { writeSync(3,'1'); closeSync(3) }
  if (Module.registerHooks) {
    const hook = Module.registerHooks({load(url,context,next) {
      if (url !== pathToFileURL(entry).href) changed()
      hook.deregister()
      // Untyped .js files can require Node's syntax detection.
      const format = context.format || next(url,context).format
      ready()
      return {format,source:bytes,shortCircuit:true}
    }})
  } else ready()
}
if (process.execArgv[0] === '--import' && process.execArgv[1] === import.meta.url && process.env.INTENT_REVIEW_RUN) {
  await preload()
}

function terminate(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
  if (windows) {
    const command = path.join(process.env.SystemRoot || 'C:\\Windows','System32','taskkill.exe')
    execFile(command,['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:3000,env:{NODE_V8_COVERAGE:''}},
      err => { if (err) child.kill('SIGKILL') })
  } else {
    try { process.kill(-child.pid,'SIGKILL') } catch { child.kill('SIGKILL') }
  }
}

function execute(plan, previous, signal, bytes) {
  const {runtime,project} = plans.get(plan)
  const file = path.join(plan.root,plan.entry)
  if (runtime.kind!=='node') {
    return launchSource(runtime,file,bytes,async options=>{
      signal.throwIfAborted()
      if (await baseline(project,plan.reportPath,()=>signal.throwIfAborted())!==previous) {
        fail('准备运行时报告已变化，请重新核对。')
      }
      if (!await runtimeUnchanged(runtime)) {
        plans.delete(plan)
        fail('本机运行环境已变化，请重新授权。')
      }
      signal.throwIfAborted()
      return start(plan,signal,options)
    })
  }
  // Never inherit NODE_OPTIONS, user PATH, credentials or coverage output.
  const env = {ELECTRON_RUN_AS_NODE:'1',NODE_V8_COVERAGE:''}
  const args = ['--',file]
  const verify = process.versions.electron || process.allowedNodeEnvironmentFlags.has('--import')
  if (verify) {
    const {worktree,hash,reportPath} = plan
    env.INTENT_REVIEW_RUN = JSON.stringify({worktree,hash,reportPath,previous})
    args.unshift('--import',import.meta.url)
  }
  return start(plan,signal,{args,env,verify})
}

function start(plan,signal,{args,env,verify,input}) {
  const stdio = [input?'pipe':'ignore','ignore','ignore']
  if (verify) stdio.push('pipe')
  return new Promise((resolve,reject)=>{
    const child = spawn(plan.runtimePath,args,{
      cwd:plan.root,env,stdio,shell:false,windowsHide:true,detached:!windows
    })
    let ready = !verify
    child.stdio[3]?.once('data',chunk=>{ready = chunk.toString() === '1'})
    const cancel = () => terminate(child)
    signal.addEventListener('abort',cancel,{once:true})
    let inputFailed = false
    if (input) {
      child.stdin.on('error',()=>{inputFailed=true;cancel()})
      child.stdin.end(input)
    }
    child.once('error',()=>{
      signal.removeEventListener('abort',cancel)
      reject(new RunnerError('无法启动本机测试，请检查运行环境。'))
    })
    child.once('close',code=>{
      signal.removeEventListener('abort',cancel)
      if ((!ready || inputFailed) && !signal.aborted) {
        plans.delete(plan)
        return reject(new RunnerError('启动时未能核对项目、脚本或报告，请重新选择并授权。'))
      }
      resolve(code)
    })
  })
}

export async function run(plan,{signal,timeoutMs=120000}={}) {
  const context = plans.get(plan)
  if (!context) changed()
  const {project,runtime} = context
  const {worktree,entry,hash,reportPath} = plan
  if (active.has(worktree)) fail('该项目已有测试正在运行。')
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000) fail('测试超时时间无效。')
  const control = new AbortController()
  const cancel = () => { plans.delete(plan); control.abort() }
  const guard = () => {
    if (signal?.aborted) fail('已取消本次测试。')
    if (control.signal.aborted) fail('测试超时，已停止本次运行。')
  }
  const snapshot = () => scan(project,new Map(),null,guard,()=>{})
  const checkEntry = async () => {
    try {
      const current = await projectRoot(project.original)
      if (current.worktree !== worktree || !await runtimeUnchanged(runtime)) changed()
      const bytes = await testEntry(project,entry,guard)
      if (digest(bytes) !== hash) changed()
      return bytes
    } catch {
      guard()
      plans.delete(plan)
      changed()
    }
  }
  guard()
  active.add(worktree)
  const timer = setTimeout(cancel,timeoutMs)
  signal?.addEventListener('abort',cancel,{once:true})
  try {
    await checkEntry()
    const before = await snapshot()
    if (!before.complete || before.files[entry] !== hash) fail('未能完整核对项目和测试入口，本次没有运行。')
    const previous = await baseline(project,reportPath,guard)
    const bytes = await checkEntry()
    guard()
    const start = Date.now()
    const exitCode = await execute(plan,previous,control.signal,bytes)
    guard()
    const end = Date.now()
    let report = null
    try { report = await reportFile(project,reportPath,guard) } catch { guard() }
    if (stamp(report) === previous || report?.mtimeMs < start-1 || report?.mtimeMs > end+1) report = null
    const after = await snapshot()
    await checkEntry()
    guard()
    const confirmedVersion = !!report && after.complete && before.snapshot === after.snapshot
    const error = !report ? '未生成或更新有效的测试报告，请检查脚本和报告路径。'
      : !confirmedVersion ? '运行期间项目有变化或读取不完整，请重新测试。'
      : exitCode !== 0 ? '测试进程未正常通过，请核对用例和本机运行结果。' : ''
    return {
      ok:!error,error,exitCode,report,worktree,confirmedVersion,complete:confirmedVersion,
      snapshot:before.snapshot,files:before.files,startedAt:new Date(start).toISOString(),at:new Date(end).toISOString()
    }
  } catch (err) {
    guard()
    if (err instanceof RunnerError) throw err
    fail('无法安全核对项目和测试文件，请重新选择并授权。')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort',cancel)
    active.delete(worktree)
  }
}
