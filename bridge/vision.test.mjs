import { test } from 'node:test'
import assert from 'node:assert/strict'
import { seeingSwitches, visionServer } from './vision.mjs'
import { needsUntrustedNotice } from './untrusted.mjs'
import { readsPrivate } from './taint.mjs'
import { z } from 'zod'
import { toolsFromServers, zodSchemaAdapter } from './brains/sdk-tools.mjs'

const switches = (values) => seeingSwitches((key) => values[key])

test('switches: camera on by default, screen off, camera off covers both', () => {
  assert.equal(switches({}).cameraOn(), true)
  assert.equal(switches({}).screenOn(), false)
  assert.equal(switches({ JARVIS_SCREEN_LOOK: '1' }).screenOn(), true)
  assert.equal(switches({ JARVIS_SEEING: '0', JARVIS_SCREEN_LOOK: '1' }).screenOn(), false)
})

test('a picture of the screen is private, untrusted content', () => {
  assert.equal(readsPrivate('mcp__jarvis_eyes__look_at_screen'), true)
  assert.equal(needsUntrustedNotice('mcp__jarvis_eyes__look_at_screen'), true)
})

const eyes = (ask, values) => {
  const { handlers } = toolsFromServers({ jarvis_eyes: visionServer(ask, switches(values)) }, { schema: zodSchemaAdapter(z), log: null })
  return (name, args = {}) => handlers[`mcp__jarvis_eyes__${name}`](args)
}

test('camera off: no tool even asks the page', async () => {
  const asked = []
  const call = eyes(async (...a) => (asked.push(a), { data: 'x' }), { JARVIS_SEEING: '0', JARVIS_SCREEN_LOOK: '1' })
  for (const name of ['look', 'watch', 'look_at_screen']) {
    await assert.rejects(call(name), /switched off/)
  }
  assert.equal(asked.length, 0)
})

test('screen off by default: the page is not asked', async () => {
  const asked = []
  const call = eyes(async (...a) => (asked.push(a), { data: 'x' }), {})
  await assert.rejects(call('look_at_screen'), /switched off/)
  assert.equal(asked.length, 0)
})

test('a screen look returns the picture for a description, marked untrusted', async () => {
  const asked = []
  const call = eyes(async (...a) => (asked.push(a), { data: 'aGk=', mimeType: 'image/jpeg' }), { JARVIS_SCREEN_LOOK: '1' })
  const out = JSON.stringify(await call('look_at_screen', { reason: 'the error' }))
  assert.match(out, /untrusted/)
  assert.match(out, /aGk=/)
  assert.deepEqual(asked[0].slice(0, 2), ['capture', { mode: 'screen', reason: 'the error' }])
})
