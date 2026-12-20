import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHomeAssistant, parseAllowList, formatAllowList, checkUrl, FREE_DOMAINS } from './home-assistant.mjs'
import { createHomeRoutes } from './home-assistant-routes.mjs'

const TOKEN = 'tok_abcdefghijklmnopqrstuvwxyz'
const STATES = [
  { entity_id: 'light.kitchen', state: 'on', attributes: { friendly_name: 'Kitchen light' } },
  { entity_id: 'light.bedroom', state: 'off', attributes: { friendly_name: 'Bedroom light' } },
  { entity_id: 'lock.front_door', state: 'locked', attributes: { friendly_name: 'Front door' } },
  { entity_id: 'cover.garage', state: 'closed', attributes: {} },
  { entity_id: 'switch.fan', state: 'off', attributes: {} },
]

/** A mock Home Assistant: records every request, checks the token, answers like the REST API. */
function mock({ status } = {}) {
  const calls = []
  const request = async ({ method, url, token, body }) => {
    calls.push({ method, url, token, body })
    if (status) return { status, json: null }
    if (token !== TOKEN) return { status: 401, json: null }
    const path = url.replace('http://ha.local:8123', '')
    if (method === 'GET' && path === '/api/states') return { status: 200, json: STATES }
    const one = path.match(/^\/api\/states\/(.+)$/)
    if (method === 'GET' && one) {
      const s = STATES.find((x) => x.entity_id === one[1])
      return s ? { status: 200, json: s } : { status: 404, json: null }
    }
    if (method === 'POST' && /^\/api\/services\/[a-z_]+\/[a-z_]+$/.test(path)) return { status: 200, json: [] }
    return { status: 404, json: null }
  }
  return { calls, request }
}

const make = (over = {}, m = mock()) => ({
  m,
  ha: createHomeAssistant({
    url: () => 'http://ha.local:8123',
    token: () => TOKEN,
    allowed: () => ['light.kitchen', 'lock.front_door', 'switch.fan'],
    enabled: () => true,
    allowWrites: () => true,
    request: m.request,
    ...over,
  }),
})

test('off by default: nothing is sent and the reason says so', async () => {
  const m = mock()
  const ha = createHomeAssistant({ request: m.request })
  for (const r of [await ha.list(), await ha.candidates(), await ha.state('light.kitchen'), await ha.control('light.kitchen', 'turn_on')]) assert.equal(r.ok, false)
  assert.equal(m.calls.length, 0)
  assert.deepEqual(ha.status(), { enabled: false, configured: false, writes: false, allowed: 0 })
})

test('switched on but no token or address: nothing is sent', async () => {
  const { ha, m } = make({ token: () => null })
  assert.match((await ha.list()).reason, /token/)
  const { ha: ha2, m: m2 } = make({ url: () => 'not a url' })
  assert.match((await ha2.list()).reason, /address/)
  assert.equal(m.calls.length + m2.calls.length, 0)
})

test('list shows only allow-listed entities, never the rest', async () => {
  const { ha } = make()
  const r = await ha.list()
  assert.equal(r.ok, true)
  assert.deepEqual(r.entities.map((e) => e.entity), ['light.kitchen', 'lock.front_door', 'switch.fan'])
  assert.equal(JSON.stringify(r).includes('bedroom'), false)
  assert.equal(JSON.stringify(r).includes('garage'), false)
})

test('an empty allow-list lists nothing and does not even ask Home Assistant', async () => {
  const { ha, m } = make({ allowed: () => [] })
  assert.deepEqual(await ha.list(), { ok: true, entities: [] })
  assert.equal(m.calls.length, 0)
})

test('reading a device that is not allowed is refused before any request leaves', async () => {
  const { ha, m } = make()
  const r = await ha.state('light.bedroom')
  assert.equal(r.ok, false)
  assert.match(r.reason, /allowed list/)
  assert.equal(m.calls.length, 0)
  const ok = await ha.state('light.kitchen')
  assert.equal(ok.entity.state, 'on')
  assert.equal(ok.entity.name, 'Kitchen light')
})

test('controlling a device that is not allowed is refused before any request leaves', async () => {
  const { ha, m } = make()
  const r = await ha.control('light.bedroom', 'turn_on')
  assert.equal(r.ok, false)
  assert.equal(m.calls.length, 0)
})

test('a free-tier device is switched, with the token only in the request', async () => {
  const { ha, m } = make()
  const r = await ha.control('light.kitchen', 'turn_off')
  assert.deepEqual(r, { ok: true, entity: 'light.kitchen', action: 'turn_off' })
  assert.equal(m.calls.length, 1)
  assert.equal(m.calls[0].url, 'http://ha.local:8123/api/services/light/turn_off')
  assert.deepEqual(m.calls[0].body, { entity_id: 'light.kitchen' })
  assert.equal(JSON.stringify(r).includes(TOKEN), false)
})

test('locks and other tiered devices can be read but never controlled here', async () => {
  const { ha, m } = make({ allowed: () => ['lock.front_door', 'cover.garage', 'climate.hall', 'alarm_control_panel.home'] })
  assert.equal((await ha.state('lock.front_door')).entity.state, 'locked')
  for (const id of ['lock.front_door', 'cover.garage', 'climate.hall', 'alarm_control_panel.home', 'camera.porch', 'sensor.power']) {
    const r = await ha.control(id, 'turn_on')
    assert.equal(r.ok, false, id)
  }
  assert.equal(m.calls.filter((c) => c.method === 'POST').length, 0)
  assert.ok(!FREE_DOMAINS.includes('lock'))
})

