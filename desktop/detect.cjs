'use strict'
const { access, realpath, stat } = require('node:fs/promises')
const { constants } = require('node:fs')
const { homedir } = require('node:os')
const { delimiter, isAbsolute, join } = require('node:path')

// Only an installation hint. Never run commands or read client settings.
async function executable(file, command, self) {
  try {
    const entry = await stat(file)
    if (!entry.isFile() || (self && entry.dev === self.dev && entry.ino === self.ino)) return false
    await access(file, constants.X_OK)
    if (command === 'claude') {
      // The chat app's main executable can also be named Claude on macOS.
      return !/\/Claude\.app\/Contents\/MacOS\/Claude$/i.test(await realpath(file))
    }
    if (command === 'agent') {
      // A generic command called "agent" is not enough to identify Cursor.
      return /\/cursor-agent(?:\/|$)/i.test(await realpath(file))
    }
    return true
  } catch {
    return false
  }
}

async function detect({
  platform = process.platform, root = '/', home = homedir(),
  searchPath = process.env.PATH || '', execPath = process.execPath
} = {}) {
  if (platform !== 'darwin') return { codex: false, claude: false, cursor: false, qwen: false }
  const self = await stat(execPath).catch(() => null)
  const apps = [join(root, 'Applications'), join(home, 'Applications')]
  // Finder may not inherit the shell's PATH. Check only fixed locations.
  const bins = new Set([
    join(root, 'opt/homebrew/bin'), join(root, 'usr/local/bin'),
    ...['.local/bin', '.npm-global/bin', '.volta/bin', '.bun/bin', 'Library/pnpm', '.nvm/current/bin']
      .map(dir => join(home, dir)),
    ...searchPath.split(delimiter).filter(isAbsolute)
  ])
  async function found(commands, bundles = []) {
    for (const dir of apps) {
      for (const file of bundles) {
        if (await executable(join(dir, file), null, self)) return true
      }
    }
    for (const dir of bins) {
      for (const command of commands) {
        if (await executable(join(dir, command), command, self)) return true
      }
    }
    return false
  }
  const [codex, claude, cursor, qwen] = await Promise.all([
    found(['codex'], ['Codex.app/Contents/MacOS/Codex', 'Codex.app/Contents/Resources/codex']),
    found(['claude']),
    found(['cursor', 'cursor-agent', 'agent'], [
      'Cursor.app/Contents/MacOS/Cursor', 'Cursor.app/Contents/MacOS/Electron',
      'Cursor.app/Contents/Resources/app/bin/cursor'
    ]),
    found(['qwen', 'qwen-code'])
  ])
  return { codex, claude, cursor, qwen }
}

module.exports = { detect }
