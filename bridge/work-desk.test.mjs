import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorkDesk, pageText, WORK_SETTINGS, REMINDER_EVERY_MS } from './work-desk.mjs'
import { createWorkRoutes } from './work-routes.mjs'

const PAGE_A = '<html><head><title>Alpha</title><script>evil()</script></head><body><p>The tower is 330 metres tall.</p></body></html>'
const PAGE_B = '<html><head><title>Beta</title></head><body><p>The tower is 300 metres tall.</p></body></html>'
const pages = { 'https://a.example/x': PAGE_A, 'https://b.example/y': PAGE_B }
const fetchPage = async (u) => { if (!pages[u]) throw new Error('nope'); return { text: pages[u], url: u } }

function model(req) {
  const p = req.prompt
  if (/Outline, as short bullet points/.test(p)) return '- hello\n- thanks'
  if (/Write the draft for/.test(p)) return 'Hi Sam, thanks a lot.'
  if (/Revise the draft/.test(p)) return 'Hi Sam, thanks so much.'
  if (/quiz cards/.test(req.system)) return JSON.stringify({ cards: [{ question: 'Height?', answer: '330 m', quote: 'tower is 330 metres' }, { question: 'Fake', answer: 'x', quote: 'never in the note at all' }] })
  const m = /tower is (\d+) metres tall/.exec(p)
  return JSON.stringify({ claims: [{ topic: 'tower height', value: `${m?.[1]} m`, quote: `The tower is ${m?.[1]} metres tall.` }] })
}

