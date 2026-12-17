const fsSync = require('node:fs')
const fs = require('node:fs/promises')
const path = require('node:path')
const monitor = require('../monitor')

function isPathInsideOrEqual(target, parent) {
  if (!target || !parent) return false
  const resolvedTarget = path.resolve(target)
  const resolvedParent = path.resolve(parent)
  if (resolvedTarget === resolvedParent) return true
  const rel = path.relative(resolvedParent, resolvedTarget)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function matchesWorkspace(event, workspacePaths) {
  if (event?.global === true || event?.source === 'chatgpt') return true
  if (!Array.isArray(workspacePaths) || workspacePaths.length === 0) return true
  const candidates = []
  if (event.cwd) candidates.push(event.cwd)
  if (Array.isArray(event.workspacePaths)) candidates.push(...event.workspacePaths)
  if (candidates.length === 0) return true
  return candidates.some(candidate =>
    workspacePaths.some(ws => isPathInsideOrEqual(candidate, ws) || isPathInsideOrEqual(ws, candidate))
  )
}

async function claimEventLock(dedupeDir, eventId) {
  if (!eventId) return true
  const safeId = String(eventId).replace(/[^a-zA-Z0-9._-]/g, '_')
  const lockPath = path.join(dedupeDir, `${safeId}.lock`)
  try {
    await fs.mkdir(dedupeDir, { recursive: true })
    const handle = await fs.open(lockPath, 'wx')
    await handle.close()
    // Opportunistic cleanup of locks older than 30 seconds
    fs.readdir(dedupeDir).then(async files => {
      const cutoff = Date.now() - 30000
      for (const file of files) {
        if (!file.endsWith('.lock')) continue
        const full = path.join(dedupeDir, file)
        const stat = await fs.stat(full).catch(() => null)
        if (stat && stat.mtimeMs < cutoff) {
          await fs.unlink(full).catch(() => {})
        }
      }
    }).catch(() => {})
    return true
  } catch (err) {
    if (err.code === 'EEXIST') return false
    return true
  }
}

function createSignalListener(ctx, notify, options = {}) {
  const eventsFile = path.join(ctx.dataDir, 'events.log')
  const dedupeDir = path.join(ctx.dataDir, 'dedupe')
  const label = options.label || 'Hook Signal'
  let count = 0
  let disposed = false

  // Ensure events.log exists so monitor enters Listening state cleanly
  if (!fsSync.existsSync(eventsFile)) {
    fsSync.mkdirSync(ctx.dataDir, { recursive: true })
    fsSync.appendFileSync(eventsFile, '')
  }

  const mon = monitor(
    {
      file: eventsFile,
      label,
      pollIntervalMs: options.pollIntervalMs || 250,
      match: line => {
        try {
          const event = JSON.parse(line)
          if (!event || typeof event !== 'object') return false
          if (options.source && event.source && event.source !== options.source && event.source !== 'hook') {
            return false
          }
          if (!matchesWorkspace(event, ctx.workspacePaths)) return false
          return event
        } catch {
          return false
        }
      }
    },
    event => {
      if (disposed) return
      const eventId = event?.id || `${Date.now()}`
      claimEventLock(dedupeDir, eventId).then(claimed => {
        if (!claimed || disposed) return
        count++
        notify(event)
      }).catch(() => {
        if (!disposed) {
          count++
          notify(event)
        }
      })
    }
  )

  return {
    ready: mon.ready,
    poll: () => mon.poll(),
    getCount: () => count,
    status: () => `${mon.getStatus()} (${label}) · ${count} requests detected · ${eventsFile}`,
    dispose() {
      disposed = true
      mon.dispose()
    }
  }
}

module.exports = {
  createSignalListener,
  matchesWorkspace,
  claimEventLock
}
