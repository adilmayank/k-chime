const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { PassThrough } = require('node:stream')

const monitor = require('./monitor')
const scheduler = require('./scheduler')
const providers = require('./providers')
const codexProvider = require('./providers/codex')
const chatgptProvider = require('./providers/chatgpt')
const { createMacLogStreamListener } = require('./providers/stream')
const { matchesWorkspace, claimEventLock } = require('./providers/signal')
const { parseArgs, emitEvent } = require('./trigger')
const {
  installAntigravityHook,
  installCodexHook,
  ensureTomlFeaturesHooks,
  getWebviewHtml
} = require('./webview')
const {
  parseLsappinfoOutput,
  isAppMatch,
  writeWindowFocusState,
  removeWindowFocusState,
  isAnyMatchingWindowFocused,
  shouldNotify
} = require('./focus')

async function testMonitorLegacyAndCustom() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-mon-'))
  const file = path.join(root, 'test.log')
  const event = '2026-12-17 12:48:22.192 [info] acp.tool_approval.request {"toolId":"run_command"}\n'
  fs.writeFileSync(file, event)

  let count = 0
  const mon = monitor(file, () => count++)
  try {
    await mon.ready
    fs.appendFileSync(file, event.replace('request', 'response') + event.slice(0, 39))
    await mon.poll()
    assert.equal(count, 0)

    fs.appendFileSync(file, event.slice(39))
    await mon.poll()
    await mon.poll()
    assert.equal(count, 1)

    fs.renameSync(file, file + '.old')
    fs.writeFileSync(file, event)
    await mon.poll()
    assert.equal(count, 2)
  } finally {
    mon.dispose()
    fs.rmSync(root, { recursive: true, force: true })
  }

  // Custom regex matcher test
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-custom-mon-'))
  const customFile = path.join(root2, 'custom.log')
  fs.writeFileSync(customFile, 'init\n')
  let customHits = 0
  const mon2 = monitor({ file: customFile, match: /APPROVAL_NEEDED/ }, () => customHits++)
  try {
    await mon2.ready
    fs.appendFileSync(customFile, 'normal line\nAPPROVAL_NEEDED tool=bash\n')
    await mon2.poll()
    assert.equal(customHits, 1)
  } finally {
    mon2.dispose()
    fs.rmSync(root2, { recursive: true, force: true })
  }
}

