import { createServer, connect } from 'node:net'
import { createHash } from 'node:crypto'
import { lstat, mkdir, unlink } from 'node:fs/promises'

import { feedbackSources, hookSources } from './setup.mjs'

export const sources = Object.freeze(['manual',...hookSources])
const maxRequest = 128 * 1024
// Cold-start Codex hooks need time to attach to the restored project. End the
// callback before the socket and the socket before the CLI. v4 command hooks
// still have their own shorter timeout in the client.
export function feedbackLimits(source,type,probe=false) {
  if (!feedbackSources.includes(source)) return
  if (source === 'codex' && (type === 'origin' || type === 'compare')) return {callback:2400,socket:2600,client:2900}
  if (source === 'codex' && type === 'prepare') return probe ?
    {callback:7000,socket:11500,client:12000} : {callback:82000,socket:83000,client:84000}
  if (source === 'codex' && type === 'bind') return {callback:5000,socket:5400,client:5800}
  if (type === 'stop') return source === 'codex' ?
    {callback:311000,socket:315000,client:320000} : {callback:139000,socket:140000,client:145000}
  if (source === 'codex' && type === 'prompt') return {callback:90000,socket:92000,client:94000}
  if (source === 'codex' && type === 'session') {
    return {callback:8500,socket:9000,client:9500}
  }
  if (type === 'prompt') return {callback:2400,socket:2600,client:2900}
}
const maxReply = 8192
// Neither a native callback nor a local socket can supply arbitrary hook
// controls. Construct a new object with only the fields for this exact event.
export function feedbackJSON(type,value) {
  const exact = (obj,keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
    keys.every(key => Object.hasOwn(obj,key)) && Object.keys(obj).length === keys.length
  const valid = text => typeof text === 'string' && text.length <= 1500 && mask(text) === text &&
    /\p{Script=Han}/u.test(text) &&
    /^[\p{Script=Han}a-zA-Z0-9 \n，。！？、：；（）《》【】「」“”‘’·…—～,.!?:;()\[\]_'"+=#%\/-]+$/u.test(text) &&
    !/(?:^|[^\p{L}\p{N}_-])\/|\.\.\/|:\/|\b(?:bash|sh|zsh|cmd|powershell|curl|wget)\s/iu.test(text)
  if ((type === 'prompt'||type === 'session') && exact(value,['hookSpecificOutput'])) {
    const hookEventName = type === 'session' ? 'SessionStart' : 'UserPromptSubmit'
    const out = value.hookSpecificOutput
    if (exact(out,['hookEventName','additionalContext']) && out.hookEventName === hookEventName &&
        valid(out.additionalContext)) {
      return JSON.stringify({hookSpecificOutput:{hookEventName,additionalContext:out.additionalContext}})
    }
  }
  if (type === 'stop' && exact(value,['decision','reason']) && value.decision === 'block' && valid(value.reason)) {
    return JSON.stringify({decision:'block',reason:value.reason})
  }
  return '{}'
}
const unavailable = () => new Error('请先打开对应项目并启用此来源。')
async function address(project, create) {
  if (!process.getuid) throw unavailable()
  const uid = process.getuid()
  const dir = '/tmp/intent-review-' + uid
  if (create) await mkdir(dir, {mode:0o700}).catch(err => { if (err.code !== 'EEXIST') throw err })
  const folder = await lstat(dir)
  if (folder.uid !== uid || !folder.isDirectory() || (folder.mode & 0o077)) throw unavailable()
  return dir + '/' + project.worktree.slice(0,40) + '.sock'
}

// A single length-limited request and one bounded acknowledgement or reply.
// Application and CLI communicate only through a per-user Unix socket.
export async function listen(project, isAllowed, receive) {
  const file = await address(project,true)
  const sockets = new Set()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.setTimeout(10000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    let bytes = 0, done = false
    const chunks = []
    socket.on('data', chunk => {
      if (done || (bytes += chunk.length) > maxRequest) return socket.destroy()
      chunks.push(chunk)
      if (chunk.indexOf(10) === -1) return
      done = true
      let data
      try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return socket.destroy() }
      if (data?.worktree !== project.worktree || !isAllowed(data.source)) return socket.end('off')
      if (data.type === 'available') return socket.end('ready')
      // Only the two synchronous clients can wait for a native response.
      const limits = feedbackLimits(data.source,data.type,data.probe)
      if (limits) socket.setTimeout(limits.socket)
      receive(data).then(ok => socket.end(ok), () => socket.end('invalid'))
    })
  })
  server.maxConnections = 12
  const start = () => new Promise((resolve, reject) => {
    const fail = err => reject(err)
    server.once('error',fail)
    server.listen(file, () => { server.off('error',fail); resolve() })
  })
  try { await start() } catch (err) {
    if (err.code !== 'EADDRINUSE') throw err
    const info = await lstat(file)
    if (!info.isSocket() || info.uid !== process.getuid()) throw unavailable()
    const stale = await new Promise(resolve => {
      const probe = connect(file).setTimeout(200)
      probe.on('error',e => resolve(e.code === 'ECONNREFUSED'))
      for (const type of ['connect','timeout']) probe.once(type,() => { probe.destroy(); resolve(false) })
    })
    if (!stale || (await lstat(file)).ino !== info.ino) throw unavailable()
    await unlink(file)
    await start()
  }
  server.on('error',() => server.close())
  server.unref()
  return () => {
    server.close()
    for (const socket of sockets) socket.destroy()
  }
}

