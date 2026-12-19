import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAdminVault } from './admin-vault.mjs'
import { createVaultRoutes } from './admin-vault-routes.mjs'
import {
  createObligationWatcher, findSubscriptions, listObligations, merchantKey, obligationAlerts, parseObligation, parseStatementCsv,
} from './admin-obligations.mjs'

const NOW = Date.parse('2026-12-19T09:00:00Z')
const memKeys = () => { const m = new Map(); return { get: (k) => m.get(k) ?? null, set: (k, v) => m.set(k, v) } }
const POLICY = `Shield General Insurance
Policy schedule
Premium: ₹12,450.00
Renewal date: 02/01/2027
Auto-renewal is on.`
const PASSPORT = 'Passport\nName: A Person\nDate of expiry\n15 Mar 2027'

test('parseObligation reads kind, due date with its line, amount and autopay', () => {
  const o = parseObligation(POLICY)
  assert.equal(o.kind, 'insurance')
  assert.equal(o.due.value, '2027-01-02')
  assert.equal(o.due.line, 4)
  assert.equal(o.due.ambiguous, true)
  assert.equal(o.amount.value, 12450)
  assert.equal(o.amount.currency, 'INR')
  assert.equal(o.autopay, true)
})

test('the date may sit on the line after its label; a document with no label gives null', () => {
  const o = parseObligation(PASSPORT)
  assert.equal(o.kind, 'passport')
  assert.equal(o.due.value, '2027-03-15')
  assert.equal(o.due.line, 4)
  assert.equal(parseObligation('Milk 2L 120.00\nTotal 120.00\nDate: 14/03/2026'), null)
  assert.equal(parseObligation('Renews on 31/02/2027'), null)
})

const rec = (id, text, status = 'needs-confirm', vendor = null) => ({ id, status, vendor: vendor && { value: vendor }, source: { name: `${id}.txt` }, obligation: parseObligation(text) })

test('listObligations: next month, overdue and out-of-range, soonest first, with confirmed flags', () => {
  const rs = [
    rec('a', POLICY, 'needs-confirm', 'Shield'),
    rec('b', PASSPORT),
    rec('c', 'Warranty ends 2026-12-01'),
    rec('d', 'Due date: 2027-12-01'),
    { id: 'e', status: 'confirmed', source: { name: 'e.txt' }, obligation: null },
  ]
  const { overdue, upcoming } = listObligations(rs, { now: NOW })
  assert.deepEqual(overdue.map((x) => x.id), ['c'])
  assert.deepEqual(upcoming.map((x) => x.id), ['a'])
  assert.equal(upcoming[0].daysLeft, 14)
  assert.equal(upcoming[0].confirmed, false)
  assert.equal(upcoming[0].ambiguous, true)
  assert.match(upcoming[0].source, /a\.txt, line 4/)
  assert.equal(listObligations(rs, { now: NOW, days: 120 }).upcoming.length, 2)
})

test('alerts: one per lead time, stable ids, never urgent, and unconfirmed dates say so', () => {
  const at = (due) => ({ id: 'x', kind: 'insurance', title: 'Shield (insurance)', due: '2027-01-02', daysLeft: due, amount: null, autopay: true, confirmed: false, ambiguous: true, source: 'x.txt, line 4' })
  const a = (n) => obligationAlerts([at(n)], { now: NOW })
  assert.equal(a(45).length, 0)
  assert.equal(a(20)[0].id, 'obligation-x-30')
  assert.equal(a(20)[0].urgency, 'normal')
  assert.equal(a(5)[0].id, 'obligation-x-7')
  assert.equal(a(5)[0].urgency, 'important')
  assert.equal(a(0)[0].id, 'obligation-x-0')
  assert.equal(a(-3)[0].id, 'obligation-x-overdue')
  assert.match(a(-3)[0].title, /was due 3 days ago/)
  assert.match(a(5)[0].body, /not confirmed yet/)
  assert.match(a(5)[0].body, /swapped/)
  assert.match(a(5)[0].body, /renew by itself/)
  for (const n of [-3, 0, 1, 5, 20]) {
    const [x] = a(n)
    assert.notEqual(x.urgency, 'urgent')
    assert.equal(x.privacy, 'private')
    assert.ok(x.title.length <= 120 && x.body.length <= 300)
  }
})

test('the watcher raises each alert once, and nothing while the vault is off', () => {
  let on = false
  const sent = []
  let clock = NOW
  const w = createObligationWatcher({ records: () => [rec('a', POLICY)], enabled: () => on, notify: (n) => sent.push(n), now: () => clock })
  assert.equal(w.tick(), 0)
  on = true
  assert.equal(w.tick(), 1)
  assert.equal(w.tick(), 0)
  clock += 8 * 86_400_000
  assert.equal(w.tick(), 1)
  assert.deepEqual(sent.map((n) => n.id), ['obligation-a-30', 'obligation-a-7'])
})

