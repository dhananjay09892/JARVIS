import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GRADES, canApproveDraft, canSendDraft, draftStateText, noteIdFor, parseUrls, workStatsText } from './workView.ts'
// @ts-expect-error plain JS bridge module, no type declarations
import { MAX_URLS as BRIDGE_MAX_URLS, MAX_NOTE_ID as BRIDGE_MAX_NOTE_ID } from '../../bridge/work-desk.mjs'

test('limits agree with the bridge', async () => {
  const v = await import('./workView.ts')
  assert.equal(v.MAX_URLS, BRIDGE_MAX_URLS)
  assert.equal(v.MAX_NOTE_ID, BRIDGE_MAX_NOTE_ID)
})

test('addresses: http(s) only, no repeats, at most six, and rejects are counted', () => {
  const r = parseUrls('https://a.example/x\nhttps://a.example/x, ftp://b.example file:///etc/passwd javascript:alert(1) notaurl http://c.example')
  assert.deepEqual(r.urls, ['https://a.example/x', 'http://c.example/'])
  assert.equal(r.rejected, 4)
  const many = parseUrls(Array.from({ length: 9 }, (_, i) => `https://s${i}.example`).join(' '))
  assert.equal(many.urls.length, 6)
  assert.equal(many.rejected, 3)
  assert.deepEqual(parseUrls('   '), { urls: [], rejected: 0 })
})

test('a note id is trimmed, clean and short', () => {
  assert.equal(noteIdFor('  Week 3\u0000 notes \n'), 'Week 3  notes')
  assert.equal(noteIdFor('x'.repeat(300)).length, 120)
})

test('the counts line shows numbers only', () => {
  assert.equal(workStatsText(null), 'off')
  assert.equal(workStatsText({ enabled: false, cards: 5 }), 'off')
  assert.equal(workStatsText({ enabled: true, cards: 1, due: 1, samples: 1, approvedSamples: 0, drafts: 2 }), '1 card (1 due) · 0 of 1 style sample approved · 2 drafts held')
  assert.equal(workStatsText({ enabled: true }), '0 cards (0 due) · 0 of 0 style samples approved · 0 drafts held')
})

test('a draft is approved only while waiting and non-empty; nothing here sends', () => {
  assert.equal(canApproveDraft({ state: 'pending' }, 'Hi'), true)
  assert.equal(canApproveDraft({ state: 'pending' }, '  '), false)
  assert.equal(canApproveDraft({ state: 'approved' }, 'Hi'), false)
  assert.equal(canApproveDraft({ state: 'sent' }, 'Hi'), false)
  assert.match(draftStateText('approved'), /exact text/)
  assert.equal(draftStateText('pending'), 'waiting for you')
})

test('grade buttons are all grades the bridge accepts (0 to 5)', () => {
  for (const g of GRADES) assert.ok(Number.isInteger(g.grade) && g.grade >= 0 && g.grade <= 5)
})

test('Send is offered only for an approved, unedited draft with a target', () => {
  const d = { state: 'approved' as const, text: 'Hi' }
  assert.equal(canSendDraft(d, 'Hi', 1), true)
  assert.equal(canSendDraft(d, 'Hi!', 1), false)
  assert.equal(canSendDraft(d, 'Hi', 0), false)
  assert.equal(canSendDraft({ state: 'pending', text: 'Hi' }, 'Hi', 1), false)
  assert.equal(canSendDraft({ state: 'sent', text: 'Hi' }, 'Hi', 1), false)
})
