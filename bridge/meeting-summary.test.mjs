import test from 'node:test'
import assert from 'node:assert/strict'
import { createMeetingCapture, NOTICE_ID } from './meeting-capture.mjs'
import { finishMeeting } from './meeting-summary.mjs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const make = () => createMeetingCapture({ dir: mkdtempSync(join(tmpdir(), 'mtg-')), enabled: () => true, keepDays: () => 30 })
const begin = (mc, extra = {}) => {
  const s = mc.start({ noticeId: NOTICE_ID, noticeShown: true, consentConfirmed: true, title: 'Sync', ...extra })
  mc.addSegment(s.id, { speaker: 'Asha', text: 'We decided to ship on Friday.' })
  mc.addSegment(s.id, { speaker: 'Ben', text: 'I will send the notes to the team.' })
  return s.id
}

test('mode off: minutes only, the model is never asked', async () => {
  const mc = make(); const id = begin(mc); let asked = 0
  const r = await finishMeeting({ capture: mc, id, mode: 'off', ask: async () => { asked++; return 'x' } })
  assert.equal(r.ok, true); assert.equal(asked, 0); assert.equal(r.summary, undefined); assert.equal(r.minutes.modelSummary, undefined)
})

test('cloud mode: a labelled model summary is attached and saved', async () => {
  const mc = make(); const id = begin(mc)
  const r = await finishMeeting({ capture: mc, id, mode: 'cloud', ask: async (p) => { assert.match(p, /Asha: We decided/); return 'They chose Friday.' } })
  assert.equal(r.summary.ok, true); assert.equal(r.minutes.modelSummary, 'They chose Friday.')
  assert.equal(mc.get(r.minutes.id).modelSummary, 'They chose Friday.')
})

test('local mode with a cloud brain, and restricted meetings in cloud mode, never ask', async () => {
  for (const [mode, extra] of [['local', {}], ['cloud', { restricted: true }]]) {
    const mc = make(); const id = begin(mc, extra); let asked = 0
    const r = await finishMeeting({ capture: mc, id, mode, ask: async () => { asked++; return 'x' } })
    assert.equal(asked, 0); assert.equal(r.ok, true); assert.equal(r.summary.ok, false); assert.ok(r.minutes.id)
    assert.equal(mc.get(r.minutes.id).modelSummary, undefined)
  }
})

test('a failing model still leaves the plain minutes saved', async () => {
  const mc = make(); const id = begin(mc)
  const r = await finishMeeting({ capture: mc, id, mode: 'cloud', ask: async () => { throw new Error('boom') } })
  assert.equal(r.ok, true); assert.equal(r.summary.ok, false); assert.ok(mc.get(r.minutes.id))
})

test('ending an unknown meeting fails without asking', async () => {
  const mc = make(); let asked = 0
  const r = await finishMeeting({ capture: mc, id: 'nope', mode: 'cloud', ask: async () => { asked++; return 'x' } })
  assert.equal(r.ok, false); assert.equal(asked, 0)
})
