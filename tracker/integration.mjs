import {
  constants, closeSync, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync,
  mkdirSync, openSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join, isAbsolute } from 'node:path'
import { isDeepStrictEqual as equal } from 'node:util'
import { digest, MiB, projectRoot } from './project.mjs'
import { feedbackSources, hookTemplate, planningTemplate, setup, standardTemplate } from './setup.mjs'

export const paths = Object.freeze({
  codex: '.codex/hooks.json',
  claude: '.claude/settings.local.json',
  qwen: '.qwen/settings.json',
  cursor: '.cursor/hooks.json'
})

class Conflict extends Error {}
const fail = message => { throw new Conflict(message) }
const changed = () => fail('项目或配置已变化，请重新检查后确认。')
const unsafe = () => fail('请检查项目和配置文件，不能使用链接、特殊文件或嵌套仓库。')
const invalid = () => fail('项目配置格式无法安全合并，请先检查配置文件。')
const ambiguous = () => fail('发现重复或改动过的助手命令，请先手动核对，已保留原配置。')
const explain = error => error instanceof Conflict ? error.message : '无法安全访问项目配置，请检查路径和读写权限。'
const object = value => !!value && typeof value === 'object' && !Array.isArray(value)
const stat = path => lstatSync(path, { throwIfNoEntry:false })
const identity = s => s && [s.dev, s.ino, s.birthtimeMs].join(':')
const stamp = s => s && [identity(s), s.ctimeMs, s.mtimeMs, s.mode, s.size, s.nlink].join(':')

function directories(ctx) {
  const {project, dir} = ctx
  const root = stat(project.root)
  if (!root?.isDirectory() || identity(root) !== identity(project.stat) ||
      realpathSync(project.root) !== project.root) unsafe()
  const parent = stat(dir)
  if (parent && (!parent.isDirectory() || parent.dev !== root.dev ||
      realpathSync(dir) !== dir || stat(join(dir,'.git')))) unsafe()
  return identity(parent)
}

// Bound reads even if a writer grows the file. Check the opened descriptor as
// well as both path components, including when a previously absent file appears.
function inspect(ctx) {
  const {project, source, file} = ctx
  const parent = directories(ctx)
  const before = stat(file)
  let bytes
  if (before) {
    if (!parent || !before.isFile() || before.nlink !== 1 || before.dev !== project.stat.dev) unsafe()
    if (before.size > MiB) fail('项目配置超过 1 MB，请手动合并。')
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (stamp(fstatSync(fd)) !== stamp(before) || directories(ctx) !== parent) changed()
      bytes = Buffer.alloc(before.size)
      for (let pos = 0; pos < bytes.length;) {
        const n = readSync(fd, bytes, pos, bytes.length-pos, pos)
        if (!n) changed()
        pos += n
      }
      if (stamp(fstatSync(fd)) !== stamp(before)) changed()
    } finally { closeSync(fd) }
  }
  if (directories(ctx) !== parent || stamp(stat(file)) !== stamp(before)) changed()
  const revision = digest(JSON.stringify([project.worktree, source, parent, stamp(before), bytes && digest(bytes)]))
  return {parent, before, bytes, revision}
}

function parse(bytes) {
  if (!bytes) return {}
  try {
    const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes)
    const data = JSON.parse(text)
    // JSON.parse silently drops duplicate keys and rounds large numbers.
    // Refuse a lossy round-trip, including duplicates written with escapes.
    const keys = str => str.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length
    const compact = JSON.stringify(data)
    if (!object(data) || keys(text) !== keys(compact)) invalid()
    for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
      if (token[0] !== '"' && JSON.stringify(Number(token)) !== token) invalid()
    }
    return data
  } catch { invalid() }
}

