const { execFile } = require('node:child_process')
const fsSync = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')
const { promisify } = require('node:util')
const { matchesWorkspace } = require('./providers/signal')

const execFileAsync = promisify(execFile)

function parseLsappinfoOutput(output) {
  if (!output || typeof output !== 'string') return null
  const nameMatch = /^"([^"]+)"/m.exec(output.trim())
  const bundleMatch = /bundleID="([^"]+)"/.exec(output)
  const pidMatch = /\bpid\s*=\s*(\d+)/.exec(output)
  const name = nameMatch ? nameMatch[1] : ''
  const bundleId = bundleMatch && bundleMatch[1] !== '[ NULL ]' ? bundleMatch[1] : ''
  const pid = pidMatch ? Number(pidMatch[1]) : null
  if (!name && !bundleId && !pid) return null
  return { name, bundleId, pid }
}

async function getFrontmostApp(execFn = execFileAsync) {
  if (process.platform !== 'darwin') return null
  try {
    const { stdout: asnRaw } = await execFn('/usr/bin/lsappinfo', ['front'], { timeout: 1000 })
    const asn = String(asnRaw || '').trim()
    if (!asn) return null
    const { stdout: infoRaw } = await execFn(
      '/usr/bin/lsappinfo',
      ['info', '-only', 'name,bundleid,pid', asn],
      { timeout: 1000 }
    )
    return parseLsappinfoOutput(infoRaw)
  } catch {
    return null
  }
}

function isAppMatch(frontmostApp, target) {
  if (!frontmostApp) return false
  const name = String(frontmostApp.name || '')
  const bundleId = String(frontmostApp.bundleId || '').toLowerCase()

  if (target === 'chatgpt') {
    return bundleId === 'com.openai.chat' || /\bchatgpt\b/i.test(name)
  }
  if (target === 'codex' || target === 'codex-app') {
    return bundleId === 'com.openai.codex' || /^codex$/i.test(name.trim())
  }
  if (target === 'kiro') {
    return bundleId === 'dev.kiro.desktop' || /\bkiro\b/i.test(name)
  }
  if (target === 'antigravity') {
    return bundleId.includes('antigravity') || /\bantigravity\b/i.test(name)
  }
  if (target === 'cursor') {
    return bundleId.includes('todesktop') || bundleId.includes('cursor') || /\bcursor\b/i.test(name)
  }
  if (target === 'vscode') {
    return (
      bundleId === 'com.microsoft.vscode' ||
      bundleId === 'com.microsoft.vscodeinsiders' ||
      /\bvisual studio code\b|^code$/i.test(name.trim())
    )
  }
  return false
}

function isPidAlive(pid) {
  if (!pid || typeof pid !== 'number') return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err.code === 'EPERM'
  }
}

async function writeWindowFocusState(windowsDir, state) {
  if (!windowsDir || !state?.pid) return
  await fs.mkdir(windowsDir, { recursive: true })
  const filePath = path.join(windowsDir, `${state.pid}.json`)
  const tmpPath = path.join(windowsDir, `${state.pid}.${Date.now()}.tmp`)
  const payload = {
    pid: state.pid,
    focused: Boolean(state.focused),
    workspacePaths: Array.isArray(state.workspacePaths) ? state.workspacePaths : [],
    updatedAt: Date.now()
  }
  await fs.writeFile(tmpPath, JSON.stringify(payload) + '\n', 'utf8')
  await fs.rename(tmpPath, filePath)
}

async function removeWindowFocusState(windowsDir, pid) {
  if (!windowsDir || !pid) return
  await fs.rm(path.join(windowsDir, `${pid}.json`), { force: true }).catch(() => {})
}

async function isAnyMatchingWindowFocused(windowsDir, event, excludePid = process.pid) {
  if (!windowsDir || !fsSync.existsSync(windowsDir)) return false
  const entries = await fs.readdir(windowsDir).catch(() => [])
  const maxAgeMs = 12 * 60 * 60 * 1000
  const now = Date.now()

  for (const file of entries) {
    if (!file.endsWith('.json')) continue
    const full = path.join(windowsDir, file)
    try {
      const parsed = JSON.parse(await fs.readFile(full, 'utf8'))
      if (!parsed || parsed.pid === excludePid) continue
      if (!isPidAlive(parsed.pid) || (parsed.updatedAt && now - parsed.updatedAt > maxAgeMs)) {
        await fs.rm(full, { force: true }).catch(() => {})
        continue
      }
      if (parsed.focused && matchesWorkspace(event || {}, parsed.workspacePaths)) {
        return true
      }
    } catch {
      // Ignore malformed or concurrently removed focus file
    }
  }
  return false
}

async function shouldNotify(options = {}) {
  const {
    notifyOnlyWhenUnfocused = false,
    source = '',
    event = {},
    isIdeFocused = false,
    workspacePaths = [],
    windowsDir = '',
    pid = process.pid,
    frontmostApp,
    getFrontmostAppFn = getFrontmostApp
  } = options

  if (!notifyOnlyWhenUnfocused) {
    return { notify: true, reason: 'focus filter disabled' }
  }

  const effectiveSource = String(event?.source || source || '').toLowerCase()

  if (effectiveSource === 'chatgpt') {
    const activeApp = frontmostApp !== undefined ? frontmostApp : await getFrontmostAppFn()
    if (isAppMatch(activeApp, 'chatgpt')) {
      return { notify: false, reason: 'ChatGPT Desktop is focused' }
    }
    return { notify: true, reason: 'ChatGPT Desktop is not focused' }
  }

  if (effectiveSource === 'codex' || effectiveSource === 'codex-app') {
    const activeApp = frontmostApp !== undefined ? frontmostApp : await getFrontmostAppFn()
    if (isAppMatch(activeApp, 'codex')) {
      return { notify: false, reason: 'Codex Desktop is focused' }
    }
    const hasWorkspaceContext = Boolean(event?.cwd || (Array.isArray(event?.workspacePaths) && event.workspacePaths.length))
    if (hasWorkspaceContext) {
      if (isIdeFocused && matchesWorkspace(event, workspacePaths)) {
        return { notify: false, reason: 'Codex workspace IDE window is focused' }
      }
      if (windowsDir && (await isAnyMatchingWindowFocused(windowsDir, event, pid))) {
        return { notify: false, reason: 'Another Codex workspace IDE window is focused' }
      }
    }
    return { notify: true, reason: 'Codex is not focused' }
  }

  if (effectiveSource === 'cursor') {
    const activeApp = frontmostApp !== undefined ? frontmostApp : await getFrontmostAppFn()
    if (isAppMatch(activeApp, 'cursor') && (isIdeFocused || !workspacePaths.length)) {
      return { notify: false, reason: 'Cursor is focused' }
    }
  }

  if (isIdeFocused) {
    return { notify: false, reason: 'IDE window is focused' }
  }

  if (windowsDir && (await isAnyMatchingWindowFocused(windowsDir, event || {}, pid))) {
    return { notify: false, reason: 'Matching IDE window is focused' }
  }

  return { notify: true, reason: 'window is not focused' }
}

module.exports = {
  parseLsappinfoOutput,
  getFrontmostApp,
  isAppMatch,
  writeWindowFocusState,
  removeWindowFocusState,
  isAnyMatchingWindowFocused,
  shouldNotify
}