function setup(over = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'work-'))
  let t = 10 * 86_400_000
  const submitted = []
  let on = over.on ?? true
  const sent = []
  const sendMessage = over.sendMessage ?? (async (m) => { sent.push(m); return { sent: true } })
  const desk = createWorkDesk({ dir, enabled: () => on, generate: async (r) => model(r), fetchPage, notifier: { submit: (n) => submitted.push(n) }, sendTargets: () => [{ id: 'hook', name: 'My hook', host: 'hooks.example' }], sendMessage: over.noSender ? null : sendMessage, now: () => t })
  return { dir, desk, submitted, sent, advance: (ms) => { t += ms }, set: (v) => { on = v }, done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('setting id', () => assert.equal(WORK_SETTINGS.enabled, 'JARVIS_WORK'))

test('pageText drops scripts and tags', () => {
  assert.equal(pageText('<p>a&amp;b</p><script>x()</script><style>.a{}</style> c'), 'a&b c')
})

test('everything refuses while switched off', async () => {
  const s = setup({ on: false })
  try {
    assert.equal((await s.desk.research({ question: 'q', urls: ['https://a.example/x'] })).ok, false)
    assert.equal(s.desk.addSample('x'.repeat(40)).ok, false)
    assert.equal((await s.desk.draft({ brief: 'b', to: 'Sam' })).ok, false)
    assert.equal((await s.desk.addNotes([{ id: 'n', text: 'abc' }])).ok, false)
    assert.equal(s.desk.tick(), 0)
    assert.deepEqual(readdirSync(s.dir), [])
  } finally { s.done() }
})

test('research end to end: cited report, contradiction flagged, saved to a file', async () => {
  const s = setup()
  try {
    const out = await s.desk.research({ question: 'How tall is the tower?', urls: ['https://a.example/x', 'https://b.example/y', 'https://dead.example/'] })
    assert.equal(out.ok, true)
    assert.equal(out.unreachable, 1)
    assert.equal(out.contradictions.length, 1)
    assert.match(out.markdown, /https:\/\/a\.example\/x/)
    assert.ok(out.file)
    assert.ok(readdirSync(join(s.dir, 'research')).length === 1)
    assert.equal((await s.desk.research({ question: 'q', urls: [] })).ok, false)
    assert.equal((await s.desk.research({ question: '', urls: ['https://a.example/x'] })).ok, false)
  } finally { s.done() }
})

test('style samples count only once approved; they persist; forget removes them', async () => {
  const s = setup()
  try {
    const text = "Hey Sam,\nthanks, I'm glad it's sorted!\nCheers"
    const { sample } = s.desk.addSample(text)
    assert.equal(s.desk.addSample(text).ok, false)
    assert.equal(s.desk.profile().samples, 0)
    s.desk.approveSample(sample.id)
    assert.equal(s.desk.profile().samples, 1)
    const again = createWorkDesk({ dir: s.dir, enabled: () => true, generate: async () => '', fetchPage })
    assert.equal(again.profile().samples, 1)
    assert.equal(s.desk.addSample('short').ok, false)
    s.desk.forgetSamples()
    assert.equal(s.desk.samples().length, 0)
  } finally { s.done() }
})

test('a draft is held, revised, and approved only for the exact text; nothing sends by itself', async () => {
  const s = setup()
  try {
    const out = await s.desk.draft({ brief: 'thank Sam', to: 'Sam', feedback: ['warmer'] })
    assert.equal(out.ok, true)
    assert.equal(out.draft.state, 'pending')
    assert.equal(out.draft.text, 'Hi Sam, thanks so much.')
    assert.equal(s.desk.approveDraft(out.draft.id, 'something else').ok, false)
    assert.equal(s.desk.approveDraft(out.draft.id, out.draft.text).draft.state, 'approved')
    assert.equal(s.desk.reviseDraft(out.draft.id, 'Edited.').draft.state, 'pending')
    assert.equal(s.desk.drafts().length, 1)
        assert.equal((await s.desk.draft({ brief: '', to: 'x' })).ok, false)
  } finally { s.done() }
})

test('study: cards from notes keep only quoted facts, are graded, and remind once a day', async () => {
  const s = setup()
  try {
    const r = await s.desk.addNotes([{ id: 'tower', text: 'The tower is 330 metres tall and old.' }])
    assert.deepEqual([r.added, r.dropped], [1, 1])
    assert.equal(s.desk.due().cards.length, 1)
    assert.equal(s.desk.tick(), 1)
    assert.equal(s.submitted[0].urgency, 'info')
    assert.equal(s.desk.tick(), 0)
    s.advance(REMINDER_EVERY_MS + 1)
    assert.equal(s.desk.tick(), 1)
    const [card] = s.desk.due().cards
    assert.equal(s.desk.grade(card.id, 5).ok, true)
    assert.equal(s.desk.grade(card.id, 'x').ok, false)
    assert.equal(s.desk.grade('nope', 3).ok, false)
    assert.equal(s.desk.due().cards.length, 0)
    s.advance(REMINDER_EVERY_MS * 2)
    assert.equal(s.desk.tick(), s.desk.due().cards.length ? 1 : 0)
    assert.equal(s.desk.forgetNote('tower').removed, 1)
    assert.equal(s.desk.stats().cards, 0)
  } finally { s.done() }
})

test('routes: unknown paths pass through, writes honour the kill switch, forgetting always works, no send route', async () => {
  const s = setup()
  try {
    let frozen = null
    const routes = createWorkRoutes({ desk: s.desk, gate: () => frozen })
    assert.equal(await routes.handle({ method: 'GET', path: '/other' }), null)
    assert.equal((await routes.handle({ method: 'GET', path: '/work/stats' })).status, 200)
    assert.equal((await routes.handle({ method: 'POST', path: '/work/samples', body: null })).status, 400)
    assert.equal((await routes.handle({ method: 'POST', path: '/work/draft/send', body: {} })).body.ok, false)
    assert.equal((await routes.handle({ method: 'GET', path: '/work/send-targets' })).body.targets[0].id, 'hook')
    frozen = 'frozen'
    assert.equal((await routes.handle({ method: 'POST', path: '/work/draft/send', body: { id: 'd1', target: 'hook' } })).status, 423)
    frozen = null
    assert.equal((await routes.handle({ method: 'POST', path: '/work/research', body: { question: 'How tall?', urls: ['https://a.example/x'] } })).body.ok, true)
    frozen = 'frozen'
    assert.equal((await routes.handle({ method: 'POST', path: '/work/research', body: { question: 'q', urls: ['https://a.example/x'] } })).status, 423)
    assert.equal((await routes.handle({ method: 'POST', path: '/work/samples/forget', body: {} })).status, 200)
    assert.equal((await routes.handle({ method: 'POST', path: '/work/study/forget', body: { noteId: 'x' } })).status, 200)
  } finally { s.done() }
})

async function approved(s, text) {
  const out = await s.desk.draft({ brief: 'thank Sam', to: 'Sam' })
  if (text) s.desk.reviseDraft(out.draft.id, text)
  const cur = s.desk.drafts()[0]
  s.desk.approveDraft(cur.id, cur.text)
  return cur.id
}

test('send: only an approved draft, only to a listed target, once', async () => {
  const s = setup()
  try {
    const out = await s.desk.draft({ brief: 'thank Sam', to: 'Sam' })
    const id = out.draft.id
    assert.match((await s.desk.sendDraft(id, 'hook')).reason, /Approve the draft first/)
    s.desk.approveDraft(id, out.draft.text)
    assert.match((await s.desk.sendDraft(id, 'other')).reason, /send targets/)
    assert.match((await s.desk.sendDraft('nope', 'hook')).reason, /No such draft/)
    s.desk.reviseDraft(id, 'Edited after approval.')
    assert.match((await s.desk.sendDraft(id, 'hook')).reason, /Approve the draft first/)
    assert.equal(s.sent.length, 0)
    const cur = s.desk.drafts()[0]
    s.desk.approveDraft(id, cur.text)
    const r = await s.desk.sendDraft(id, 'hook')
    assert.equal(r.ok, true)
    assert.equal(r.draft.state, 'sent')
    assert.deepEqual(s.sent, [{ target: 'hook', text: 'Edited after approval.' }])
    assert.match((await s.desk.sendDraft(id, 'hook')).reason, /Already sent/)
    assert.equal(s.sent.length, 1)
  } finally { s.done() }
})

test('send: a refused or failed send leaves the draft approved, not sent', async () => {
  for (const sendMessage of [async () => ({ sent: false, reason: 'The send was not approved.' }), async () => { throw new Error('boom') }]) {
    const s = setup({ sendMessage })
    try {
      const id = await approved(s)
      const r = await s.desk.sendDraft(id, 'hook')
      assert.equal(r.ok, false)
      assert.ok(r.reason)
      assert.equal(s.desk.drafts()[0].state, 'approved')
    } finally { s.done() }
  }
})

test('send: refuses with no sender, when switched off, and for over-long text', async () => {
  const none = setup({ noSender: true })
  try {
    const id = await approved(none)
    assert.match((await none.desk.sendDraft(id, 'hook')).reason, /not set up/)
    assert.deepEqual(none.desk.sendTargets().targets, [])
  } finally { none.done() }
  const long = setup()
  try {
    const id = await approved(long, 'x'.repeat(4001))
    assert.match((await long.desk.sendDraft(id, 'hook')).reason, /over 4000/)
    assert.equal(long.sent.length, 0)
    long.set(false)
    assert.equal((await long.desk.sendDraft(id, 'hook')).ok, false)
    assert.deepEqual(long.desk.sendTargets().targets, [])
  } finally { long.done() }
})

test('research with no addresses: refuses without a search key, never searches', async () => {
  const s = setup()
  try {
    const out = await s.desk.research({ question: 'How tall is the tower?', urls: [] })
    assert.equal(out.ok, false)
    assert.match(out.reason, /web search key/)
    assert.equal(s.desk.stats().searchConfigured, false)
  } finally { s.done() }
})

test('research with no addresses finds pages by web search and reads them through the fetcher', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'work-'))
  const asked = []
  const webSearch = { configured: () => true, find: async (q, n) => { asked.push([q, n]); return ['https://a.example/x', 'https://b.example/y', 'https://dead.example/'] } }
  const desk = createWorkDesk({ dir, enabled: () => true, generate: async (r) => model(r), fetchPage, webSearch })
  try {
    const out = await desk.research({ question: 'How tall is the tower?', urls: [] })
    assert.equal(out.ok, true)
    assert.equal(out.searched, true)
    assert.equal(out.unreachable, 1)
    assert.match(out.markdown, /https:\/\/a\.example\/x/)
    assert.deepEqual(asked, [['How tall is the tower?', 6]])
    assert.equal(desk.stats().searchConfigured, true)
    // named pages win: no search is made
    const named = await desk.research({ question: 'How tall is the tower?', urls: ['https://a.example/x'] })
    assert.equal(named.searched, false)
    assert.equal(asked.length, 1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a failing or empty web search gives a plain reason', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'work-'))
  try {
    const bad = createWorkDesk({ dir, enabled: () => true, generate: async (r) => model(r), fetchPage, webSearch: { configured: () => true, find: async () => { throw new Error('boom key-secret') } } })
    const r1 = await bad.research({ question: 'q', urls: [] })
    assert.equal(r1.ok, false)
    assert.doesNotMatch(r1.reason, /secret/)
    const none = createWorkDesk({ dir, enabled: () => true, generate: async (r) => model(r), fetchPage, webSearch: { configured: () => true, find: async () => [] } })
    assert.match((await none.research({ question: 'q', urls: [] })).reason, /no pages/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