function plan(ctx, snapshot, command, previous, removing, sessionStart, planning) {
  const {source, root, project} = ctx
  const data = parse(snapshot.bytes)
  if (sessionStart && source!=='codex' || planning && !sessionStart) invalid()
  const generate = template => JSON.parse(setup(source,root,command,template)).hooks
  const standard = generate(standardTemplate)
  const extended = source==='codex' && generate(hookTemplate)
  const planned = source==='codex' && generate(planningTemplate)
  // Reading an old project never upgrades it. Recognize complete manual
  // installations without taking ownership of any of their commands.
  const installed = target => target && ['UserPromptSubmit','Stop','SessionStart'].every(event =>
    Array.isArray(data.hooks?.[event]) && data.hooks[event].some(item => equal(item,target[event][0])))
  const planningActive = source==='codex' && (planning || previous?.template===planningTemplate || installed(planned))
  const sessions = source==='codex' && (planningActive || sessionStart || previous?.template===hookTemplate || installed(extended))
  const desired = planningActive ? planned : sessions ? extended : standard
  const manual = [standard,generate(true)]
  if (extended) manual.push(extended,planned)
  if (feedbackSources.includes(source)) {
    for (const version of [2,3]) manual.push(generate(version))
  }
  const events = Object.keys(desired)
  if (previous && (previous.source !== source || previous.worktree !== project.worktree ||
      (previous.template !== undefined && ![2,3,standardTemplate,hookTemplate,planningTemplate].includes(previous.template)) ||
      (previous.template===planningTemplate && source!=='codex') ||
      typeof previous.command !== 'string' || !Array.isArray(previous.events) ||
      !Array.isArray(previous.created) || !previous.events.every(e => events.includes(e)) ||
      !previous.created.every(e => previous.events.includes(e)))) changed()
  // A v0.2 receipt owns only the exact v0.2 commands it recorded, even if
  // the application path hasn't changed. Manual entries retain no ownership.
  const old = previous && JSON.parse(setup(source,root,previous.command,previous.template ?? 2)).hooks
  const cursor = source === 'cursor'
  if (cursor && Object.hasOwn(data,'version') && data.version !== 1) invalid()
  const versionMissing = cursor && !Object.hasOwn(data,'version')
  const hooksMissing = !Object.hasOwn(data,'hooks')
  if (hooksMissing) data.hooks = {}
  if (!object(data.hooks)) invalid()

  const added = [], updated = [], owned = [], created = []
  let manualOldHook = false
  // Whole groups are appended independently. Never claim an existing manual
  // entry, or rewrite a group the user has extended with their own commands.
  for (const event of events) {
    const missing = !Object.hasOwn(data.hooks,event)
    const items = missing ? [] : data.hooks[event]
    if (!Array.isArray(items)) invalid()
    const mine = previous?.events.includes(event)
    let match = -1, managed = false
    for (const [i,entry] of items.entries()) {
      if (!object(entry)) invalid()
      const handlers = cursor ? [entry] : entry.hooks
      if (!Array.isArray(handlers) || !handlers.every(object)) invalid()
      for (const handler of handlers) {
        if ((handler.type === 'command' || Object.hasOwn(handler,'command')) &&
            (typeof handler.command !== 'string' || !handler.command.trim())) invalid()
      }
      if (mine && equal(entry,old[event]?.[0])) managed = true
      else if (!manual.some(template => equal(entry,template[event]?.[0]))) {
        if (handlers.some(h => typeof h.command === 'string' &&
            /\bhook\s+--source\b|--bridge\s+hook\b/.test(h.command))) ambiguous()
        continue
      } else if (feedbackSources.includes(source) && !equal(entry,desired[event][0])) {
        if (sessions && !removing) fail('已有手动通知需要调整。请手动核对会话启动、提交与结束通知，原配置已保留。')
        manualOldHook = true
      }
      if (match !== -1) ambiguous()
      match = i
    }
    if (managed) {
      owned.push(event)
      if (removing) {
        items.splice(match,1)
        if (!items.length && previous.created.includes(event)) delete data.hooks[event]
      } else if (!equal(items[match],desired[event][0])) {
        items[match] = desired[event][0]
        updated.push(event)
      }
    } else if (!removing && match === -1) {
      items.push(desired[event][0])
      data.hooks[event] = items
      added.push(event)
    }
    if (missing || (managed && previous.created.includes(event))) created.push(event)
  }
  if (removing) {
    if (!owned.length) return {receipt:null}
    if (previous.hooksCreated && !Object.keys(data.hooks).length) delete data.hooks
    if (cursor && previous.versionAdded && !Object.keys(data.hooks ?? {}).length) delete data.version
    return {receipt:null, output:previous.fileCreated && !Object.keys(data).length ? null : data}
  }
  if (versionMissing) data.version = 1
  const complete = !added.length && !updated.length && !versionMissing
  const state = complete ? 'ready' : added.length === events.length ? 'missing' : 'partial'
  const managed = owned.length > 0
  const message = complete && manualOldHook ? '已保留旧版手动通知。如需回传验收反馈，请手动更新对应命令并在开发工具中重新审核。'
    : complete ? (managed ? '项目配置已就绪。' : '已找到匹配的手动配置，无需重复添加。')
    : planningActive ? '确认后配置 Codex 会话通知，提交需求时最多等候 110 秒，以便先生成验收方案。请重新审核变更项，再开启本地对话。'
    : sessions ? '确认后配置 Codex 会话启动通知，调整提交和结束通知的等待时间。请逐项重新审核后再开启本地对话。'
    : feedbackSources.includes(source) && updated.length && previous.command === command ?
      '确认后更新助手添加的通知，支持回传验收反馈。请在开发工具中重新审核变更项，再新开本地对话。'
    : updated.length ? '助手位置有变化，确认后更新原有命令并补齐缺少的事件。'
    : state === 'partial' ? '已有部分配置，确认后补齐缺少的内容。'
    : snapshot.before ? '确认后追加助手命令，保留已有设置。' : '确认后在当前项目创建配置文件。'
  // If the user replaced the file, stale ownership of an empty file, hooks
  // object or empty event array must not carry over to a fresh installation.
  const receipt = !managed && !added.length ? null : {
    source, worktree:project.worktree, command, template:planningActive?planningTemplate:sessions?hookTemplate:standardTemplate,
    events:events.filter(e=>owned.includes(e)||added.includes(e)),
    created, hooksCreated:hooksMissing || (managed && !!previous.hooksCreated),
    fileCreated:!snapshot.before || (managed && !!previous.fileCreated),
    versionAdded:versionMissing || (managed && !!previous.versionAdded)
  }
  return {receipt, output:complete ? undefined : data, info:{
    state, message, path:paths[source], revision:snapshot.revision, exists:!!snapshot.before,
    events, managed, added, updated, feedbackReady:complete&&!manualOldHook&&feedbackSources.includes(source),
    sessionReady:!!(complete&&sessions&&!manualOldHook),
    planningReady:!!(complete&&planningActive&&!manualOldHook)
  }}
}

