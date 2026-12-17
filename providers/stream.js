const { spawn } = require('node:child_process')
const { StringDecoder } = require('node:string_decoder')

function createMacLogStreamListener(options, notify) {
  const {
    predicate,
    matchLine,
    label = 'macOS Log Stream',
    cooldownMs = 1500,
    platform = process.platform,
    spawnFn = spawn
  } = options || {}

  let child = null
  let disposed = false
  let count = 0
  let lastEmitAt = 0
  let pending = ''
  const decoder = new StringDecoder('utf8')
  let status = platform === 'darwin' ? 'Starting' : `Unavailable on ${platform}`

  const ready = new Promise(resolve => {
    if (platform !== 'darwin' || !predicate || typeof matchLine !== 'function') {
      resolve()
      return
    }

    try {
      child = spawnFn(
        '/usr/bin/log',
        ['stream', '--style', 'compact', '--predicate', predicate, '--info'],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      )
    } catch (err) {
      status = `Unavailable (${err.message})`
      resolve()
      return
    }

    status = 'Listening'
    let settled = false
    const settle = () => {
      if (!settled) {
        settled = true
        resolve()
      }
    }

    // Resolve ready promptly once stream process has been spawned
    const readyTimer = setTimeout(settle, 30)

    const processChunk = chunk => {
      if (disposed) return
      const text = pending + decoder.write(chunk)
      const lines = text.split('\n')
      pending = lines.pop().slice(-8192)
      for (const line of lines) {
        if (disposed || !line) continue
        const matched = matchLine(line)
        if (!matched) continue
        const now = Date.now()
        if (cooldownMs > 0 && now - lastEmitAt < cooldownMs) continue
        lastEmitAt = now
        count++
        notify(typeof matched === 'object' ? matched : { line })
      }
    }

    child.stdout?.on('data', processChunk)
    child.stderr?.on('data', errChunk => {
      const msg = String(errChunk || '').trim()
      if (msg && /sandbox|not permitted|error/i.test(msg)) {
        status = `Log stream limited (${msg.split('\n')[0]})`
      }
    })

    child.on('error', err => {
      clearTimeout(readyTimer)
      status = `Stream error (${err.code || err.message})`
      settle()
    })

    child.on('exit', code => {
      clearTimeout(readyTimer)
      if (!disposed && code !== 0 && status === 'Listening') {
        status = `Stream exited (code ${code})`
      }
      settle()
    })
  })

  return {
    ready,
    poll: async () => {},
    getCount: () => count,
    getStatus: () => status,
    status: () => `${status} (${label}) · ${count} events detected`,
    dispose() {
      disposed = true
      if (child && !child.killed) {
        try { child.kill('SIGTERM') } catch {}
      }
      child = null
    }
  }
}

module.exports = {
  createMacLogStreamListener
}
