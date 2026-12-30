import test from 'node:test'
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import detector from '../desktop/detect.cjs'

const none = { codex: false, claude: false, cursor: false, qwen: false }
const all = { codex: true, claude: true, cursor: true, qwen: true }
const posix = { skip: process.platform === 'win32' }

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'intent-detect-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const marker = join(root, 'unexpected-execution')
  const options = { root, platform: 'darwin', home: join(root, 'user'), searchPath: '' }
  async function file(name, mode = 0o755) {
    const path = join(root, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `#!/bin/sh\ntouch "${marker}"\n`, { mode })
    return path
  }
  options.execPath = await file('Review.app/Contents/MacOS/Review')
  return { file, options, marker, detect: () => detector.detect(options) }
}

test('访达启动时识别系统和个人目录的应用，以及常见安装目录的命令', posix, async t => {
  const { file, detect, marker } = await fixture(t)
  assert.deepEqual(await detect(), none)
  await file('Applications/Codex.app/Contents/MacOS/Codex')
  await file('user/Applications/Cursor.app/Contents/MacOS/Cursor')
  await file('user/.local/bin/claude')
  await file('opt/homebrew/bin/qwen')
  assert.deepEqual(await detect(), all)
  await assert.rejects(access(marker), { code: 'ENOENT' })
})

test('支持带空格的命令目录、符号链接和 Cursor Agent，卸载后重新检测', posix, async t => {
  const { file, options, detect, marker } = await fixture(t)
  const bin = join(options.root, 'my bin')
  options.searchPath = `:${bin}:.`
  await file('my bin/codex')
  await file('my bin/cursor-agent')
  await file('my bin/qwen-code')
  await symlink(await file('versions/claude'), join(bin, 'claude'))
  assert.deepEqual(await detect(), all)
  await rm(bin, { recursive: true })
  assert.deepEqual(await detect(), none)
  await assert.rejects(access(marker), { code: 'ENOENT' })
})

test('忽略聊天应用、无关命令、目录、不可执行文件、失效链接及助手自身', posix, async t => {
  const { file, options, detect } = await fixture(t)
  const chat = await file('Applications/Claude.app/Contents/MacOS/Claude')
  await file('usr/local/bin/agent')
  await file('usr/local/bin/qwen', 0o644)
  await file('user/project/codex')
  await mkdir(join(options.root, 'usr/local/bin/cursor'))
  await symlink(chat, join(options.root, 'usr/local/bin/claude'))
  await symlink(options.execPath, join(options.root, 'usr/local/bin/codex'))
  await symlink('missing', join(options.root, 'usr/local/bin/cursor-agent'))
  assert.deepEqual(await detect(), none)
})

test('仅在通用命令明确指向 Cursor Agent 时识别', posix, async t => {
  const { file, options, detect } = await fixture(t)
  const target = await file('user/.local/share/cursor-agent/versions/1/agent')
  await mkdir(join(options.home, '.local/bin'))
  await symlink(target, join(options.home, '.local/bin/agent'))
  assert.deepEqual(await detect(), { ...none, cursor: true })
})

test('其他平台不返回 Mac 工具提示', async t => {
  const { file, options, detect } = await fixture(t)
  options.platform = 'win32'
  await file('Applications/Codex.app/Contents/MacOS/Codex')
  assert.deepEqual(await detect(), none)
})