// Serialize cooperating writers using an exclusive file in the target directory.
// Stage privately on the same filesystem. Recheck the exact preview immediately
// before the atomic rename (or no-clobber link for a newly created file).
function commit(ctx, snapshot, output) {
  const {file, dir} = ctx
  const text = output && JSON.stringify(output,null,2)+'\n'
  if (text && Buffer.byteLength(text) > MiB) fail('合并后配置超过 1 MB，请手动合并。')
  if (directories(ctx) !== snapshot.parent) changed()
  if (!snapshot.parent) mkdirSync(dir,{mode:0o700})
  const parent = directories(ctx)
  if (!parent || (snapshot.parent && snapshot.parent !== parent)) changed()
  const lock = file+'.intent-review.lock'
  const temp = file+'.'+randomUUID()+'.tmp'
  const fd = openSync(lock,'wx',0o600)
  let staged
  try {
    if (directories(ctx) !== parent) changed()
    if (text) {
      const out = openSync(temp,'wx',0o600)
      try {
        staged = identity(fstatSync(out))
        writeFileSync(out,text)
        if (snapshot.before) fchmodSync(out,snapshot.before.mode & 0o777)
        fsyncSync(out)
      } finally { closeSync(out) }
      if (identity(stat(temp)) !== staged || stat(temp).nlink !== 1) changed()
    }
    const current = inspect(ctx)
    if (current.parent !== parent || (snapshot.parent ? current.revision !== snapshot.revision : current.before)) changed()
    if (!text) unlinkSync(file)
    else if (snapshot.before) renameSync(temp,file)
    else linkSync(temp,file)
  } finally {
    try {
      if (directories(ctx) === parent) {
        if (staged && identity(stat(temp)) === staged) unlinkSync(temp)
        if (identity(stat(lock)) === identity(fstatSync(fd))) unlinkSync(lock)
      }
    } finally { closeSync(fd) }
  }
}

async function run(root,source,command,previous,action,revision,options) {
  try {
    if (!Object.hasOwn(paths,source) || !isAbsolute(root) || typeof command !== 'string') invalid()
    const project = await projectRoot(root)
    const file = join(project.root,paths[source])
    const ctx = {root,source,project,file,dir:dirname(file)}
    const snapshot = inspect(ctx)
    if (action !== 'preview' && revision !== snapshot.revision) changed()
    const result = plan(ctx,snapshot,command,previous,action === 'remove',options?.sessionStart===true,options?.planning===true)
    if (action === 'preview') return result.info
    if (result.output !== undefined) commit(ctx,snapshot,result.output)
    return result.receipt
  } catch (error) {
    const message = explain(error)
    if (action !== 'preview') throw new Error(message)
    return {state:'conflict', path:Object.hasOwn(paths,source)?paths[source]:'', revision:'',
      message, events:[], managed:false, added:[], updated:[], exists:false}
  }
}

export async function preview(root,source,command,previous=null,options) {
  return run(root,source,command,previous,'preview',undefined,options)
}
export async function apply(root,source,command,revision,previous=null,options) {
  return run(root,source,command,previous,'apply',revision,options)
}
export async function remove(root,source,receipt,revision) {
  return run(root,source,receipt?.command,receipt,'remove',revision)
}
