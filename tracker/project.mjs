import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'

export const MiB = 1024 * 1024
export const digest = data => createHash('sha256').update(data).digest('hex')
const skip = /^(?:node_modules|vendor|dist|build|target|coverage|out|__pycache__|venv|cache|logs?|playwright-report|test-results|artifacts?|bower_components|DerivedData|Pods|tmp|temp)$/i
const secret = /(?:password|passwd|credential|private[-_.]?key|api[-_.]?key|secret|token|keystore|id_rsa|id_ed25519|auth[-_.]?key|service[-_.]?account|口令|密码|密钥|凭据)|^(?:auth|key|keys|cookie|cookies|login-data|session|sessions|env)(?:\.|$)|\.(?:key|p12|pfx|crt|pem|cer|der|jks|kdbx)$/i
const source = /(?:\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?|css|s[ac]ss|less|jsonc?|ya?ml|toml|ini|cfg|properties|gradle|groovy|lockfile|java|kt[s]?|scala|pyi?|go|mod|sum|rs|swift|m|mm|[ch](?:pp|xx)?|cs|php|rb|sql|graphql|proto|sh|bash|zsh|ps1|lua|r|dart|exs?|clj|lock|md|mdx|txt)|^(?:Dockerfile|Makefile|Gemfile|pom\.xml|AndroidManifest\.xml))$/i
const deny = () => { throw new Error('文件不在授权范围，或路径包含链接、敏感文件、其他项目。') }
const same = (a, b) => a.ino === b.ino && a.dev === b.dev
const stamp = stat => [stat.dev, stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs, stat.mode].join(':')
const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
// Lexical Java types and their conventional JUnit outputs are not
// credential files. Do not exempt other directories, auth packages, access
// tokens or any other sensitive component of the same path.
function sensitive(p) {
  const parts=p.split('/')
  const lexical=/^(?:Token(?:s|izer|izers|Stream|Reader|Writer|Matcher|Matchers|Parser|Type|Manager)?|(?:Str|String|Regex|CharSequence)Tokenizer)(?:Test|Tests)?$/
  const file=parts.at(-1)
  const java=/(?:^|\/)src\/(?:main|test)\/java\/(?:[\w$]+\/)*[\w$]+\.java$/.test(p)
  const report=/(?:^|\/)(?:target\/surefire-reports|build\/test-results\/test)\/TEST-(?:[\w$]+\.)*[\w$]+\.xml$/.test(p)
  if(java&&lexical.test(file.slice(0,-5)))parts.pop()
  else if(report){
    const type=file.slice(5,-4).split('.')
    if(lexical.test(type.at(-1))){parts.pop();parts.push(...type.slice(0,-1))}
  }
  return parts.some(s=>s.startsWith('.')||secret.test(s))
}
const unsupported = s => /[\\\u0000-\u001f\u007f]/.test(s)
const comparable = p => process.platform === 'win32' ? p.toLowerCase() : p

export async function projectRoot(selected) {
  if (typeof selected !== 'string' || !selected.trim()) deny()
  const original = path.resolve(selected)
  const stat = await lstat(original)
  if (!stat.isDirectory() || stat.isSymbolicLink()) deny()
  const root = await realpath(original)
  if (root === path.parse(root).root || root === homedir() ||
      /^(?:\.git|\.ssh|\.gnupg|\.aws|\.config|\.kube|\.codex|\.cursor|\.claude|\.qwen)$/i.test(path.basename(root)) ||
      !same(stat, await lstat(root))) deny()
  return { root, original, stat, worktree: digest(JSON.stringify([root, stat.dev, stat.ino, stat.birthtimeMs])) }
}

export function relativeName(project, target) {
  if (typeof target !== 'string' || !target || target.length > 4096) deny()
  if (target.split(path.sep).includes('..')) deny()
  const abs = path.resolve(project.original, target)
  let rel = path.relative(project.root, abs)
  if (rel.startsWith('..') || path.isAbsolute(rel)) rel = path.relative(project.original, abs)
  const name = rel.split(path.sep).join('/')
  if (!name || path.isAbsolute(rel) || name.includes(':') || unsupported(name) || sensitive(name) || name.split('/').length > 32) deny()
  return name
}

