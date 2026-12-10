/**
 * On-computer speech-to-text for meetings (plan 33). With the setting
 * JARVIS_MEETINGS_STT=local, a meeting's sound is turned into words by a program
 * running on this computer, so no audio leaves it.
 *
 * Nothing is bundled and nothing is run from a setting. The owner puts a
 * whisper.cpp style program and a model file in one fixed folder
 * (<settings folder>/local-stt/): `whisper-cli` (`whisper-cli.exe` on Windows)
 * and `model.bin`. The program is started directly (no shell) with fixed
 * arguments, on a temporary WAV that is deleted straight away.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

export const STT_MODES = Object.freeze(['cloud', 'local'])
export const MAX_PCM_BYTES = 16000 * 2 * 60 // a minute at 16 kHz; pieces are a few seconds
export const RUN_TIMEOUT_MS = 60_000
const LANGUAGES = { eng: 'en', guj: 'gu', hin: 'hi' }

/** Anything but "local" means the cloud service, the existing behaviour. */
export const parseSttMode = (v) => (v === 'local' ? 'local' : 'cloud')

/** Where the program and the model must be. */
export function localSttPaths(settingsFolder, platform = process.platform) {
  const dir = join(settingsFolder, 'local-stt')
  return { dir, exe: join(dir, platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli'), model: join(dir, 'model.bin') }
}

/** Whether the on-computer option can be used right now, and if not, why. */
export function localSttStatus(settingsFolder, { exists = existsSync, platform = process.platform } = {}) {
  const p = localSttPaths(settingsFolder, platform)
  const missing = []
  if (!exists(p.exe)) missing.push(p.exe.split(/[\\/]/).pop())
  if (!exists(p.model)) missing.push('model.bin')
  return missing.length
    ? { available: false, folder: p.dir, reason: `Put ${missing.join(' and ')} in ${p.dir} to use speech-to-text on this computer.` }
    : { available: true, folder: p.dir }
}

/** 16 kHz mono 16-bit PCM bytes wrapped as a WAV file. */
export function pcmToWav(pcm, rate = 16000) {
  const data = Buffer.from(pcm.buffer ? Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength) : pcm)
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + data.length, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20) // PCM
  head.writeUInt16LE(1, 22) // mono
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}

/** The program's printed text without timestamps or non-speech marks like [BLANK_AUDIO]. */
export function cleanTranscript(out) {
  return String(out ?? '')
    .replace(/\[\d\d:\d\d:\d\d[.,]\d+\s*-->\s*\d\d:\d\d:\d\d[.,]\d+\]/g, ' ')
    .replace(/\[[A-Z_ ]{3,}\]|\((?:music|silence|noise|applause|laughter)\)|\*[a-z ]+\*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The arguments the program gets: fixed, so nothing from a request reaches the command line. */
export function localSttArgs(paths, wav, language) {
  const code = LANGUAGES[language]
  return ['-m', paths.model, '-f', wav, '-nt', '-np', '-l', code ?? 'auto']
}

const defaultRun = promisify(execFile)

/**
 * @param {Uint8Array | Buffer} pcm 16 kHz mono 16-bit little-endian PCM
 * @returns {Promise<{ ok: true, text: string } | { ok: false, reason: string, code: string }>}
 */
export async function transcribeLocal(pcm, { settingsFolder, language, run = defaultRun, exists = existsSync, platform = process.platform, tmp = tmpdir() } = {}) {
  const status = localSttStatus(settingsFolder, { exists, platform })
  if (!status.available) return { ok: false, code: 'unavailable', reason: status.reason }
  if (!pcm || pcm.length < 3200) return { ok: true, text: '' } // under a tenth of a second
  if (pcm.length > MAX_PCM_BYTES) return { ok: false, code: 'too-large', reason: 'That piece of sound is too long.' }
  const paths = localSttPaths(settingsFolder, platform)
  let dir
  try {
    dir = await mkdtemp(join(tmp, 'jarvis-stt-'))
    const wav = join(dir, 'piece.wav')
    await writeFile(wav, pcmToWav(pcm), { mode: 0o600 })
    const { stdout } = await run(paths.exe, localSttArgs(paths, wav, language), { timeout: RUN_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 })
    return { ok: true, text: cleanTranscript(stdout) }
  } catch {
    return { ok: false, code: 'failed', reason: 'Speech-to-text on this computer failed for this piece.' }
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
