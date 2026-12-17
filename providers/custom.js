const path = require('node:path')
const monitor = require('../monitor')
const { createSignalListener } = require('./signal')

function compileCustomPattern(pattern, flags) {
  if (!pattern) return null
  try {
    return new RegExp(pattern, flags || '')
  } catch {
    return null
  }
}

function buildCustomLogWatchers(ctx) {
  const watchers = []
  const seen = new Set()

  const addWatcher = (spec) => {
    if (!spec || spec.enabled === false || !spec.logPath || !spec.pattern) return
    const compiled = compileCustomPattern(spec.pattern, spec.flags)
    if (!compiled) return
    const resolved = spec.logPath.startsWith('~/') && ctx.homeDir
      ? path.join(ctx.homeDir, spec.logPath.slice(2))
      : spec.logPath
    const key = `${resolved}::${spec.pattern}::${spec.flags || ''}`
    if (seen.has(key)) return
    seen.add(key)
    watchers.push({
      name: spec.name || path.basename(resolved),
      file: resolved,
      match: compiled
    })
  }

  if (ctx.settings?.customLogPath && ctx.settings?.customPattern) {
    addWatcher({
      name: 'Settings Custom Watcher',
      logPath: ctx.settings.customLogPath,
      pattern: ctx.settings.customPattern,
      enabled: true
    })
  }

  if (Array.isArray(ctx.config?.customWatchers)) {
    for (const entry of ctx.config.customWatchers) {
      addWatcher(entry)
    }
  }

  return watchers
}

module.exports = {
  id: 'custom',
  displayName: 'Custom / Any IDE',
  description: 'Generic interface: watches configured log files/regexes and universal hook events.',
  priority: 10,
  usesSignalBridge: true,
  buildCustomLogWatchers,

  detect() {
    return true
  },

  createListener(ctx, notify) {
    const signal = createSignalListener(ctx, notify, { label: 'Universal Hook Signal' })
    const customSpecs = buildCustomLogWatchers(ctx)
    const logMonitors = customSpecs.map(spec =>
      monitor({ file: spec.file, label: spec.name, match: spec.match }, notify)
    )
    const all = [signal, ...logMonitors]

    return {
      ready: Promise.all(all.map(l => l.ready)).then(() => {}),
      poll: async () => { await Promise.all(all.map(l => l.poll?.())) },
      status: () => all.map(l => l.status()).join(' | '),
      dispose() {
        for (const l of all) l.dispose()
      }
    }
  },

  getHookRecipes(ctx) {
    const triggerPath = ctx.triggerScript || path.join(__dirname, '..', 'trigger.js')
    return [
      {
        id: 'cursor',
        title: 'Cursor Hook (~/.cursor/hooks.json)',
        filePath: path.join(ctx.homeDir || '', '.cursor', 'hooks.json'),
        notes: 'Triggers chime from Cursor hook command.',
        snippet: JSON.stringify(
          {
            version: 1,
            hooks: {
              beforeShellExecution: [
                { command: `node "${triggerPath}" --source cursor` }
              ]
            }
          },
          null,
          2
        )
      },
      {
        id: 'cli-generic',
        title: 'Any IDE / CLI / Script Trigger',
        filePath: '',
        notes: 'Run this command from any IDE hook, task, or wrapper script to trigger Approval Chime.',
        snippet: `node "${triggerPath}" --source custom`
      }
    ]
  }
}