async function statIfPresent(file) {
  try { return await lstat(file) } catch (err) {
    if (err.code !== 'ENOENT') throw err
    return null
  }
}

// Recheck the parent after opening and compare the descriptor before reading.
// We never resolve a user-supplied link to inspect its target.
async function allowedDirectory(project, dir, metadata = false) {
  const { root, stat } = project
  if (!same(stat, await lstat(root))) deny()
  let cursor = root
  for (const part of path.relative(root, dir).split(path.sep).filter(Boolean)) {
    if (part === '..') deny()
    cursor = path.join(cursor, part)
    const item = await lstat(cursor)
    if (!item.isDirectory() || item.isSymbolicLink() || item.dev !== stat.dev) deny()
    if (!metadata && await statIfPresent(path.join(cursor, '.git'))) deny()
  }
  if (comparable(await realpath(cursor)) !== comparable(cursor)) deny()
}

async function content(project, name, max, guard, metadata = false, cache, budget) {
  const file = path.join(project.root, name)
  const dir = path.dirname(file)
  guard()
  await allowedDirectory(project, dir, metadata)
  const before = await lstat(file)
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.dev !== project.stat.dev) deny()
  if (before.size > max || (budget && (budget.left -= before.size) < 0)) throw new Error('文件超出读取上限。')
  const known = cache?.get(name)
  if (known?.stamp === stamp(before)) return known
  guard()
  const handle = await open(file, flags)
  try {
    const current = await handle.stat()
    if (!same(before, current) || stamp(before) !== stamp(current)) deny()
    await allowedDirectory(project, dir, metadata)
    if (!same(current, await lstat(file))) deny()
    const bytes = Buffer.alloc(current.size)
    let pos = 0
    while (pos < bytes.length) {
      guard()
      const { bytesRead } = await handle.read(bytes, pos, bytes.length - pos, pos)
      if (!bytesRead) deny()
      pos += bytesRead
    }
    if (stamp(current) !== stamp(await handle.stat())) deny()
    guard()
    if (cache) {
      const item = { stamp: stamp(current), hash: digest(bytes),
        blob: createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex') }
      cache.set(name, item)
      return item
    }
    return { bytes, stat: current }
  } finally { await handle.close() }
}

// Read only an already tracked file, with the same directory and link guards.
export async function trackedBytes(project,name,hash,max=2 * MiB) {
  const rel=relativeName(project,name)
  if(!hash||rel!==name||!source.test(path.basename(name)))deny()
  const {bytes}=await content(project,name,max,()=>{})
  if(digest(bytes)!==hash)deny()
  return bytes
}

export async function testEntry(project, target, guard = () => {}) {
  const name = relativeName(project, target)
  if (!/\.(?:[cm]?js|py|java)$/i.test(name)) deny()
  return (await content(project, name, 2 * MiB, guard)).bytes
}

export async function reportFile(project, target, guard = () => {}) {
  const name = relativeName(project, target)
  if (!/\.xml$/i.test(name) || /(?:^|\/)(?:pom|AndroidManifest)\.xml$/i.test(name)) deny()
  const {bytes,stat} = await content(project, name, 2 * MiB, guard)
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml) || !/<testsuites?\b/i.test(xml)) throw new Error('需要不含外部实体的 JUnit XML。')
  return { path: name, hash: digest(bytes), xml, mtimeMs: stat.mtimeMs }
}

