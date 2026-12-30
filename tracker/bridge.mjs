import { createServer, connect } from 'node:net'
import { lstat, mkdir, unlink } from 'node:fs/promises'

import { hookSources } from './setup.mjs'

export const sources = Object.freeze(['manual',...hookSources])
const maxRequest = 128 * 1024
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

// A single length-limited request and one non-sensitive acknowledgement.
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
      // Client hooks resolve as soon as the validated event is in memory.
      // Manual commands still wait for their evidence checks.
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
    socket.setTimeout(event.source === 'manual' ? 10000 : 1200, () => socket.destroy())
    socket.on('error',() => reject(unavailable()))
    let response = ''
    socket.on('data', chunk => {
      response += chunk
      if (response.length > 64) socket.destroy()
    })
    socket.on('close',() => resolve(response))
  })
}

export function mask(text) {
  if (typeof text !== 'string') return ''
  return text.slice(0,8192)
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*/gi, '［已遮盖］')
    .replace(/(?:口令|密码|密钥|令牌|凭据|password|passwd|api[_-]?key|secret|token|authorization|cookie)["']?\s*[:=：]\s*[^\n]*/gi, '［已遮盖］')
    .replace(/(?:bearer\s+|sk-|gh[pousr]_|github_pat_|AKIA)[\w+\-/.=]{8,}/gi, '［已遮盖］')
    .replace(/https?:\/\/\S+@/gi, '［已遮盖］@').trim()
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
