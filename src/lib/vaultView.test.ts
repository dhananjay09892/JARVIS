// Settings → Documents: the form checks, the list lines, and a round trip through
// the real vault and its routes for the screen's contract. No network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  accuracyLow, accuracyText, dueAccuracyLow, dueAccuracyText, duplicateLine, editsFrom, obligationLine, statementProblem, subscriptionLine, subscriptionsSummary,
  type Obligation, type Subscriptions, fileProblem, MAX_VAULT_FILE_BYTES, needsConfirm, pastedFileName, pasteProblem, recordLine, toBase64, vaultStatsText,
  type VaultRecord,
} from './vaultView.ts'
// @ts-expect-error plain JS bridge modules, no type declarations
import { createAdminVault } from '../../bridge/admin-vault.mjs'
// @ts-expect-error plain JS bridge modules, no type declarations
import { createVaultRoutes } from '../../bridge/admin-vault-routes.mjs'
// @ts-expect-error plain JS bridge modules, no type declarations
import { REGISTRY } from '../../bridge/settings-registry.mjs'

const RECEIPT = 'Green Basket Supermarket\nDate: 14/03/2026\nMilk 120.00\nGrand Total ₹557.02\n'

test('the file picker refuses what the vault would refuse', () => {
  assert.equal(fileProblem('', 10), 'Choose a file.')
  assert.match(fileProblem('movie.mp4', 10) ?? '', /takes text/)
  assert.match(fileProblem('big.pdf', MAX_VAULT_FILE_BYTES + 1) ?? '', /20 MB/)
  for (const n of ['a.txt', 'a.EML', 'a.pdf', 'a.docx', 'a.JPG', 'a.heic']) assert.equal(fileProblem(n, 100), null, n)
})

test('pasted text needs a name and some text, and the name is made safe', () => {
  assert.match(pasteProblem('', 'x') ?? '', /name/)
  assert.match(pasteProblem('a', '  ') ?? '', /Paste/)
  assert.equal(pasteProblem('a', 'x'), null)
  assert.equal(pastedFileName(' laptop/receipt: 2026 '), 'laptop receipt 2026.txt')
})

test('a list line shows the source, and what is not confirmed', () => {
  const r: VaultRecord = { id: '1', status: 'needs-confirm', vendor: 'Green Basket', date: '2026-03-14', total: 557.02, currency: 'INR', category: 'groceries', source: 'basket.txt, line 4' }
  assert.equal(recordLine(r), 'Green Basket · 2026-03-14 · INR 557.02 · groceries · not confirmed yet — from basket.txt, line 4')
  assert.equal(needsConfirm(r), true)
  assert.equal(needsConfirm({ ...r, status: 'confirmed' }), false)
  assert.match(recordLine({ ...r, status: 'needs-text', vendor: null, date: null, total: null, currency: null, category: null }), /unknown vendor · no date · no total read · no text could be read/)
})

test('empty edit boxes change nothing', () => {
  assert.deepEqual(editsFrom({ vendor: ' ', date: '', total: '', category: '' }), {})
  assert.deepEqual(editsFrom({ vendor: ' Shop ', date: '2026-01-02', total: '9.5', category: '' }), { vendor: 'Shop', date: '2026-01-02', total: '9.5' })
})

test('the counts line is numbers only', () => {
  assert.equal(vaultStatsText(null), 'off')
  assert.equal(vaultStatsText({ enabled: false }), 'off')
  assert.equal(vaultStatsText({ enabled: true, records: 1, needsConfirm: 0 }), '1 document')
  assert.equal(vaultStatsText({ enabled: true, records: 3, needsConfirm: 2 }), '3 documents · 2 to confirm')
})

