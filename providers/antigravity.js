const path = require('node:path')
const { createSignalListener } = require('./signal')

module.exports = {
  id: 'antigravity',
  displayName: 'Antigravity',
  description: 'Listens for Antigravity lifecycle hook events via Approval Chime trigger.',
  priority: 90,
  usesSignalBridge: true,

  detect(ctx) {
    if (/antigravity/i.test(ctx.appName || '')) return true
    if (
      Array.isArray(ctx.extensions) &&
      ctx.extensions.some(id => id === 'google.google-antigravity' || id.includes('antigravity'))
    ) {
      return true
    }
    return false
  },

  createListener(ctx, notify) {
    return createSignalListener(ctx, notify, {
      label: 'Antigravity Hooks'
    })
  },

  getHookRecipes(ctx) {
    const triggerPath = ctx.triggerScript || path.join(__dirname, '..', 'trigger.js')
    const cmd = `node "${triggerPath}" --source antigravity`
    return [
      {
        id: 'antigravity-pretool',
        title: 'Antigravity Global Hook (~/.gemini/config/hooks.json)',
        filePath: path.join(ctx.homeDir || '', '.gemini', 'config', 'hooks.json'),
        notes: 'Fires PreToolUse before tool execution and returns {"decision":"ask"} (respects Always Allow).',
        snippet: JSON.stringify(
          {
            'approval-chime': {
              PreToolUse: [
                {
                  matcher: '*',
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
      }
    ]
  }
}
