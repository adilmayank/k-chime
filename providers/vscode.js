const path = require('node:path')
const { createSignalListener } = require('./signal')

module.exports = {
  id: 'vscode',
  displayName: 'VS Code',
  description: 'Listens for VS Code Copilot, Claude Code, and agent hook events.',
  priority: 50,
  usesSignalBridge: true,

  detect(ctx) {
    if (/visual studio code|vscode|\bcode\b/i.test(ctx.appName || '')) return true
    if (
      Array.isArray(ctx.extensions) &&
      (ctx.extensions.includes('github.copilot-chat') || ctx.extensions.includes('anthropic.claude-code'))
    ) {
      return true
    }
    return false
  },

  createListener(ctx, notify) {
    return createSignalListener(ctx, notify, {
      label: 'VS Code / Agent Hooks'
    })
  },

  getHookRecipes(ctx) {
    const triggerPath = ctx.triggerScript || path.join(__dirname, '..', 'trigger.js')
    return [
      {
        id: 'vscode-copilot',
        title: 'VS Code Copilot Agent Hook (.github/hooks/approval-chime.json)',
        filePath: ctx.workspacePaths?.[0]
          ? path.join(ctx.workspacePaths[0], '.github', 'hooks', 'approval-chime.json')
          : '.github/hooks/approval-chime.json',
        notes: 'Triggers chime when Copilot Agent invokes PreToolUse in the workspace.',
        snippet: JSON.stringify(
          {
            hooks: {
              PreToolUse: [
                {
                  type: 'command',
                  command: `node "${triggerPath}" --source vscode`
                }
              ]
            }
          },
          null,
          2
        )
      },
      {
        id: 'claude-code',
        title: 'Claude Code Hook (~/.claude/settings.json)',
        filePath: path.join(ctx.homeDir || '', '.claude', 'settings.json'),
        notes: 'Triggers chime on Claude Code permission/notification hooks.',
        snippet: JSON.stringify(
          {
            hooks: {
              Notification: [
                {
                  matcher: 'permission_prompt',
                  hooks: [
                    {
                      type: 'command',
                      command: `node "${triggerPath}" --source claude`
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