test('base64 survives a round trip through the bridge routes: file, edit, confirm, remove', () => {
  const m = new Map<string, string>()
  const v = createAdminVault({ dir: mkdtempSync(join(tmpdir(), 'vv-')), keyStore: { get: (k: string) => m.get(k) ?? null, set: (k: string, x: string) => m.set(k, x) }, enabled: () => true })
  const routes = createVaultRoutes({ vault: () => v, enabled: () => true })
  const bytes = new TextEncoder().encode(RECEIPT)
  const sent = toBase64(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
  assert.equal(sent, Buffer.from(RECEIPT).toString('base64'))
  const f = routes.handle({ method: 'POST', path: '/vault/ingest', body: { name: 'basket.txt', base64: sent } })
  assert.equal(f.body.ok, true)
  const id = f.body.record.id
  const edits = editsFrom({ vendor: '', date: '2026-03-15', total: '557.02', category: '' })
  const c = routes.handle({ method: 'POST', path: '/vault/confirm', body: { id, edits } })
  assert.equal(c.body.record.status, 'confirmed')
  const list = routes.handle({ method: 'GET', path: '/vault/list' }).body.records as VaultRecord[]
  assert.equal(list.length, 1)
  assert.equal(list[0].date, '2026-03-15')
  assert.equal(list[0].status, 'confirmed')
  assert.match(recordLine(list[0]), /basket\.txt/)
  assert.equal(routes.handle({ method: 'POST', path: '/vault/remove', body: { id } }).body.removed, true)
  assert.equal(routes.handle({ method: 'GET', path: '/vault/list' }).body.records.length, 0)
})

test('the screen toggles a setting that exists and is off by default', () => {
  const def = (REGISTRY as { id: string; default: string }[]).find((s) => s.id === 'JARVIS_ADMIN_VAULT')!
  assert.equal(def.default, '0')
})

test('the Diagnostics line states the score, the set size and the target', () => {
  const a = { documents: 24, date: 95.8, total: 100, target: 95, missed: 1 }
  assert.equal(accuracyText(a), 'date 95.8% · total 100% on 24 made-up receipts (target 95%)')
  assert.equal(accuracyLow(a), false)
  assert.equal(accuracyLow({ ...a, total: 90 }), true)
  assert.equal(accuracyText(undefined), null)
})

const DUE: Obligation = { id: 'r1', kind: 'insurance', title: 'Shield (insurance)', due: '2027-01-02', daysLeft: 14, amount: { value: 12450, currency: 'INR' }, autopay: true, confirmed: false, ambiguous: true, source: 'policy.txt, line 4', words: 'Renewal date: 02/01/2027' }

test('a coming-up line shows date, amount, source words and what is not confirmed', () => {
  assert.equal(obligationLine(DUE), 'Shield (insurance) · due 2027-01-02 (in 14 days) · INR 12450 · renews by itself · date not confirmed, day and month could be swapped — policy.txt, line 4: “Renewal date: 02/01/2027”')
  assert.match(obligationLine({ ...DUE, daysLeft: -1, confirmed: true, ambiguous: false, autopay: null, amount: null }), /^Shield \(insurance\) · due 2027-01-02 \(1 day overdue\) — policy/)
  assert.match(obligationLine({ ...DUE, daysLeft: 0 }), /\(today\)/)
})

test('a statement must be a CSV of a sensible size', () => {
  assert.equal(statementProblem('bank.csv', 100), null)
  assert.match(statementProblem('bank.pdf', 100) ?? '', /CSV/)
  assert.match(statementProblem('bank.csv', 5_000_001) ?? '', /shorter period/)
})

test('subscriptions read through the real route: total, price rise and duplicate in plain words', () => {
  const routes = createVaultRoutes({ vault: () => null, enabled: () => true })
  const csv = 'Date,Description,Amount\n2026-10-01,Streamflix,499\n2026-11-01,Streamflix,499\n2026-12-01,Streamflix,649\n2026-12-02,Streamflix,649\n'
  const out = routes.handle({ method: 'POST', path: '/vault/subscriptions', body: { csv } }).body as Subscriptions
  assert.equal(subscriptionsSummary(out), '1 recurring charge · about 649 a month')
  assert.equal(subscriptionLine(out.subscriptions[0]), 'streamflix · 649 monthly · last 2026-12-01 · price rose from 499 to 649 · lines 2, 3, 4')
  assert.equal(duplicateLine(out.duplicates[0]), 'Possible duplicate: streamflix 649 on 2026-12-01 and 2026-12-02 (lines 4, 5)')
  assert.equal(subscriptionsSummary({ ...out, subscriptions: [], skipped: 2 }), 'No recurring charges found. 2 rows could not be read.')
})

test('the Diagnostics line for due dates states the score, the set size and the target', () => {
  const a = { documents: 24, date: 100, amount: 95.8, target: 95, missed: 1 }
  assert.equal(dueAccuracyText(a), 'date 100% · amount 95.8% on 24 made-up documents (target 95%)')
  assert.equal(dueAccuracyLow(a), false)
  assert.equal(dueAccuracyLow({ ...a, date: 90 }), true)
  assert.equal(dueAccuracyText(undefined), null)
})
