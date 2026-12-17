const monitor = require('../monitor')
const kiroProvider = require('./kiro')
const antigravityProvider = require('./antigravity')
const vscodeProvider = require('./vscode')
const codexProvider = require('./codex')
const chatgptProvider = require('./chatgpt')
const customProvider = require('./custom')
const { createSignalListener } = require('./signal')

function validateProvider(provider) {
  if (!provider || typeof provider !== 'object') {
    throw new TypeError('Provider must be an object')
  }
  if (typeof provider.id !== 'string' || !provider.id.trim()) {
    throw new TypeError('Provider must define a non-empty string "id"')
  }
  if (typeof provider.displayName !== 'string' || !provider.displayName.trim()) {
    throw new TypeError(`Provider "${provider.id}" must define "displayName"`)
  }
  if (typeof provider.priority !== 'number' || Number.isNaN(provider.priority)) {
    throw new TypeError(`Provider "${provider.id}" must define numeric "priority"`)
  }
  if (typeof provider.detect !== 'function') {
    throw new TypeError(`Provider "${provider.id}" must implement detect(ctx)`)
  }
  if (typeof provider.createListener !== 'function') {
    throw new TypeError(`Provider "${provider.id}" must implement createListener(ctx, notify)`)
  }
  return provider
}

function createRegistry(
  initialProviders = [kiroProvider, antigravityProvider, codexProvider, chatgptProvider, vscodeProvider, customProvider]
) {
  const map = new Map()

  function registerProvider(provider) {
    validateProvider(provider)
    map.set(provider.id, provider)
    return provider
  }

  for (const p of initialProviders) registerProvider(p)

  function listProviders() {
    return Array.from(map.values()).sort((a, b) => b.priority - a.priority)
  }

  function getProvider(id) {
    return map.get(id) || null
  }

  async function resolveProvider(ctx) {
    const requested = ctx?.settings?.provider || ctx?.config?.provider || 'auto'
    if (requested && requested !== 'auto') {
      const explicit = getProvider(requested)
      if (explicit) return explicit
    }
    for (const provider of listProviders()) {
      if (await provider.detect(ctx)) {
        return provider
      }
    }
    return customProvider
  }

  async function createListener(ctx, notify) {
    const provider = await resolveProvider(ctx)
    const cooldownMs = typeof ctx?.settings?.cooldownMs === 'number' ? ctx.settings.cooldownMs : 250
    const lastTriggerBySource = new Map()

    const guardedNotify = event => {
      const now = Date.now()
      const sourceKey = event?.source || provider.id
      const lastTriggerAt = lastTriggerBySource.get(sourceKey) || 0
      if (cooldownMs > 0 && now - lastTriggerAt < cooldownMs) return
      lastTriggerBySource.set(sourceKey, now)
      notify({ provider: provider.id, event })
    }

    const listeners = []
    const primary = provider.createListener(ctx, guardedNotify)
    listeners.push({ primary: true, listener: primary })

    // Attach universal hook signal bridge when primary provider doesn't already listen to it
    if (!provider.usesSignalBridge && ctx?.dataDir) {
      listeners.push({
        primary: false,
        listener: createSignalListener(ctx, guardedNotify, { label: 'Hook Signal' })
      })
    }

    // Attach optional macOS desktop watchers for Codex & ChatGPT alongside the primary IDE provider
    if (provider.id !== 'codex' && ctx?.config?.watchCodexDesktop && process.platform === 'darwin') {
      listeners.push({
        primary: false,
        listener: codexProvider.createDesktopWatcher(ctx, guardedNotify)
      })
    }

    if (provider.id !== 'chatgpt' && ctx?.config?.watchChatGptDesktop && process.platform === 'darwin') {
      listeners.push({
        primary: false,
        listener: chatgptProvider.createDesktopWatcher(ctx, guardedNotify)
      })
    }

    // Attach user-defined custom log watchers alongside any non-custom provider
    if (provider.id !== 'custom') {
      const customSpecs = customProvider.buildCustomLogWatchers(ctx)
      for (const spec of customSpecs) {
        listeners.push({
          primary: false,
          listener: monitor({ file: spec.file, label: spec.name, match: spec.match }, guardedNotify)
        })
      }
    }

    return {
      provider,
      ready: Promise.all(listeners.map(item => item.listener.ready)).then(() => {}),
      poll: async () => {
        await Promise.all(listeners.map(item => item.listener.poll?.()))
      },
      status: () => {
        const primaryStatus = primary.status()
        const extraCount = listeners.length - 1
        return extraCount > 0
          ? `[${provider.displayName}] ${primaryStatus} (+${extraCount} extra watcher${extraCount > 1 ? 's' : ''})`
          : `[${provider.displayName}] ${primaryStatus}`
      },
      dispose() {
        for (const item of listeners) item.listener.dispose()
      }
    }
  }

  function getAllHookRecipes(ctx) {
    const recipes = []
    for (const provider of listProviders()) {
      if (typeof provider.getHookRecipes === 'function') {
        for (const recipe of provider.getHookRecipes(ctx)) {
          recipes.push({ providerId: provider.id, providerName: provider.displayName, ...recipe })
        }
      }
    }
    return recipes
  }

  return {
    registerProvider,
    listProviders,
    getProvider,
    resolveProvider,
    createListener,
    getAllHookRecipes
  }
}

const defaultRegistry = createRegistry()

module.exports = {
  validateProvider,
  createRegistry,
  ...defaultRegistry
}
