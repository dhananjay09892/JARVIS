import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHomeAssistant } from './home-assistant.mjs'
import { createHomeRoutes } from './home-assistant-routes.mjs'
import { homeServer, homeToolHandlers } from './home-assistant-tools.mjs'
import { normaliseEntry } from './audit.mjs'
import { createPolicy, HOME_TOOL_NAMES, HOME_TOOL_SERVER } from './policy.mjs'
import { outboundKind, readsPrivate } from './taint.mjs'

const STATES = [
  { entity_id: 'light.kitchen', state: 'on', attributes: { friendly_name: 'Kitchen light' } },
  { entity_id: 'light.bedroom', state: 'off', attributes: { friendly_name: 'Bedroom light' } },
]
const request = async ({ method, url }) => {
  if (method === 'POST') return { status: 200, json: [] }
  const id = url.split('/api/states/')[1]
  return { status: 200, json: id ? STATES.find((s) => s.entity_id === id) : STATES }
}
const client = (over = {}) => createHomeAssistant({
  url: () => 'http://ha.local:8123',
  token: () => 'tok_abcdefghijklmnopqrstuvwxyz',
  allowed: () => ['light.kitchen'],
  enabled: () => true,
  allowWrites: () => true,
  request,
  ...over,
})
const NAME = `mcp__${HOME_TOOL_SERVER}__get_home_state`

test('the brain reads only allowed devices, as untrusted data', async () => {
  const ha = client()
  const h = homeToolHandlers(() => ha, () => true)
  const all = (await h.get_home_state({})).content[0].text
  assert.match(all, /untrusted/i)
  assert.match(all, /Kitchen light/)
  assert.doesNotMatch(all, /bedroom/i)
  assert.match((await h.get_home_state({ entity: 'light.kitchen' })).content[0].text, /Kitchen light/)
  const no = await h.get_home_state({ entity: 'light.bedroom' })
  assert.equal(no.isError, true)
  assert.doesNotMatch(no.content[0].text, /Bedroom light/)
})

test('switched off after the conversation started: the read is refused', async () => {
  const h = homeToolHandlers(() => client(), () => false)
  assert.equal((await h.get_home_state({})).isError, true)
})

test('policy: only the one read runs, with writes on or off, and never while frozen', () => {
  assert.deepEqual(HOME_TOOL_NAMES, ['get_home_state'])
  for (const allowWrites of [false, true]) {
    const p = createPolicy({ allowWrites })
    assert.equal(p.decideTool(NAME), true)
    assert.equal(p.decideTool(`mcp__${HOME_TOOL_SERVER}__turn_on`), false)
    assert.equal(p.decideTool(`mcp__${HOME_TOOL_SERVER}__get_and_unlock`), false)
  }
  assert.equal(createPolicy({ allowWrites: true, isFrozen: () => true }).decideTool(NAME), false)
  assert.ok(homeServer(() => client(), () => true))
})

test('the read is private, and an entity name is not taken for a web address', () => {
  assert.equal(readsPrivate(NAME), true)
  assert.equal(outboundKind(NAME, { entity: 'light.kitchen' }), 'none')
})

test('every control call is recorded, done or refused, without the token', async () => {
  const log = []
  const ha = client({ audit: (e) => log.push(e) })
  await ha.control('light.kitchen', 'turn_on')
  await ha.control('light.bedroom', 'turn_off')
  await ha.control('light.kitchen', 'explode')
  assert.deepEqual(log.map((e) => [e.entity, e.action, e.state]), [
    ['light.kitchen', 'turn_on', 'done'],
    ['light.bedroom', 'turn_off', 'refused'],
    ['light.kitchen', 'other', 'refused'],
  ])
  assert.doesNotMatch(JSON.stringify(log), /tok_/)
  assert.equal(normaliseEntry(log[0]).entity, 'light.kitchen')
  assert.equal(normaliseEntry({ ...log[0], entity: 'has a space' }).entity, 'unknown')
})

test('a log that throws does not change the answer', async () => {
  const ha = client({ audit: () => { throw new Error('disk full') } })
  assert.equal((await ha.control('light.kitchen', 'toggle')).ok, true)
})

test('the page can list devices with POST', async () => {
  const ha = client()
  const routes = createHomeRoutes({ home: () => ha })
  const out = await routes.handle({ method: 'POST', path: '/home/candidates', body: {} })
  assert.equal(out.body.entities.length, 2)
})
