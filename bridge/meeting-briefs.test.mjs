// Plan 33 phase 3 (Q98): pre-meeting briefs at T-10 minutes and follow-up drafts that wait for approval.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  attendeesOf, buildBrief, briefText, createFollowUps, createMeetingBriefs, followUpFrom, timedStart, LEAD_MS,
} from './meeting-briefs.mjs'
import { createBus } from './bus.mjs'
import { createNotifier } from './notify-policy.mjs'

const at = (h, m = 0, day = 10) => new Date(2026, 10, day, h, m).getTime()
const iso = (ms) => new Date(ms).toISOString()
const NOW = at(9, 50)
const quiet = { warn() {}, error() {} }
const flush = () => new Promise((r) => setImmediate(r))

const entry = (id, title, start, o = {}) => ({
  id, title, createdAt: 1, updatedAt: 1,
  text: o.text ?? 'Attendees: Priya Shah <priya@example.com> (accepted), Sam Lee <sam@example.com>, lena@example.com (tentative)',
  meta: { status: 'confirmed', start: iso(start), end: iso(start + 3_600_000), allDay: false, ...o.meta },
})
const MINUTES = {
  id: 'm1', title: 'Launch sync', startedAt: at(9, 0, 3), endedAt: at(10, 0, 3), participants: ['Priya', 'Sam'], speakers: ['Priya', 'Sam'],
  decisions: ['We decided to go with the monthly plan.'],
  actions: [
    { id: 'a1', state: 'approved', text: 'send the pricing page draft', owner: 'Sam', due: 'Friday' },
    { id: 'a2', state: 'pending', text: 'book the launch room', owner: 'Lena' },
    { id: 'a3', state: 'dismissed', text: 'buy cake' },
  ],
}
const MAIL = [
  { id: 'g1', title: 'Pricing page copy', author: 'Priya Shah <priya@example.com>', updatedAt: at(8, 0, 9), meta: { labels: 'INBOX' } },
  { id: 'g2', title: 'Spammy offer', author: 'Priya Shah <priya@example.com>', updatedAt: at(8, 0, 9), meta: { labels: 'SPAM' } },
  { id: 'g3', title: 'Unrelated', author: 'Nobody <nobody@example.com>', updatedAt: at(8, 0, 9), meta: {} },
]
const TASKS = [
  { id: 't1', title: 'Review launch budget', text: '', meta: { due: '2026-11-12' } },
  { id: 't2', title: 'Water plants', text: '', meta: {} },
  { id: 't3', title: 'Launch checklist done', text: '', meta: { status: 'completed' } },
]

function fakeStore(docsBy) {
  return { recent: (id) => docsBy[id] ?? [] }
}

test('attendees are read without replies, duplicates or the "and N more" tail', () => {
  const list = attendeesOf(entry('e', 'x', at(10)))
  assert.deepEqual(list, [
    { name: 'Priya Shah', email: 'priya@example.com' },
    { name: 'Sam Lee', email: 'sam@example.com' },
    { name: 'lena@example.com' },
  ].map((a) => (a.name === 'lena@example.com' ? { name: a.name, email: a.name } : a)))
  assert.deepEqual(attendeesOf({ text: 'Where: here' }), [])
  assert.equal(attendeesOf({ text: 'Attendees: A, B and 4 more' }).length, 2)
})

test('timedStart ignores all-day, cancelled and declined entries', () => {
  assert.equal(timedStart(entry('e', 'x', at(10))), at(10))
  assert.equal(timedStart(entry('e', 'x', at(10), { meta: { allDay: true } })), null)
  assert.equal(timedStart(entry('e', 'x', at(10), { meta: { status: 'cancelled' } })), null)
  assert.equal(timedStart(entry('e', 'x', at(10), { meta: { myResponse: 'declined' } })), null)
  assert.equal(timedStart(entry('e', 'Cancelled: x', at(10))), null)
})

test('a brief has attendees, last interactions, open items and exactly three talking points', () => {
  const brief = buildBrief(entry('e', 'Launch review', at(10)), { mail: MAIL, tasks: TASKS, minutes: [MINUTES], notes: [], now: NOW })
  assert.deepEqual(brief.attendees.map((a) => a.name), ['Priya Shah', 'Sam Lee', 'lena@example.com'])
  assert.deepEqual(brief.interactions.map((i) => [i.kind, i.text]), [['mail', 'Pricing page copy'], ['meeting', 'Launch sync']])
  const open = brief.openItems.map((i) => i.text)
  assert.ok(open.includes('send the pricing page draft') && open.includes('book the launch room') && open.includes('Review launch budget'))
  assert.ok(!open.includes('buy cake') && !open.includes('Water plants') && !open.includes('Launch checklist done'))
  assert.equal(brief.talkingPoints.length, 3)
  assert.match(brief.talkingPoints[0], /^Ask about: /)
  assert.match(briefText(brief), /Talking points: 1\. .* 2\. .* 3\. /)
})

test('a brief with nothing known still gives three talking points and says so', () => {
  const brief = buildBrief(entry('e', 'Coffee', at(10), { text: 'Where: café' }), { now: NOW })
  assert.equal(brief.talkingPoints.length, 3)
  assert.match(briefText(brief), /No attendee list/)
  assert.match(briefText(brief), /Nothing open/)
})

