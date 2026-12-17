const path = require('node:path')
const { createSignalListener } = require('./signal')
const { createMacLogStreamListener } = require('./stream')

const CODEX_LOG_PREDICATE =
  '(process == "usernoted" AND eventMessage CONTAINS "com.openai.codex") OR ' +
  '(subsystem == "com.openai.codex" AND (' +
  'eventMessage CONTAINS[c] "desktop-notifications" OR ' +
  'eventMessage CONTAINS[c] "notifications-service" OR ' +
  'eventMessage CONTAINS[c] "PermissionRequest" OR ' +
  'eventMessage CONTAINS[c] "approval"' +
  '))'

const CODEX_LINE_RE =
  /(?:Presenting\s+<NotificationRecord[^>]*com\.openai\.codex|\[desktop-notifications\]\s+show\b|\[notifications-service\]\s+forward\s+show\b|\bPermissionRequest\b|\bapproval[-_]request(?:ed)?\b)/i

function matchCodexStreamLine(line) {
  if (!line || /^Filtering the log data|^Timestamp\s+/i.test(line)) return false
  if (!CODEX_LINE_RE.test(line)) return false
  return {
    source: 'codex',
    global: true,
    event: 'codex_notification',
    line
  }
}

function createDesktopWatcher(ctx, notify, options = {}) {
  return createMacLogStreamListener(
    {
      predicate: CODEX_LOG_PREDICATE,
      matchLine: matchCodexStreamLine,
      label: 'Codex Desktop (macOS)',
      cooldownMs: options.cooldownMs ?? 1500,
      platform: options.platform,
      spawnFn: options.spawnFn
    },
    notify
  )
}

module.exports = {
  id: 'codex',
  displayName: 'Codex (CLI / Desktop)',
  description: 'Listens for OpenAI Codex PermissionRequest hooks and macOS Codex Desktop notifications.',
  priority: 70,
  usesSignalBridge: true,
  CODEX_LOG_PREDICATE,
  matchCodexStreamLine,
  createDesktopWatcher,

  detect(ctx) {
    if (/\bcodex\b/i.test(ctx.appName || '')) return true
    return false
  },

  createListener(ctx, notify) {
    const signal = createSignalListener(ctx, notify, {
      label: 'Codex Hooks'
    })
    const listeners = [signal]
    if (process.platform === 'darwin') {
      listeners.push(createDesktopWatcher(ctx, notify))
    }

    return {
      ready: Promise.all(listeners.map(l => l.ready)).then(() => {}),
      poll: async () => { await Promise.all(listeners.map(l => l.poll?.())) },
      status: () => listeners.map(l => l.status()).join(' | '),
      dispose() {
        for (const l of listeners) l.dispose()
      }
    }
  },

  getHookRecipes(ctx) {
    const triggerPath = ctx.triggerScript || path.join(__dirname, '..', 'trigger.js')
    const cmd = `node "${triggerPath}" --source codex --global`
    return [
      {
        id: 'codex-hooks',
        title: 'Codex Lifecycle Hooks (~/.codex/hooks.json)',
        filePath: path.join(ctx.homeDir || '', '.codex', 'hooks.json'),
        notes: 'Fires on Codex PermissionRequest prompts (requires [features] hooks = true in ~/.codex/config.toml and trusting via /hooks).',
        snippet: JSON.stringify(
          {
            hooks: {
              PermissionRequest: [
                {
                  matcher: '.*',
                  hooks: [
                    {
                      type: 'command',
                      command: cmd,
                      timeout: 5
                    }
                  ]
                }
              ]
            }
          },
          null,
          2
        )
      },
      {
        id: 'codex-config-toml',
        title: 'Codex Config (~/.codex/config.toml)',
        filePath: path.join(ctx.homeDir || '', '.codex', 'config.toml'),
        notes: 'Enables Codex hooks feature (plus optional top-level notify hook on agent turn completion).',
        snippet:
          `# Optional turn-complete notify (place near top before [tables]):\n` +
          `notify = ["node", "${triggerPath}", "--source", "codex", "--global", "--event", "turn-complete"]\n\n` +
          `[features]\nhooks = true`
      }
    ]
  }
}
