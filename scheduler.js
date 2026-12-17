const fsSync = require('node:fs')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/

function getDefaultDataDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.approval-chime')
}

function getLegacyKiroDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.kiro', 'approval-chime')
}

function parseTimeToMinutes(hhmm) {
  if (typeof hhmm !== 'string') return null
  const match = TIME_RE.exec(hhmm.trim())
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

function matchesTimeRange(nowMinutes, startMinutes, endMinutes) {
  if (startMinutes === null || endMinutes === null) return false
  if (startMinutes === endMinutes) return true
  if (startMinutes < endMinutes) {
    return nowMinutes >= startMinutes && nowMinutes < endMinutes
  }
  // Overnight wrap-around (e.g., 22:00 to 06:00)
  return nowMinutes >= startMinutes || nowMinutes < endMinutes
}

function createId(prefix = 'item') {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`
}

function createDefaultConfig(dataDir) {
  return {
    version: 2,
    provider: 'auto',
    notifyOnlyWhenUnfocused: false,
    watchCodexDesktop: false,
    watchChatGptDesktop: false,
    defaultSound: path.join(dataDir, 'sound.wav'),
    defaultOriginalName: 'chime.wav',
    schedules: [],
    customWatchers: []
  }
}

function normalizeSchedule(entry, index) {
  if (!entry || typeof entry !== 'object') return null
  const startTime = TIME_RE.test(String(entry.startTime || '').trim())
    ? String(entry.startTime).trim()
    : '09:00'
  const endTime = TIME_RE.test(String(entry.endTime || '').trim())
    ? String(entry.endTime).trim()
    : '17:00'
  return {
    id: typeof entry.id === 'string' && entry.id ? entry.id : `sch_${index + 1}`,
    label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : `Slot ${index + 1}`,
    startTime,
    endTime,
    soundPath: typeof entry.soundPath === 'string' ? entry.soundPath : '',
    originalName: typeof entry.originalName === 'string' ? entry.originalName : '',
    enabled: entry.enabled !== false
  }
}

function normalizeWatcher(entry, index) {
  if (!entry || typeof entry !== 'object') return null
  return {
    id: typeof entry.id === 'string' && entry.id ? entry.id : `watcher_${index + 1}`,
    name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : `Custom IDE ${index + 1}`,
    logPath: typeof entry.logPath === 'string' ? entry.logPath.trim() : '',
    pattern: typeof entry.pattern === 'string' ? entry.pattern : '',
    flags: typeof entry.flags === 'string' ? entry.flags : '',
    enabled: entry.enabled !== false
  }
}

function normalizeConfig(raw, dataDir) {
  const base = createDefaultConfig(dataDir)
  if (!raw || typeof raw !== 'object') return base
  const schedules = Array.isArray(raw.schedules)
    ? raw.schedules.map(normalizeSchedule).filter(Boolean)
    : []
  const customWatchers = Array.isArray(raw.customWatchers)
    ? raw.customWatchers.map(normalizeWatcher).filter(Boolean)
    : []
  return {
    version: 2,
    provider: typeof raw.provider === 'string' && raw.provider ? raw.provider : 'auto',
    notifyOnlyWhenUnfocused: Boolean(raw.notifyOnlyWhenUnfocused),
    watchCodexDesktop: Boolean(raw.watchCodexDesktop),
    watchChatGptDesktop: Boolean(raw.watchChatGptDesktop),
    defaultSound: typeof raw.defaultSound === 'string' && raw.defaultSound ? raw.defaultSound : base.defaultSound,
    defaultOriginalName:
      typeof raw.defaultOriginalName === 'string' && raw.defaultOriginalName
        ? raw.defaultOriginalName
        : base.defaultOriginalName,
    schedules,
    customWatchers
  }
}

async function ensureStorage(dataDir, bundledSound, homeDir = os.homedir()) {
  const clipsDir = path.join(dataDir, 'clips')
  const defaultSound = path.join(dataDir, 'sound.wav')
  const configPath = path.join(dataDir, 'config.json')

  await fs.mkdir(dataDir, { recursive: true })
  await fs.mkdir(clipsDir, { recursive: true })

  // Preserve custom Kiro v1.1 sound when migrating to ~/.approval-chime
  const legacySound = path.join(getLegacyKiroDir(homeDir), 'sound.wav')
  if (!fsSync.existsSync(defaultSound)) {
    const source = fsSync.existsSync(legacySound) ? legacySound : bundledSound
    try {
      await fs.copyFile(source, defaultSound, fsSync.constants.COPYFILE_EXCL)
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
    }
  }

  if (!fsSync.existsSync(configPath)) {
    const initial = createDefaultConfig(dataDir)
    await saveConfig(dataDir, initial)
  }

  return { dataDir, clipsDir, defaultSound, configPath }
}

function loadConfigSync(dataDir) {
  const configPath = path.join(dataDir, 'config.json')
  try {
    const raw = JSON.parse(fsSync.readFileSync(configPath, 'utf8'))
    return normalizeConfig(raw, dataDir)
  } catch (err) {
    if (err.code === 'ENOENT') return createDefaultConfig(dataDir)
    return createDefaultConfig(dataDir)
  }
}

async function loadConfig(dataDir) {
  const configPath = path.join(dataDir, 'config.json')
  try {
    const raw = JSON.parse(await fs.readFile(configPath, 'utf8'))
    return normalizeConfig(raw, dataDir)
  } catch (err) {
    if (err.code === 'ENOENT') return createDefaultConfig(dataDir)
    throw err
  }
}

async function saveConfig(dataDir, config) {
  await fs.mkdir(dataDir, { recursive: true })
  const configPath = path.join(dataDir, 'config.json')
  const normalized = normalizeConfig(config, dataDir)
  const tmpPath = path.join(dataDir, `config.${process.pid}.${Date.now()}.tmp`)
  await fs.writeFile(tmpPath, JSON.stringify(normalized, null, 2) + '\n', 'utf8')
  await fs.rename(tmpPath, configPath)
  return normalized
}

function resolveSoundForTime(config, date = new Date(), fileExists = fsSync.existsSync) {
  const nowMinutes = date.getHours() * 60 + date.getMinutes()
  const schedules = Array.isArray(config?.schedules) ? config.schedules : []

  for (const schedule of schedules) {
    if (!schedule || !schedule.enabled || !schedule.soundPath) continue
    const start = parseTimeToMinutes(schedule.startTime)
    const end = parseTimeToMinutes(schedule.endTime)
    if (!matchesTimeRange(nowMinutes, start, end)) continue
    if (fileExists(schedule.soundPath)) {
      return {
        soundPath: schedule.soundPath,
        schedule,
        isDefault: false
      }
    }
  }

  return {
    soundPath: config?.defaultSound || '',
    schedule: null,
    isDefault: true
  }
}

module.exports = {
  TIME_RE,
  getDefaultDataDir,
  getLegacyKiroDir,
  parseTimeToMinutes,
  matchesTimeRange,
  createId,
  createDefaultConfig,
  normalizeConfig,
  ensureStorage,
  loadConfigSync,
  loadConfig,
  saveConfig,
  resolveSoundForTime
}