function setup({ docs, enabled = () => true, minutes = () => [MINUTES] } = {}) {
  let clock = NOW
  const bus = createBus()
  const created = []
  bus.subscribe('notification.created', (e) => created.push(e.payload))
  const notifier = createNotifier({ bus, now: () => clock, quietHours: () => 'off', log: quiet })
  const briefs = createMeetingBriefs({
    store: fakeStore({ gcalendar: docs, gmail: MAIL, google_tasks: TASKS }),
    notifier, minutes, enabled, now: () => clock, log: quiet,
  })
  return { briefs, created, notifier, setClock: (t) => { clock = t } }
}

test('a calendar fixture yields a brief at T-10 minutes, once, through the notification policy', async () => {
  const { briefs, created, notifier, setClock } = setup({ docs: [entry('e1', 'Launch review', at(10, 0)), entry('e2', 'Later', at(12)), entry('e3', 'Over', at(9, 0))] })
  setClock(at(9, 49)) // 11 minutes before
  assert.equal(briefs.tick(), 0)
  setClock(at(9, 50)) // exactly T-10
  assert.equal(briefs.tick(), 1)
  await flush()
  assert.equal(created.length, 1)
  const n = created[0]
  assert.equal(n.source, 'calendar')
  assert.equal(n.privacy, 'private')
  assert.match(n.title, /Launch review starts in 10 min/)
  assert.match(n.body, /Priya Shah/)
  assert.equal(n.expiresAt, at(10, 0))
  assert.equal(briefs.tick(), 0, 'not raised twice')
  await flush()
  assert.equal(notifier.stats().decided.deliver + notifier.stats().decided.hold, 1)
  setClock(at(10, 0)) // already started
  assert.equal(briefs.tick(), 0)
  assert.equal(LEAD_MS, 600_000)
})

test('quiet hours still hold the brief: the policy decides', async () => {
  const bus = createBus()
  const notifier = createNotifier({ bus, now: () => NOW, quietHours: () => '09:00-11:00', minute: () => 9 * 60 + 50, log: quiet })
  const briefs = createMeetingBriefs({ store: fakeStore({ gcalendar: [entry('e1', 'Launch review', at(10))] }), notifier, now: () => NOW, log: quiet })
  assert.equal(briefs.tick(), 1)
  await flush()
  assert.equal(notifier.held().length, 1)
  assert.equal(notifier.held()[0].rule, 'quiet-hours')
})

test('switched off, with no notifier, or with an unreadable source, nothing breaks', () => {
  assert.equal(setup({ docs: [entry('e1', 'x', at(10))], enabled: () => false }).briefs.tick(), 0)
  assert.equal(createMeetingBriefs({ store: null, notifier: null, log: quiet }).tick(), 0)
  const broken = { recent() { throw new Error('db locked') } }
  const bus = createBus()
  const notifier = createNotifier({ bus, now: () => NOW, log: quiet })
  assert.equal(createMeetingBriefs({ store: broken, notifier, now: () => NOW, log: quiet }).tick(), 0)
  const s = setup({ docs: [entry('e1', 'x', at(10))], minutes: () => { throw new Error('no minutes') } })
  assert.equal(s.briefs.tick(), 1)
})

test('preview lists upcoming briefs without raising anything; stats hold counts only', () => {
  const { briefs, created } = setup({ docs: [entry('e1', 'Launch review', at(11))] })
  const list = briefs.preview({ hours: 3 })
  assert.equal(list.length, 1)
  assert.equal(list[0].talkingPoints.length, 3)
  assert.equal(created.length, 0)
  assert.deepEqual(Object.keys(briefs.stats()).sort(), ['errors', 'raised', 'remembered'])
})

test('follow-up text carries decisions and approved items only', () => {
  const f = followUpFrom(MINUTES, { name: 'Dee' })
  assert.equal(f.to, 'Priya, Sam')
  assert.match(f.text, /monthly plan/)
  assert.match(f.text, /send the pricing page draft \(Sam, by Friday\)/)
  assert.ok(!/book the launch room/.test(f.text) && !/buy cake/.test(f.text))
  assert.match(f.text, /Dee$/)
  assert.equal(followUpFrom({ ...MINUTES, decisions: [], actions: MINUTES.actions.slice(1) }), null)
})

test('no follow-up is sent without approval', async () => {
  const f = createFollowUps({ minutes: (id) => (id === 'm1' ? structuredClone(MINUTES) : null) })
  assert.equal(f.draft('nope').ok, false)
  const made = f.draft('m1')
  assert.equal(made.ok, true)
  assert.equal(f.draft('m1').existing, true, 'one draft per minutes')
  const sent = []
  const sender = async (m) => { sent.push(m) }
  assert.deepEqual(await f.send(made.draft.id, sender), { ok: false, reason: 'not approved' })
  assert.equal(f.approve(made.draft.id, 'something else').ok, false)
  assert.deepEqual(await f.send(made.draft.id, sender), { ok: false, reason: 'not approved' })
  // Editing after approval withdraws it.
  assert.equal(f.approve(made.draft.id, made.draft.text).ok, true)
  assert.equal(f.revise(made.draft.id, `${made.draft.text}\nP.S. Friday works.`).ok, true)
  assert.deepEqual(await f.send(made.draft.id, sender), { ok: false, reason: 'not approved' })
  assert.equal(sent.length, 0)
  const now = f.get(made.draft.id)
  assert.equal(f.approve(made.draft.id, now.text).ok, true)
  assert.equal((await f.send(made.draft.id, sender)).ok, true)
  assert.equal(sent.length, 1)
  assert.match(sent[0].text, /P\.S\. Friday works/)
})
