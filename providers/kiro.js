const fsSync = require('node:fs')
const path = require('node:path')
const monitor = require('../monitor')

const KIRO_APPROVAL_PATTERN = /^\d{4}-\d\d-\d\d [\d:.]+ \[info\] acp\.tool_approval\.request \{/

module.exports = {
  id: 'kiro',
  displayName: 'Kiro',
  description: 'Watches Kiro Logs.log for acp.tool_approval.request entries.',
  priority: 100,
  usesSignalBridge: false,

  detect(ctx) {
    if (/kiro/i.test(ctx.appName || '')) return true
    if (Array.isArray(ctx.extensions) && ctx.extensions.includes('kiro.kiroagent')) return true
    if (ctx.logDir && fsSync.existsSync(path.join(ctx.logDir, 'kiro.kiroAgent'))) return true
    return false
  },

  createListener(ctx, notify) {
    const file = path.join(ctx.logDir, 'kiro.kiroAgent', 'Kiro Logs.log')
    return monitor(
      {
        file,
        label: 'Kiro Logs.log',
        match: KIRO_APPROVAL_PATTERN
      },
      notify
    )
  }
}
