const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const execFileAsync = promisify(execFile)

const AUDIO_EXTENSIONS = ['wav', 'mp3', 'aiff', 'm4a', 'caf']

async function convertToWav(inputPath, outputPath, tempRoot) {
  if (process.platform === 'darwin') {
    const tmp = await fs.mkdtemp(path.join(tempRoot, 'convert-'))
    try {
      const staged = path.join(tmp, 'sound.wav')
      await execFileAsync('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16', inputPath, staged])
      await fs.mkdir(path.dirname(outputPath), { recursive: true })
      await fs.rename(staged, outputPath)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
    return
  }

  // Non-macOS fallback: copy WAV directly (or fail clearly for unsupported formats)
  const ext = path.extname(inputPath).toLowerCase()
  if (ext !== '.wav') {
    throw new Error(`Converting ${ext || 'audio'} files requires macOS afconvert; please choose a .wav file.`)
  }
  await fs.mkdir(path.dirname(outputPath), { recursive: true })
  await fs.copyFile(inputPath, outputPath)
}

async function playSound(soundPath) {
  if (process.platform === 'darwin') {
    await execFileAsync('/usr/bin/afplay', [soundPath])
    return
  }
  if (process.platform === 'win32') {
    const escaped = soundPath.replace(/'/g, "''")
    await execFileAsync('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(New-Object System.Media.SoundPlayer '${escaped}').PlaySync()`
    ])
    return
  }
  // Linux: try common CLI audio players in order
  const players = [
    ['paplay', [soundPath]],
    ['pw-play', [soundPath]],
    ['aplay', ['-q', soundPath]]
  ]
  let lastErr
  for (const [cmd, args] of players) {
    try {
      await execFileAsync(cmd, args)
      return
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr || new Error('No supported audio player found on this platform.')
}

module.exports = {
  AUDIO_EXTENSIONS,
  convertToWav,
  playSound
}