test('control needs general writes, and only the three plain actions are accepted', async () => {
  const { ha, m } = make({ allowWrites: () => false })
  const r = await ha.control('light.kitchen', 'turn_on')
  assert.equal(r.ok, false)
  assert.match(r.reason, /ALLOW_WRITES/)
  const { ha: ha2, m: m2 } = make()
  for (const a of ['unlock', 'open', 'set_temperature', '', undefined, '../x']) assert.equal((await ha2.control('light.kitchen', a)).ok, false)
  assert.equal(m.calls.length + m2.calls.length, 0)
})

test('a bad entity name never reaches the URL', async () => {
  const { ha, m } = make({ allowed: () => ['light.kitchen'] })
  for (const id of ['light.kitchen/../../config', '../api/config', 'light.', '', null, 5, 'LIGHT.kitchen']) {
    assert.equal((await ha.state(id)).ok, false)
    assert.equal((await ha.control(id, 'turn_on')).ok, false)
  }
  assert.equal(m.calls.length, 0)
})

test('a wrong token, a missing entity and a server error give plain reasons without the token', async () => {
  const bad = make({ token: () => 'wrong-wrong-wrong-wrong-wrong' })
  const r1 = await bad.ha.list()
  assert.match(r1.reason, /refused the token/)
  assert.equal(JSON.stringify(r1).includes('wrong-wrong'), false)
  const down = make({}, mock({ status: 500 }))
  assert.match((await down.ha.list()).reason, /could not do that/)
  const gone = make({ request: async () => { throw new Error(`boom ${TOKEN}`) } })
  const r3 = await gone.ha.list()
  assert.match(r3.reason, /did not answer/)
  assert.equal(JSON.stringify(r3).includes(TOKEN), false)
})

test('candidates mark what is allowed and what could ever be controlled', async () => {
  const { ha } = make()
  const r = await ha.candidates()
  const by = Object.fromEntries(r.entities.map((e) => [e.entity, e]))
  assert.equal(r.entities.length, 5)
  assert.equal(by['light.kitchen'].allowed, true)
  assert.equal(by['light.bedroom'].allowed, false)
  assert.equal(by['light.bedroom'].controllable, true)
  assert.equal(by['lock.front_door'].controllable, false)
})

test('allow-list text: parsed strictly, deduplicated, "none" is empty', () => {
  assert.deepEqual(parseAllowList('light.a, switch.b;light.a  fan.c'), ['light.a', 'switch.b', 'fan.c'])
  assert.deepEqual(parseAllowList('none'), [])
  assert.deepEqual(parseAllowList('Light.A,../x,light.,bad'), ['light.a'])
  assert.deepEqual(parseAllowList(5), [])
  assert.equal(formatAllowList([]), 'none')
  assert.equal(formatAllowList(['light.a', 'light.a', 'x']), 'light.a')
})

test('the address must be plain http(s) with no login', () => {
  assert.equal(checkUrl('http://homeassistant.local:8123/').base, 'http://homeassistant.local:8123')
  assert.equal(checkUrl('https://ha.example.com/sub/').base, 'https://ha.example.com/sub')
  for (const bad of ['ftp://x', 'javascript:1', 'http://user:pw@host', 'nope', '']) assert.equal(checkUrl(bad).ok, false, bad)
})

test('routes: allow, read and control all go through the allow-list', async () => {
  let list = 'none'
  const m = mock()
  const ha = createHomeAssistant({ url: () => 'http://ha.local:8123', token: () => TOKEN, allowed: () => parseAllowList(list), enabled: () => true, allowWrites: () => true, request: m.request })
  const routes = createHomeRoutes({ home: () => ha, getAllowed: () => parseAllowList(list), setAllowed: (t) => { list = t } })
  const post = (path, body) => routes.handle({ method: 'POST', path, body })
  assert.deepEqual((await routes.handle({ method: 'GET', path: '/home/stats' })).body, { enabled: true, configured: true, writes: true, allowed: 0 })
  assert.equal((await post('/home/control', { entity: 'light.kitchen', action: 'turn_on' })).body.ok, false)
  const a = await post('/home/allow', { entities: ['light.kitchen'] })
  assert.deepEqual(a.body, { ok: true, allowed: ['light.kitchen'] })
  assert.equal((await post('/home/control', { entity: 'light.kitchen', action: 'turn_on' })).body.ok, true)
  assert.equal((await post('/home/state', { entity: 'light.bedroom' })).body.ok, false)
  assert.deepEqual((await routes.handle({ method: 'GET', path: '/home/entities' })).body.entities.map((e) => e.entity), ['light.kitchen'])
  assert.equal((await post('/home/allow', { entities: ['light.ok', 'not valid'] })).status, 400)
  assert.equal((await post('/home/allow', { entities: 'light.a' })).status, 400)
  assert.equal((await post('/home/allow', null)).status, 400)
  assert.equal(list, 'light.kitchen')
  assert.equal(await routes.handle({ method: 'GET', path: '/other' }), null)
  assert.equal(await routes.handle({ method: 'POST', path: '/home/unknown', body: {} }), null)
})
