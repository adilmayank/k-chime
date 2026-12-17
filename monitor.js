const fs = require('node:fs/promises')
const path = require('node:path')
const { StringDecoder } = require('node:string_decoder')

const DEFAULT_KIRO_PATTERN = /^\d{4}-\d\d-\d\d [\d:.]+ \[info\] acp\.tool_approval\.request \{/

function compileMatcher(match) {
  if (typeof match === 'function') return match
  if (match instanceof RegExp) {
    return line => {
      if (match.global || match.sticky) match.lastIndex = 0
      return match.test(line)
    }
  }
  return line => DEFAULT_KIRO_PATTERN.test(line)
}

module.exports = function monitor(fileOrOptions, notify) {
  const opts = typeof fileOrOptions === 'string'
    ? { file: fileOrOptions }
    : (fileOrOptions || {})
  const file = opts.file
  const label = opts.label || path.basename(file || 'log')
  const pollIntervalMs = typeof opts.pollIntervalMs === 'number' && opts.pollIntervalMs >= 50
    ? opts.pollIntervalMs
    : 400
  const testLine = compileMatcher(opts.match)

  let inode
  let offset = 0
  let pending = ''
  let busy = false
  let stopped = false
  let decoder = new StringDecoder()
  let status = 'Starting'
  let count = 0
  let initial = opts.initial !== false

  async function poll() {
    if (busy || stopped || !file) return
    busy = true
    let handle
    try {
      handle = await fs.open(file, 'r')
      const { ino, size } = await handle.stat()
      if (ino !== inode || size < offset) {
        inode = ino
        offset = initial ? size : 0
        pending = ''
        decoder = new StringDecoder()
      }
      initial = false
      status = 'Listening'
      while (offset < size && !stopped) {
        const buffer = Buffer.alloc(Math.min(65536, size - offset))
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
        if (!bytesRead) break
        offset += bytesRead
        const lines = (pending + decoder.write(buffer.subarray(0, bytesRead))).split('\n')
        pending = lines.pop().slice(-8192)
        for (const line of lines) {
          if (stopped || !line) continue
          const matched = testLine(line)
          if (matched) {
            count++
            notify(typeof matched === 'object' ? matched : undefined)
          }
        }
      }
    } catch (e) {
      if (e.code === 'ENOENT') initial = false
      status = `Waiting for ${label} (${e.code})`
    } finally {
      if (handle) await handle.close().catch(() => {})
      busy = false
    }
  }

  const timer = setInterval(poll, pollIntervalMs)
  const ready = poll()

  return {
    ready,
    poll,
    getCount: () => count,
    getStatus: () => status,
    status: () => `${status} · ${count} requests detected · ${file}`,
    dispose() {
      stopped = true
      clearInterval(timer)
    }
  }
}