const CSV = `Date,Description,Amount
2026-08-03,STREAMFLIX 8841,-9.99
2026-09-03,STREAMFLIX 7712,-9.99
2026-10-03,STREAMFLIX 1203,-9.99
2026-11-03,STREAMFLIX 5521,-11.99
2026-09-10,"Cloudy, Hosting",-5.00
2026-10-10,"Cloudy, Hosting",-5.00
2026-11-10,"Cloudy, Hosting",-5.00
2026-11-10,"Cloudy, Hosting",-5.00
2026-11-12,Salary,2500.00
2026-11-15,Corner Cafe,-4.20
2026-11-20,Corner Cafe,-6.80
bad date,Thing,-1
`

test('statement: reads rows with line numbers, keeps spend only, skips junk, handles quotes', () => {
  const { rows, skipped } = parseStatementCsv(CSV)
  assert.equal(skipped, 1)
  assert.equal(rows.length, 10)
  assert.equal(rows[0].line, 2)
  assert.equal(rows[0].amount, 9.99)
  assert.ok(rows.some((r) => r.description === 'Cloudy, Hosting'))
  assert.ok(!rows.some((r) => /salary/i.test(r.description)))
  assert.match(parseStatementCsv('a,b\n1,2').reason, /date/)
  const split = parseStatementCsv('Date,Narration,Debit,Credit\n2026-01-05,GymCo,30.00,\n2026-01-06,Refund,,12.00')
  assert.deepEqual(split.rows.map((r) => r.description), ['GymCo'])
})

test('subscriptions: recurring charges, monthly total, price increase, duplicate; one-offs ignored', () => {
  const { rows } = parseStatementCsv(CSV)
  const r = findSubscriptions(rows)
  assert.deepEqual(r.subscriptions.map((s) => s.merchant), ['streamflix', 'cloudy hosting'])
  const s = r.subscriptions[0]
  assert.equal(s.cadence, 'monthly')
  assert.deepEqual(s.priceIncrease, { from: 9.99, to: 11.99, since: '2026-11-03' })
  assert.deepEqual(s.lines, [2, 3, 4, 5])
  assert.equal(r.subscriptions[1].priceIncrease, null)
  assert.equal(r.monthlyTotal, 16.99)
  assert.equal(r.duplicates.length, 1)
  assert.equal(r.duplicates[0].merchant, 'cloudy hosting')
  assert.ok(!r.subscriptions.some((x) => x.merchant === 'corner cafe'))
})

test('a yearly charge counts a twelfth per month; merchantKey drops reference numbers', () => {
  const r = findSubscriptions([{ line: 2, date: '2025-02-01', description: 'Domain Co 1', amount: 120 }, { line: 3, date: '2026-02-01', description: 'Domain Co 2', amount: 120 }])
  assert.equal(r.subscriptions[0].cadence, 'yearly')
  assert.equal(r.subscriptions[0].perMonth, 10)
  assert.equal(merchantKey('UPI/PAYMENT 99231 StreamFlix'), 'streamflix')
})

test('through the vault: a policy document is filed, listed as an obligation, and a confirmed date is used', () => {
  let flag = true
  const v = createAdminVault({ dir: mkdtempSync(join(tmpdir(), 'ob-')), keyStore: memKeys(), enabled: () => flag, now: () => NOW })
  const routes = createVaultRoutes({ vault: () => v, enabled: () => flag, now: () => NOW })
  const filed = routes.handle({ method: 'POST', path: '/vault/ingest', body: { name: 'policy.txt', text: POLICY } }).body.record
  assert.equal(filed.obligation.due.value, '2027-01-02')
  let out = routes.handle({ method: 'GET', path: '/vault/obligations' }).body
  assert.equal(out.upcoming.length, 1)
  assert.equal(out.upcoming[0].confirmed, false)
  const edited = routes.handle({ method: 'POST', path: '/vault/confirm', body: { id: filed.id, edits: { due: '2027-01-10' } } })
  assert.equal(edited.body.record.obligation.due.value, '2027-01-10')
  assert.equal(routes.handle({ method: 'POST', path: '/vault/confirm', body: { id: filed.id, edits: { due: '2027-02-31' } } }).body.ok, false)
  out = routes.handle({ method: 'GET', path: '/vault/obligations' }).body
  assert.equal(out.upcoming[0].confirmed, true)
  const subs = routes.handle({ method: 'POST', path: '/vault/subscriptions', body: { csv: CSV } })
  assert.equal(subs.body.monthlyTotal, 16.99)
  assert.equal(routes.handle({ method: 'POST', path: '/vault/subscriptions', body: { csv: 'x,y\n1,2' } }).status, 400)
  assert.equal(v.list().length, 1)
  flag = false
  assert.equal(routes.handle({ method: 'GET', path: '/vault/obligations' }).body.ok, false)
  assert.equal(routes.handle({ method: 'POST', path: '/vault/subscriptions', body: { csv: CSV } }).body.ok, false)
})