async function testSchedulerAndMigration() {
  assert.equal(scheduler.parseTimeToMinutes('00:00'), 0)
  assert.equal(scheduler.parseTimeToMinutes('23:59'), 1439)
  assert.equal(scheduler.parseTimeToMinutes('24:00'), null)
  assert.equal(scheduler.parseTimeToMinutes('bad'), null)

  // Daytime [09:00, 17:00)
  assert.equal(scheduler.matchesTimeRange(9 * 60, 9 * 60, 17 * 60), true)
  assert.equal(scheduler.matchesTimeRange(16 * 60 + 59, 9 * 60, 17 * 60), true)
  assert.equal(scheduler.matchesTimeRange(17 * 60, 9 * 60, 17 * 60), false)

  // Overnight [22:00, 06:00)
  assert.equal(scheduler.matchesTimeRange(23 * 60, 22 * 60, 6 * 60), true)
  assert.equal(scheduler.matchesTimeRange(2 * 60, 22 * 60, 6 * 60), true)
  assert.equal(scheduler.matchesTimeRange(6 * 60, 22 * 60, 6 * 60), false)
  assert.equal(scheduler.matchesTimeRange(12 * 60, 22 * 60, 6 * 60), false)

  // Legacy Kiro sound migration + config save/load
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-home-'))
  try {
    const legacyDir = scheduler.getLegacyKiroDir(fakeHome)
    fs.mkdirSync(legacyDir, { recursive: true })
    fs.writeFileSync(path.join(legacyDir, 'sound.wav'), 'LEGACY_WAV')

    const dataDir = scheduler.getDefaultDataDir(fakeHome)
    const storage = await scheduler.ensureStorage(dataDir, path.join(__dirname, 'chime.wav'), fakeHome)
    assert.equal(fs.readFileSync(storage.defaultSound, 'utf8'), 'LEGACY_WAV')

    const morningClip = path.join(storage.clipsDir, 'morn.wav')
    const nightClip = path.join(storage.clipsDir, 'night.wav')
    fs.writeFileSync(morningClip, 'MORN')
    fs.writeFileSync(nightClip, 'NIGHT')

    const saved = await scheduler.saveConfig(dataDir, {
      provider: 'antigravity',
      notifyOnlyWhenUnfocused: true,
      watchCodexDesktop: true,
      watchChatGptDesktop: true,
      defaultSound: storage.defaultSound,
      schedules: [
        { id: 'm', label: 'Morning', startTime: '08:00', endTime: '12:00', soundPath: morningClip, enabled: true },
        { id: 'd', label: 'Disabled', startTime: '12:00', endTime: '14:00', soundPath: nightClip, enabled: false },
        { id: 'n', label: 'Night', startTime: '22:00', endTime: '06:00', soundPath: nightClip, enabled: true },
        { id: 'missing', label: 'Missing', startTime: '15:00', endTime: '16:00', soundPath: path.join(dataDir, 'nope.wav'), enabled: true }
      ]
    })

    const reloaded = await scheduler.loadConfig(dataDir)
    assert.equal(reloaded.provider, 'antigravity')
    assert.equal(reloaded.notifyOnlyWhenUnfocused, true)
    assert.equal(reloaded.watchCodexDesktop, true)
    assert.equal(reloaded.watchChatGptDesktop, true)
    assert.equal(reloaded.schedules.length, 4)

    const at0930 = new Date(2026, 0, 1, 9, 30)
    assert.equal(scheduler.resolveSoundForTime(saved, at0930).soundPath, morningClip)

    const at1300 = new Date(2026, 0, 1, 13, 0)
    assert.equal(scheduler.resolveSoundForTime(saved, at1300).isDefault, true)

    const at1530 = new Date(2026, 0, 1, 15, 30)
    assert.equal(scheduler.resolveSoundForTime(saved, at1530).isDefault, true)

    const at0130 = new Date(2026, 0, 1, 1, 30)
    assert.equal(scheduler.resolveSoundForTime(saved, at0130).soundPath, nightClip)
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true })
  }
}