export async function send(project, event) {
  const file = await address(project,false)
  const info = await lstat(file)
  if (info.uid !== process.getuid() || !info.isSocket()) throw unavailable()
  const data = JSON.stringify({...event,worktree:project.worktree}) + '\n'
  if (Buffer.byteLength(data) > maxRequest) throw unavailable()
  return new Promise((resolve,reject) => {
    const socket = connect(file,() => socket.write(data))
    const feedback = feedbackLimits(event.source,event.type,event.probe)
    const timeout = feedback?.client ?? (event.source === 'manual' ? 10000 : 1200)
    socket.setTimeout(timeout, () => socket.destroy())
    socket.on('error',err => {
      const failure = unavailable()
      if (err.code === 'ENOENT' || err.code === 'ECONNREFUSED') failure.code = err.code
      reject(failure)
    })
    let response = ''
    socket.setEncoding('utf8')
    socket.on('data', chunk => {
      response += chunk
      if (Buffer.byteLength(response) > (feedback ? maxReply : 64)) {
        response = ''
        socket.destroy()
      }
    })
    socket.on('close',() => resolve(response))
  })
}

export const validTicket = value => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)

export function mask(text) {
  if (typeof text !== 'string') return ''
  return text.slice(0,8192)
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*/gi, '［已遮盖］')
    .replace(/(?:口令|密码|密钥|令牌|凭据|password|passwd|api[_-]?key|secret|token|authorization|cookie)["']?\s*[:=：]\s*[^\n]*/gi, '［已遮盖］')
    .replace(/(?:bearer\s+|sk-|gh[pousr]_|github_pat_|AKIA)[\w+\-/.=]{8,}/gi, '［已遮盖］')
    .replace(/https?:\/\/\S+@/gi, '［已遮盖］@').trim()
}

// Digest-only comparison for a sender and an independently obtained quote.
// The frame commits to the transport, project and exact turn. This is a
// content comparison, not authentication of the party using the local socket.
export function comparisonDigest(worktree,sessionId,taskId,text) {
  if (![worktree,sessionId,taskId].every(v=>typeof v === 'string' && v.length > 0 && v.length <= 128) ||
      typeof text !== 'string' || !text.isWellFormed()) throw unavailable()
  const frame = ['intent-review.compare.v1','codex',worktree,sessionId,taskId,text.replace(/\r\n/g,'\n').trim()]
  return createHash('sha256').update(JSON.stringify(frame),'utf8').digest('hex')
}

// A sender receipt is only a comparison input. Validate twice, including
// untrusted local socket clients. Never truncate or repair the submitted text.
export function validOrigin(text) {
  if (typeof text !== 'string' || !text.trim() || text.length >= 4200 ||
      !text.isWellFormed() || Buffer.byteLength(text) > 16*1024 ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cf}\u2028\u2029]|\r(?!\n)/u.test(text)) return false
  const cleaned = text.normalize('NFKC')
  for (const value of [text,cleaned]) {
    if (mask(value) !== value.trim() || /[［\[]已遮盖[］\]]|-----BEGIN |\b(?:password|passwd|secret|token|credentials?|api[_ -]?key|bearer|authorization|cookie|private[_ -]?key)\b|密码|密钥|令牌|口令|凭据/iu.test(value)) return false
    if (/【\s*(?:验收|需求|提交|本轮)|(?:^|\n)\s*(?:验收用例\s|已更新业务实现，尚缺对应断言|(?:system|developer|assistant|tool|user|系统指令|开发者指令)\s*[:：])|<\/?(?:system|developer|assistant|tool|user)(?:\s|>)|<\||\|>|\x60{3}|~{3}/iu.test(value)) return false
    if (/(?:^|[^a-z0-9_.-])(?:~?\/|\\)|\b[a-z]:[\\/]|\bfile:|\.\.[\\/]/iu.test(value)) return false
  }
  return true
}

// Only a single, explicit block outside Markdown fences can supply candidates.
// Preserve the ordinary stop even when a block is malformed or too large for
// the review editor. These strings never become control fields or evidence.
export function codexStop(message) {
  const stop = {text:mask(message)}
  if (typeof message !== 'string' || !message.includes('【验收要求】')) return stop
  let fence = '', opened = false, closed = false
  const rows = []
  for (const raw of message.split(/\r?\n/)) {
    const line = raw.trim()
    if (fence) {
      if (line.startsWith(fence) && /^(?:`+|~+)$/.test(line)) fence = ''
      continue
    }
    const code = line.match(/^(`{3,}|~{3,})/)
    if (code) {
      if (opened && !closed) return stop
      fence = code[1]
      continue
    }
    if (line === '【验收要求】') {
      if (opened) return stop
      opened = true
    } else if (line === '【验收结束】') {
      if (!opened || closed || !rows.length) return stop
      closed = true
    } else if (opened && !closed) {
      if (!line || rows.length >= 12 || line.length > 420 ||
          /[\p{Cc}\u2028\u2029]|【验收(?:要求|结束)】/u.test(line) ||
          /^(?:#!|[$>]\s|[\[{]|(?:bash|sh|zsh|node|npm|npx|python\d*|pwsh|powershell)\s)|<\/?(?:script|pre|code)\b/i.test(line)) return stop
      rows.push(line)
    }
  }
  const block = rows.join('\n')
  if (!closed || block.length > 4200 || /-----BEGIN /i.test(message)) return stop
  const proposed = mask(block)
  if (!proposed) return stop
  // For a long answer keep the explicit excerpt instead of truncating through
  // a marker. The receiving side can then validate the same complete block.
  if (message.length > 8192) stop.text = '【验收要求】\n'+proposed+'\n【验收结束】'
  return {...stop,proposed}
}
