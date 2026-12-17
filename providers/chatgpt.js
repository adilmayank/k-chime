const path = require('node:path')
const { createSignalListener } = require('./signal')
const { createMacLogStreamListener } = require('./stream')

const CHATGPT_LOG_PREDICATE =
  '(process == "usernoted" AND eventMessage CONTAINS "com.openai.chat") OR ' +
  '(subsystem == "com.openai.chat" AND (' +
  'eventMessage CONTAINS[c] "desktop-notifications" OR ' +
  'eventMessage CONTAINS[c] "notifications-service" OR ' +
  'eventMessage CONTAINS[c] "turn-complete" OR ' +
  'eventMessage CONTAINS[c] "PermissionRequest" OR ' +
  'eventMessage CONTAINS[c] "approval"' +
  '))'

const CHATGPT_LINE_RE =
  /(?:Presenting\s+<NotificationRecord[^>]*com\.openai\.chat|\[desktop-notifications\]\s+show\b|\[notifications-service\]\s+forward\s+show\b|\bturn-complete\b|\bPermissionRequest\b|\bapproval[-_]request(?:ed)?\b)/i

function matchChatGptStreamLine(line) {
  if (!line || /^Filtering the log data|^Timestamp\s+/i.test(line)) return false
  if (!CHATGPT_LINE_RE.test(line)) return false
  return {
    source: 'chatgpt',
    global: true,
    event: 'chatgpt_notification',
    line
  }
}

function createDesktopWatcher(ctx, notify, options = {}) {
  return createMacLogStreamListener(
    {
      predicate: CHATGPT_LOG_PREDICATE,
      matchLine: matchChatGptStreamLine,
      label: 'ChatGPT Desktop (macOS)',
      cooldownMs: options.cooldownMs ?? 1500,
      platform: options.platform,
      spawnFn: options.spawnFn
    },
    notify
  )
}

module.exports = {
  id: 'chatgpt',
  displayName: 'ChatGPT Desktop',
  description: 'Listens for macOS ChatGPT Desktop notifications and signal events.',
  priority: 65,
  usesSignalBridge: true,
  CHATGPT_LOG_PREDICATE,
  matchChatGptStreamLine,
  createDesktopWatcher,

  detect(ctx) {
    if (/\bchatgpt\b/i.test(ctx.appName || '')) return true
    return false
  },

  createListener(ctx, notify) {
    const signal = createSignalListener(ctx, notify, {
      label: 'ChatGPT Signal',
      source: 'chatgpt'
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
    return [
      {
        id: 'chatgpt-desktop',
        title: 'ChatGPT Desktop App (macOS)',
        filePath: '',
        notes: 'Enable "Monitor ChatGPT Desktop App notifications (macOS)" in Settings, or trigger manually via Shortcuts / scripts.',
        snippet: `node "${triggerPath}" --source chatgpt --global`
      }
    ]
  }
}
