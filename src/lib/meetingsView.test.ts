import { test } from 'node:test'
import assert from 'node:assert/strict'
import { briefHeading, followUpStateText, canStart, keepDaysProblem, meetingStatsText, minutesRowText } from './meetingsView.ts'
// @ts-expect-error plain JS bridge module, no type declarations
import { REGISTRY } from '../../bridge/settings-registry.mjs'
// @ts-expect-error plain JS bridge module, no type declarations
import { minutesAccuracy } from '../../bridge/meeting-capture.mjs'
// @ts-expect-error plain JS bridge module, no type declarations
import { LABELLED_CALL } from '../../bridge/meeting-selfcheck.mjs'

test('keep days agree with the bridge setting pattern', () => {
  const def = (REGISTRY as { id: string; pattern?: RegExp }[]).find((s) => s.id === 'JARVIS_MEETINGS_KEEP_DAYS')!
  for (const v of ['1', '30', '365', '0', '366', '', 'x', '1.5', '-3', '1000', ' 7 ']) {
    assert.equal(keepDaysProblem(v) === null, def.pattern!.test(v.trim()), JSON.stringify(v))
  }
})

test('Start needs the switch, the notice shown, the consent box, and no meeting running', () => {
  const ok = { enabled: true, noticeShown: true, consent: true, capturing: false }
  assert.equal(canStart(ok), true)
  for (const k of ['enabled', 'noticeShown', 'consent'] as const) assert.equal(canStart({ ...ok, [k]: false }), false, k)
  assert.equal(canStart({ ...ok, capturing: true }), false)
})

test('minutes rows and the Diagnostics line show counts only', () => {
  assert.equal(minutesRowText({ id: 'x', title: 'Sync', startedAt: 0, endedAt: 1, decisions: 1, actions: 3, pending: 2 }), 'Sync · 1 decision · 3 actions (2 waiting)')
  assert.equal(minutesRowText({ id: 'x', title: 'Sync', startedAt: 0, endedAt: 1, decisions: 0, actions: 0, pending: 0 }), 'Sync · 0 decisions · 0 actions')
  assert.equal(meetingStatsText(null), 'off')
  assert.equal(meetingStatsText({ enabled: false }), 'off')
  const accuracy = minutesAccuracy(LABELLED_CALL)
  const line = meetingStatsText({ enabled: true, saved: 2, capturing: null, accuracy })
  assert.match(line, /^idle · 2 saved · action items 3\/3 on the test call \(100% found, 100% right\)$/)
  assert.match(meetingStatsText({ enabled: true, saved: 0, capturing: { id: 'a', title: 'secret title', startedAt: 0, lines: 4 } }), /^capturing, 4 lines · 0 saved$/)
})

test('summary mode choices agree with the bridge setting', async () => {
  const { parseSummaryMode, SUMMARY_MODE_LABELS } = await import('./meetingsView.ts')
  const def = (REGISTRY as { id: string; options?: string[]; default?: string }[]).find((s) => s.id === 'JARVIS_MEETINGS_SUMMARY')!
  assert.deepEqual(Object.keys(SUMMARY_MODE_LABELS), def.options)
  assert.equal(def.default, 'off')
  assert.equal(parseSummaryMode('cloud'), 'cloud')
  assert.equal(parseSummaryMode('weird'), 'off')
  assert.equal(parseSummaryMode(undefined), 'off')
})

test('speaker labels and usable lines', async () => {
  const { speakerLabel, usableLine } = await import('./meetingsView.ts')
  assert.equal(speakerLabel({ speaker: { name: ' Asha ' } }), 'Asha')
  assert.equal(speakerLabel({ speaker: null }), 'Unknown')
  assert.equal(speakerLabel(null), 'Unknown')
  assert.equal(usableLine('  Ship  on Friday '), 'Ship on Friday')
  assert.equal(usableLine('...'), null)
  assert.equal(usableLine(''), null)
  assert.equal(usableLine(5), null)
})

test('call sound is labelled as the far side and never uses speaker ID', async () => {
  const { sourceLabel, FAR_SIDE_LABEL } = await import('./meetingsView.ts')
  assert.equal(sourceLabel('system', { speaker: { name: 'Asha' } }), FAR_SIDE_LABEL)
  assert.equal(sourceLabel('system', null), 'Far side')
  assert.equal(sourceLabel('mic', { speaker: { name: 'Asha' } }), 'Asha')
  assert.equal(sourceLabel('mic', null), 'Unknown')
})

test('speech-to-text choices agree with the bridge setting and route each piece', async () => {
  const { parseSttMode, STT_MODE_LABELS, sttRequest, localSttProblem } = await import('./meetingsView.ts')
  const def = (REGISTRY as { id: string; options?: string[]; default?: string }[]).find((s) => s.id === 'JARVIS_MEETINGS_STT')!
  assert.deepEqual(Object.keys(STT_MODE_LABELS), def.options)
  assert.equal(def.default, 'cloud')
  assert.equal(parseSttMode('local'), 'local')
  assert.equal(parseSttMode('x'), 'cloud')
  assert.deepEqual(sttRequest('cloud', { type: 'audio/ogg' }, null), { path: '/stt', contentType: 'audio/ogg' })
  assert.equal(sttRequest('cloud', { type: '' }, null)?.contentType, 'audio/webm')
  assert.deepEqual(sttRequest('local', { type: 'audio/webm' }, new Uint8Array(4)), { path: '/meetings/stt', contentType: 'application/octet-stream' })
  assert.equal(sttRequest('local', { type: 'audio/webm' }, null), null, 'never falls back to the cloud when the sound cannot be read')
  assert.equal(localSttProblem({ mode: 'local', local: { available: true, folder: '/f' } }), null)
  assert.match(localSttProblem({ mode: 'local', local: { available: false, folder: '/f', reason: 'Put model.bin in /f' } }) ?? '', /model\.bin/)
  assert.match(localSttProblem(null) ?? '', /Could not check/)
})

test('brief headings say when a meeting starts', () => {
  const now = 1_000_000_000
  assert.equal(briefHeading({ title: 'Sync', start: now + 10 * 60_000 }, now), 'Sync · in 10 min')
  assert.equal(briefHeading({ title: 'Sync', start: now - 60_000 }, now), 'Sync · now')
  assert.equal(briefHeading({ title: 'Sync', start: now + 90 * 60_000 }, now), 'Sync · in 1.5 h')
  assert.equal(briefHeading({ title: 'Sync', start: null }, now), 'Sync')
})

test('follow-up states never claim a message was sent unless it was', () => {
  assert.match(followUpStateText('pending'), /Waiting/)
  assert.match(followUpStateText(undefined), /Waiting/)
  assert.match(followUpStateText('approved'), /not sent/)
  assert.equal(followUpStateText('sent'), 'Sent.')
})