async function testProvidersAndSignalBridge() {
  // Interface validation
  assert.throws(() => providers.validateProvider({ id: 'bad' }), TypeError)

  const reg = providers.createRegistry()
  const kiroDetected = await reg.resolveProvider({
    appName: 'Kiro',
    extensions: ['kiro.kiroagent'],
    settings: { provider: 'auto' }
  })
  assert.equal(kiroDetected.id, 'kiro')

  const agyDetected = await reg.resolveProvider({
    appName: 'Antigravity',
    extensions: ['google.google-antigravity'],
    settings: { provider: 'auto' }
  })
  assert.equal(agyDetected.id, 'antigravity')

  const vscDetected = await reg.resolveProvider({
    appName: 'Visual Studio Code',
    extensions: ['github.copilot-chat'],
    settings: { provider: 'auto' }
  })
  assert.equal(vscDetected.id, 'vscode')

  const customDetected = await reg.resolveProvider({
    appName: 'Cursor',
    extensions: [],
    settings: { provider: 'auto' }
  })
  assert.equal(customDetected.id, 'custom')

  // Registering a new IDE provider dynamically via interface
  reg.registerProvider({
    id: 'cursor',
    displayName: 'Cursor',
    priority: 80,
    detect: ctx => /cursor/i.test(ctx.appName || ''),
    createListener: () => ({ ready: Promise.resolve(), status: () => 'Listening', dispose() {} })
  })
  const cursorDetected = await reg.resolveProvider({ appName: 'Cursor', extensions: [], settings: { provider: 'auto' } })
  assert.equal(cursorDetected.id, 'cursor')

  // Workspace scoping + atomic dedupe + trigger.js end-to-end
  assert.equal(matchesWorkspace({ cwd: '/repo/sub' }, ['/repo']), true)
  assert.equal(matchesWorkspace({ cwd: '/other' }, ['/repo']), false)
  assert.equal(matchesWorkspace({}, ['/repo']), true)

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-sig-'))
  try {
    const dedupeDir = path.join(root, 'dedupe')
    assert.equal(await claimEventLock(dedupeDir, 'evt1'), true)
    assert.equal(await claimEventLock(dedupeDir, 'evt1'), false)

    const customLog = path.join(root, 'ide.log')
    fs.writeFileSync(customLog, '')

    let triggers = 0
    const listener = await providers.createListener(
      {
        appName: 'Antigravity',
        extensions: [],
        logDir: root,
        homeDir: root,
        dataDir: root,
        workspacePaths: ['/ws/project'],
        settings: { provider: 'antigravity', cooldownMs: 0 },
        config: {
          customWatchers: [
            { id: 'w1', name: 'MyIDE', logPath: customLog, pattern: 'NEED_APPROVAL', enabled: true }
          ]
        }
      },
      () => { triggers++ }
    )

    try {
      await listener.ready
      await emitEvent({ dataDir: root, source: 'antigravity', cwd: '/ws/project/sub', id: 'sig-1' })
      await emitEvent({ dataDir: root, source: 'antigravity', cwd: '/elsewhere', id: 'sig-2' })
      fs.appendFileSync(customLog, 'NEED_APPROVAL now\n')

      // Wait briefly for async lock + poll
      await listener.poll()
      await new Promise(r => setTimeout(r, 80))
      assert.equal(triggers, 2)
    } finally {
      listener.dispose()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

async function testWebviewAndHookInstall() {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-hook-'))
  try {
    const configDir = path.join(fakeHome, '.gemini', 'config')
    fs.mkdirSync(configDir, { recursive: true })
    fs.writeFileSync(
      path.join(configDir, 'hooks.json'),
      JSON.stringify({ 'existing-hook': { Stop: [{ command: 'echo ok' }] } })
    )

    const hooksPath = await installAntigravityHook(fakeHome, '/ext/trigger.js')
    const parsed = JSON.parse(fs.readFileSync(hooksPath, 'utf8'))
    assert.ok(parsed['existing-hook'])
    assert.ok(parsed['approval-chime']?.PreToolUse?.[0]?.hooks?.[0]?.command.includes('/ext/trigger.js'))

    // Codex hook installation + TOML merging
    const codexDir = path.join(fakeHome, '.codex')
    fs.mkdirSync(codexDir, { recursive: true })
    fs.writeFileSync(
      path.join(codexDir, 'hooks.json'),
      JSON.stringify({
        hooks: {
          Stop: [{ matcher: '.*', hooks: [{ type: 'command', command: 'echo stop' }] }],
          PermissionRequest: [{ matcher: '.*', hooks: [{ type: 'command', command: 'echo user-hook' }] }]
        }
      })
    )
    fs.writeFileSync(path.join(codexDir, 'config.toml'), 'model = "gpt-5"\n\n[features]\nshell_snapshot = true\n')

    const codexRes = await installCodexHook(fakeHome, '/ext/trigger.js')
    await installCodexHook(fakeHome, '/ext/trigger.js') // idempotent re-install
    const codexHooks = JSON.parse(fs.readFileSync(codexRes.hooksPath, 'utf8'))
    assert.equal(codexHooks.hooks.Stop.length, 1)
    assert.equal(codexHooks.hooks.PermissionRequest.length, 2)
    assert.ok(codexHooks.hooks.PermissionRequest[1].hooks[0].command.includes('--source codex --global'))

    const codexToml = fs.readFileSync(codexRes.configPath, 'utf8')
    assert.ok(codexToml.includes('[features]\nhooks = true\nshell_snapshot = true'))
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true })
  }

  assert.equal(ensureTomlFeaturesHooks(''), '[features]\nhooks = true\n')
  assert.equal(
    ensureTomlFeaturesHooks('[features]\nhooks = false\n[other]\nhooks = false\n'),
    '[features]\nhooks = true\n[other]\nhooks = false\n'
  )

  const html = getWebviewHtml('test-nonce')
  assert.ok(html.includes('script-src \'nonce-test-nonce\''))
  assert.ok(html.includes('type = \'time\''))
  assert.ok(html.includes('notifyUnfocusedCheck'))
  assert.ok(html.includes('watchCodexDesktopCheck'))
  assert.ok(html.includes('watchChatGptDesktopCheck'))
}

async function testFocusAndWindowTracking() {
  const parsed = parseLsappinfoOutput(
    '"ChatGPT" ASN:0x0-0x123:\n    bundleID="com.openai.chat"\n    pid = 999 !cgsConnection\n'
  )
  assert.deepEqual(parsed, { name: 'ChatGPT', bundleId: 'com.openai.chat', pid: 999 })
  assert.equal(isAppMatch(parsed, 'chatgpt'), true)
  assert.equal(isAppMatch(parsed, 'codex'), false)

  const codexApp = { name: 'Codex', bundleId: 'com.openai.codex', pid: 1001 }
  assert.equal(isAppMatch(codexApp, 'codex'), true)
  const agyApp = { name: 'Antigravity', bundleId: 'com.google.antigravity', pid: 1002 }

  // Disabled focus filter always notifies
  assert.equal(
    (await shouldNotify({ notifyOnlyWhenUnfocused: false, source: 'antigravity', isIdeFocused: true })).notify,
    true
  )

  // IDE events respect isIdeFocused
  assert.equal(
    (await shouldNotify({ notifyOnlyWhenUnfocused: true, source: 'antigravity', isIdeFocused: true })).notify,
    false
  )
  assert.equal(
    (await shouldNotify({ notifyOnlyWhenUnfocused: true, source: 'antigravity', isIdeFocused: false })).notify,
    true
  )

  // ChatGPT notifies even while IDE is focused, but suppresses when ChatGPT Desktop is frontmost
  assert.equal(
    (await shouldNotify({
      notifyOnlyWhenUnfocused: true,
      source: 'chatgpt',
      isIdeFocused: true,
      frontmostApp: agyApp
    })).notify,
    true
  )
  assert.equal(
    (await shouldNotify({
      notifyOnlyWhenUnfocused: true,
      source: 'chatgpt',
      isIdeFocused: false,
      frontmostApp: parsed
    })).notify,
    false
  )

  // Codex suppresses when Codex Desktop is frontmost OR when running inside focused workspace IDE
  assert.equal(
    (await shouldNotify({
      notifyOnlyWhenUnfocused: true,
      source: 'codex',
      event: { cwd: '/other/repo' },
      workspacePaths: ['/my/repo'],
      isIdeFocused: true,
      frontmostApp: agyApp
    })).notify,
    true
  )
  assert.equal(
    (await shouldNotify({
      notifyOnlyWhenUnfocused: true,
      source: 'codex',
      event: { cwd: '/other/repo' },
      workspacePaths: ['/my/repo'],
      isIdeFocused: false,
      frontmostApp: codexApp
    })).notify,
    false
  )
  assert.equal(
    (await shouldNotify({
      notifyOnlyWhenUnfocused: true,
      source: 'codex',
      event: { cwd: '/my/repo/sub' },
      workspacePaths: ['/my/repo'],
      isIdeFocused: true,
      frontmostApp: agyApp
    })).notify,
    false
  )

  // Multi-window focus state file tracking
  const winDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-win-'))
  try {
    await writeWindowFocusState(winDir, {
      pid: process.pid,
      focused: true,
      workspacePaths: ['/ws/alpha']
    })
    assert.equal(await isAnyMatchingWindowFocused(winDir, { cwd: '/ws/alpha/sub' }, process.pid + 1), true)
    assert.equal(await isAnyMatchingWindowFocused(winDir, { cwd: '/ws/beta' }, process.pid + 1), false)
    await removeWindowFocusState(winDir, process.pid)
    assert.equal(await isAnyMatchingWindowFocused(winDir, { cwd: '/ws/alpha' }, process.pid + 1), false)
  } finally {
    fs.rmSync(winDir, { recursive: true, force: true })
  }
}

async function testCodexAndChatGptProviders() {
  const reg = providers.createRegistry()
  assert.equal((await reg.resolveProvider({ appName: 'Codex', settings: { provider: 'auto' } })).id, 'codex')
  assert.equal((await reg.resolveProvider({ appName: 'ChatGPT', settings: { provider: 'auto' } })).id, 'chatgpt')

  const recipeIds = reg.getAllHookRecipes({ homeDir: '/tmp/home', triggerScript: '/tmp/trigger.js' }).map(r => r.id)
  assert.ok(recipeIds.includes('codex-hooks'))
  assert.ok(recipeIds.includes('codex-config-toml'))
  assert.ok(recipeIds.includes('chatgpt-desktop'))

  assert.equal(matchesWorkspace({ source: 'codex', global: true, cwd: '/anywhere' }, ['/repo']), true)
  assert.equal(matchesWorkspace({ source: 'chatgpt', cwd: '/anywhere' }, ['/repo']), true)

  // Stream matcher checks
  assert.equal(codexProvider.matchCodexStreamLine('Filtering the log data using predicate'), false)
  assert.equal(
    codexProvider.matchCodexStreamLine('2026-12-17 16:00:00 usernoted Presenting <NotificationRecord app="com.openai.codex">').source,
    'codex'
  )
  assert.equal(
    chatgptProvider.matchChatGptStreamLine('2026-12-17 16:00:00 com.openai.chat [desktop-notifications] show turn-complete').source,
    'chatgpt'
  )
  assert.equal(chatgptProvider.matchChatGptStreamLine('unrelated heartbeat line'), false)

  // Mocked macOS log stream listener with cooldown
  let kills = 0
  const fakeChild = new EventEmitter()
  fakeChild.stdout = new PassThrough()
  fakeChild.stderr = new PassThrough()
  fakeChild.killed = false
  fakeChild.kill = () => {
    fakeChild.killed = true
    kills++
  }

  const hits = []
  const streamListener = createMacLogStreamListener(
    {
      predicate: 'subsystem == "com.openai.chat"',
      matchLine: chatgptProvider.matchChatGptStreamLine,
      label: 'ChatGPT Test',
      cooldownMs: 5000,
      platform: 'darwin',
      spawnFn: () => fakeChild
    },
    evt => hits.push(evt)
  )

  await streamListener.ready
  fakeChild.stdout.write(
    '2026-12-17 16:00:00 usernoted Presenting <NotificationRecord app="com.openai.chat">\n' +
    '2026-12-17 16:00:00 com.openai.chat [desktop-notifications] show turn-complete\n'
  )
  await new Promise(r => setTimeout(r, 20))
  assert.equal(hits.length, 1)
  streamListener.dispose()
  assert.equal(kills, 1)

  // trigger.js arg parsing for --global and Codex legacy notify JSON
  const parsedArgs = parseArgs([
    '--source', 'codex', '--global',
    '{"type":"agent-turn-complete","cwd":"/tmp/codex-proj"}'
  ])
  assert.equal(parsedArgs.source, 'codex')
  assert.equal(parsedArgs.global, true)
  assert.equal(parsedArgs.positionalJson?.cwd, '/tmp/codex-proj')

  const sigRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chime-global-'))
  try {
    const emitted = await emitEvent({ dataDir: sigRoot, source: 'codex', global: true, cwd: '/other' })
    assert.equal(emitted.payload.global, true)
  } finally {
    fs.rmSync(sigRoot, { recursive: true, force: true })
  }
}

function testPackageJson() {
  const pkg = require('./package.json')
  const palette = pkg.contributes.commands
  const expected = {
    configure: 'Configure Sounds & Schedule',
    setupHook: 'Setup IDE Hook / Integration',
    choose: 'Choose Sound',
    preview: 'Preview Sound',
    reset: 'Restore Default Sound',
    disable: 'Disable for Workspace',
    status: 'Status',
    enable: 'Enable for Workspace'
  }
  assert.equal(palette.length, Object.keys(expected).length)
  for (const [id, label] of Object.entries(expected)) {
    assert.equal(palette.find(c => c.command === 'chime.' + id)?.title, 'Approval Chime: ' + label)
  }
  assert.ok(pkg.contributes.configuration.properties['approvalChime.provider'])
  assert.ok(pkg.contributes.configuration.properties['approvalChime.notifyOnlyWhenUnfocused'])
  assert.ok(pkg.contributes.configuration.properties['approvalChime.provider'].enum.includes('codex'))
  assert.ok(pkg.contributes.configuration.properties['approvalChime.provider'].enum.includes('chatgpt'))
}

;(async () => {
  await testMonitorLegacyAndCustom()
  await testSchedulerAndMigration()
  await testProvidersAndSignalBridge()
  await testWebviewAndHookInstall()
  await testFocusAndWindowTracking()
  await testCodexAndChatGptProviders()
  testPackageJson()
  console.log('passed')
})().catch(err => {
  console.error(err)
  process.exitCode = 1
})
