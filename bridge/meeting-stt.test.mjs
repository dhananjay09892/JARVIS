import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cleanTranscript, localSttArgs, localSttPaths, localSttStatus, parseSttMode, pcmToWav, transcribeLocal } from './meeting-stt.mjs'

const all = () => true
const pcm = Buffer.alloc(16000)

test('anything but local means the cloud service', () => {
  assert.equal(parseSttMode('local'), 'local')
  for (const v of ['cloud', '', undefined, 'LOCAL', 'x']) assert.equal(parseSttMode(v), 'cloud')
})

test('the option is available only when both the program and the model are in the fixed folder', () => {
  const p = localSttPaths('/home/me/.jarvis', 'linux')
  assert.equal(p.exe, join('/home/me/.jarvis', 'local-stt', 'whisper-cli'))
  assert.equal(localSttPaths('C:\\J', 'win32').exe.endsWith('whisper-cli.exe'), true)
  assert.equal(localSttStatus('/h', { exists: all, platform: 'linux' }).available, true)
  const none = localSttStatus('/h', { exists: () => false, platform: 'linux' })
  assert.equal(none.available, false)
  assert.match(none.reason, /whisper-cli and model\.bin/)
  const noModel = localSttStatus('/h', { exists: (f) => f.endsWith('whisper-cli'), platform: 'linux' })
  assert.match(noModel.reason, /model\.bin/)
  assert.doesNotMatch(noModel.reason, /whisper-cli and/)
})

test('a WAV header describes 16 kHz mono 16-bit sound', () => {
  const w = pcmToWav(Buffer.alloc(100))
  assert.equal(w.length, 144)
  assert.equal(w.toString('ascii', 0, 4), 'RIFF')
  assert.equal(w.toString('ascii', 8, 12), 'WAVE')
  assert.equal(w.readUInt32LE(24), 16000)
  assert.equal(w.readUInt16LE(22), 1)
  assert.equal(w.readUInt16LE(34), 16)
  assert.equal(w.readUInt32LE(40), 100)
})

test('timestamps and non-speech marks are removed from the output', () => {
  assert.equal(cleanTranscript('[00:00:00.000 --> 00:00:03.000]   Hello there.\n [BLANK_AUDIO]\n (music) Ship it Friday.'), 'Hello there. Ship it Friday.')
  assert.equal(cleanTranscript('[BLANK_AUDIO]'), '')
  assert.equal(cleanTranscript(undefined), '')
})

test('the command line is fixed and only the language code comes from the request', () => {
  const paths = { model: '/m.bin' }
  assert.deepEqual(localSttArgs(paths, '/t/p.wav', 'hin'), ['-m', '/m.bin', '-f', '/t/p.wav', '-nt', '-np', '-l', 'hi'])
  assert.equal(localSttArgs(paths, '/t/p.wav', '; rm -rf /').at(-1), 'auto')
})

test('a piece is transcribed by the program, and the temporary sound is deleted afterwards', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'stt-test-'))
  let seen
  const run = async (exe, args, opts) => {
    seen = { exe, args, opts, wav: await readFile(args[3]) }
    return { stdout: '[00:00:00.000 --> 00:00:02.000]  We agreed to ship on Friday.\n' }
  }
  const r = await transcribeLocal(pcm, { settingsFolder: '/h', language: 'eng', run, exists: all, platform: 'linux', tmp })
  assert.deepEqual(r, { ok: true, text: 'We agreed to ship on Friday.' })
  assert.equal(seen.exe, join('/h', 'local-stt', 'whisper-cli'))
  assert.equal(seen.wav.toString('ascii', 0, 4), 'RIFF')
  assert.equal(seen.opts.shell, undefined)
  assert.ok(seen.opts.timeout > 0)
  assert.deepEqual(readdirSync(tmp), [])
})

test('it never calls the program when it is not installed, and never throws when it fails', async () => {
  let called = false
  const run = async () => { called = true; throw new Error('boom') }
  const gone = await transcribeLocal(pcm, { settingsFolder: '/h', run, exists: () => false, platform: 'linux' })
  assert.equal(gone.code, 'unavailable')
  assert.equal(called, false)
  const tmp = await mkdtemp(join(tmpdir(), 'stt-test-'))
  const bad = await transcribeLocal(pcm, { settingsFolder: '/h', run, exists: all, platform: 'linux', tmp })
  assert.equal(bad.code, 'failed')
  assert.doesNotMatch(bad.reason, /boom/)
  assert.deepEqual(readdirSync(tmp), [])
  assert.equal(existsSync(tmp), true)
})

test('silence is empty text without a call, and an oversized piece is refused', async () => {
  const run = async () => { throw new Error('should not run') }
  assert.deepEqual(await transcribeLocal(Buffer.alloc(100), { settingsFolder: '/h', run, exists: all, platform: 'linux' }), { ok: true, text: '' })
  assert.equal((await transcribeLocal(Buffer.alloc(16000 * 2 * 61), { settingsFolder: '/h', run, exists: all, platform: 'linux' })).code, 'too-large')
})
