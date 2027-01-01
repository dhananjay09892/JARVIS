// Settings → Smart home: the screen's helpers, and a round trip through the real
// client and routes with a mock Home Assistant. No network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHomeAssistant, parseAllowList } from '../../bridge/home-assistant.mjs'
import { createHomeRoutes } from '../../bridge/home-assistant-routes.mjs'
import {
  addressValue, allowedFrom, connectedText, deviceLine, matching, MAX_ALLOWED_DEVICES, missingFrom, togglePick, type HomeDevice,
} from './homeView.ts'

const STATES = [
  { entity_id: 'light.kitchen', state: 'on', attributes: { friendly_name: 'Kitchen light' } },
  { entity_id: 'lock.front_door', state: 'locked', attributes: { friendly_name: 'Front door' } },
]

test('connect, pick and save: the screen only shows what was allowed as allowed', async () => {
  let saved = 'none'
  const home = createHomeAssistant({
    url: () => 'http://ha.local:8123',
    token: () => 'tok_abcdefghijklmnopqrstuvwxyz',
    allowed: () => parseAllowList(saved),
    enabled: () => true,
    request: async () => ({ status: 200, json: STATES }),
  })
  const routes = createHomeRoutes({ home: () => home, getAllowed: () => parseAllowList(saved), setAllowed: (t: string) => { saved = t } })
  const post = async (path: string, body: object) => (await routes.handle({ method: 'POST', path, body }))!.body as { ok: boolean; entities: HomeDevice[] }

  const first = await post('/home/candidates', {})
  assert.match(connectedText(first.entities), /2 entities; 1 of them/)
  assert.equal((await post('/home/allow', { entities: togglePick(allowedFrom(saved), 'light.kitchen') })).ok, true)
  assert.deepEqual(allowedFrom(saved), ['light.kitchen'])
  const after = await post('/home/candidates', {})
  assert.deepEqual(after.entities.map((e) => [e.entity, e.allowed]), [['light.kitchen', true], ['lock.front_door', false]])
  assert.match(deviceLine(after.entities[1]), /Front door \(lock\.front_door\) · locked · read only/)
})

test('helpers', () => {
  assert.equal(addressValue('  '), 'none')
  assert.equal(addressValue(' http://ha.local:8123/ '), 'http://ha.local:8123')
  assert.deepEqual(allowedFrom('none'), [])
  assert.deepEqual(allowedFrom(undefined), [])
  assert.deepEqual(togglePick(['a.b'], 'a.b'), [])
  const devices: HomeDevice[] = [{ entity: 'switch.fan', domain: 'switch', name: 'Ceiling', state: 'off', allowed: false, controllable: true }]
  assert.equal(matching(devices, 'CEIL').length, 1)
  assert.equal(matching(devices, 'fan').length, 1)
  assert.equal(matching(devices, 'door').length, 0)
  assert.deepEqual(missingFrom(['switch.fan', 'light.gone'], devices), ['light.gone'])
  assert.equal(MAX_ALLOWED_DEVICES, 200)
})