// Reading only these fixed files avoids executing Git filters, hooks, or tools
// configured in the checkout. Never follow a linked worktree's gitdir pointer.
async function gitInfo(project, guard, warn) {
  const data = { git: false, branch: '', commit: '', index: null }
  const marker = await statIfPresent(path.join(project.root, '.git'))
  if (!marker || marker.isSymbolicLink()) return data
  data.git = true
  if (!marker.isDirectory()) {
    warn('此工作树的版本资料位于项目外，已按当前目录的文件内容独立追踪。')
    return data
  }
  const read = async (name, max = 4096) => (await content(project, '.git/' + name, max, guard, true)).bytes
  try {
    const head = (await read('HEAD')).toString().trim()
    if (/^ref: refs\/heads\//.test(head)) {
      const ref = head.slice(5)
      if (unsupported(ref) || ref.split('/').some(s => !s || s.startsWith('.'))) deny()
      data.branch = ref.slice(11)
      try { data.commit = (await read(ref)).toString().trim() } catch {
        const packed = (await read('packed-refs', MiB)).toString().split('\n')
        data.commit = packed.find(line => line.endsWith(' ' + ref))?.split(' ')[0] || ''
      }
    } else data.commit = head
  } catch { guard() }
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(data.commit)) data.commit = ''
  if (data.commit.length !== 64) {
    try {
      const bytes = await read('index', 2 * MiB)
      const count = bytes.readUInt32BE(8)
      if (bytes.toString('ascii',0,4) !== 'DIRC' || ![2,3].includes(bytes.readUInt32BE(4)) || count > 20000) deny()
      const entries = new Map()
      let at = 12
      for (let i=0; i<count; i++) {
        const bits = bytes.readUInt16BE(at+60)
        const start = at + ((bits & 0x4000) ? 64 : 62)
        const end = bytes.indexOf(0, start)
        if (end <= start || (bits & 0x3000)) deny()
        const name = bytes.toString('utf8', start, end)
        if (!unsupported(name) && !sensitive(name) && source.test(path.basename(name)) &&
            !name.split('/').some(p => skip.test(p)) && !path.isAbsolute(name)) {
          entries.set(name, bytes.toString('hex', at+40, at+60))
        }
        at += Math.ceil((end + 1 - at) / 8) * 8
      }
      data.index = entries
    } catch { guard() }
  }
  return data
}

export async function scan(project, cache, previous, guard, warn) {
  const files = Object.create(null)
  const changes = []
  const budget = { left: 64 * MiB }
  let visited = 0, complete = true, cutoff = false, skipped = false
  await allowedDirectory(project, project.root)
  const {git,branch,commit,index} = await gitInfo(project,guard,warn)
  async function visit(dir, prefix, depth) {
    guard()
    if (cutoff) return
    if (depth > 24) { complete = false; return }
    if (depth && await statIfPresent(path.join(dir,'.git'))) { skipped = true; return }
    await allowedDirectory(project, dir)
    const stream = await opendir(dir)
    for await (const entry of stream) {
      guard()
      if (cutoff || ++visited > 12000 || budget.left < 0) { cutoff = true; complete = false; break }
      const name = entry.name
      if (name.startsWith('.') || name.includes(':') || unsupported(name) || sensitive(prefix+name)) continue
      if (entry.isSymbolicLink()) { skipped = true; continue }
      const file = prefix + name
      try {
        if (entry.isDirectory()) {
          if (!skip.test(name)) await visit(path.join(dir, name), file + '/', depth+1)
        } else if (entry.isFile() && source.test(name)) {
          const item = await content(project,file,2*MiB,guard,false,cache,budget)
          files[file] = item.hash
          const base = index ?? previous
          const value = index ? item.blob : item.hash
          if (base && base.get(file) !== value) changes.push({path:file,status:base.has(file)?'已修改':'新增'})
        }
      } catch { guard(); complete = false }
    }
  }
  await visit(project.root,'',0)
  for (const name of cache.keys()) if (!Object.hasOwn(files,name)) cache.delete(name)
  if (complete) {
    for (const name of (index ?? previous ?? new Map()).keys()) {
      if (!Object.hasOwn(files,name)) changes.push({path:name,status:'已移除或未纳入'})
    }
  } else warn('部分文件无法安全读取或超出限制，暂不确认整个受测版本。')
  if (skipped) warn('已跳过链接或嵌套项目，这些路径不在授权范围内。')
  const ordered = Object.keys(files).sort().map(name => [name,files[name]])
  const snapshot = digest(JSON.stringify([project.worktree,branch,commit,ordered]))
  changes.sort((a,b) => a.path.localeCompare(b.path))
  return {root:project.root,worktree:project.worktree,git,branch,commit,snapshot,complete,files,changes}
}
