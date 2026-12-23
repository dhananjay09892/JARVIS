import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAdminVault } from './admin-vault.mjs'
import { createVaultRoutes, vaultLocalReply } from './admin-vault-routes.mjs'

const memKeys = () => { const m = new Map(); return { get: (k) => m.get(k) ?? null, set: (k, v) => m.set(k, v) } }
const RECEIPT = 'Green Basket Supermarket\nDate: 14/03/2026\nMilk 120.00\nGrand Total ₹557.02\n'
const setup = (on = true) => {
  let flag = on
  const v = createAdminVault({ dir: mkdtempSync(join(tmpdir(), 'vr-')), keyStore: memKeys(), enabled: () => flag })
  const enabled = () => flag
  return { v, enabled, set: (x) => { flag = x }, routes: createVaultRoutes({ vault: () => v, enabled }) }
}
const post = (r, path, body) => r.handle({ method: 'POST', path, body })

test('off: stats say disabled and every write is refused without touching the vault', () => {
  const { routes } = setup(false)
  const stats = routes.handle({ method: 'GET', path: '/vault/stats' }).body
  assert.equal(stats.enabled, false)
  assert.equal('records' in stats, false)
  assert.ok(stats.accuracy.documents >= 20 && stats.accuracy.date >= 95 && stats.accuracy.total >= 95)
  const out = post(routes, '/vault/ingest', { name: 'a.txt', text: RECEIPT })
  assert.equal(out.body.ok, false)
  assert.match(out.body.reason, /switched off/)
  assert.equal(routes.handle({ method: 'GET', path: '/vault/list' }).body.ok, false)
})

test('a receipt dropped in is filed, listed, confirmed and found', () => {
  const { routes } = setup()
  const f = post(routes, '/vault/ingest', { name: 'basket.txt', base64: Buffer.from(RECEIPT).toString('base64') })
  assert.equal(f.body.ok, true)
  assert.equal(f.body.record.status, 'needs-confirm')
  const id = f.body.record.id
  assert.equal(routes.handle({ method: 'GET', path: '/vault/list' }).body.records.length, 1)
  const c = post(routes, '/vault/confirm', { id, edits: { total: 557.02 } })
  assert.equal(c.body.record.status, 'confirmed')
  const a = post(routes, '/vault/ask', { question: 'find the Green Basket receipt' })
  assert.equal(a.body.found, true)
  assert.match(a.body.text, /Green Basket Supermarket/)
  assert.match(a.body.text, /basket\.txt/)
  assert.equal(routes.handle({ method: 'GET', path: '/vault/stats' }).body.records, 1)
})

test('remove deletes the record; bad input gets a plain reason, not a crash', () => {
  const { routes } = setup()
  const id = post(routes, '/vault/ingest', { name: 'a.txt', text: RECEIPT }).body.record.id
  assert.equal(post(routes, '/vault/remove', { id }).body.removed, true)
  assert.equal(post(routes, '/vault/remove', { id }).body.removed, false)
  assert.equal(post(routes, '/vault/ingest', { name: 'a.exe', base64: 'AAAA' }).status, 400)
  assert.equal(post(routes, '/vault/ingest', { name: 'a.txt', base64: '***' }).status, 400)
  assert.equal(post(routes, '/vault/ingest', { text: 'x' }).status, 400)
  assert.equal(post(routes, '/vault/confirm', { id: 'nope', edits: {} }).status, 400)
  assert.equal(post(routes, '/vault/ask', {}).status, 400)
  assert.equal(routes.handle({ method: 'GET', path: '/other' }), null)
})

test('there is no route that pays, sends or transfers', () => {
  const { routes } = setup()
  for (const p of ['/vault/pay', '/vault/send', '/vault/transfer']) assert.equal(post(routes, p, {}), null)
})

test('voice: a question about a receipt is answered locally, with its source', () => {
  const s = setup()
  s.v.ingest({ name: 'basket.txt', text: RECEIPT })
  const r = vaultLocalReply('Find my Green Basket receipt', { vault: () => s.v, enabled: s.enabled })
  assert.match(r.text, /557\.02/)
  assert.match(r.text, /not confirmed yet/)
  assert.match(r.text, /basket\.txt/)
  assert.match(vaultLocalReply('where is the laptop receipt', { vault: () => s.v, enabled: s.enabled }).text, /did not find/)
})

test('voice: off, unrelated, or money-moving sentences are left to the normal path', () => {
  const s = setup()
  s.v.ingest({ name: 'basket.txt', text: RECEIPT })
  const ask = (t) => vaultLocalReply(t, { vault: () => s.v, enabled: s.enabled })
  assert.equal(ask('what is the weather'), null)
  assert.equal(ask('pay the Green Basket bill'), null)
  assert.equal(ask('send the receipt to Sam and find the bill'), null)
  s.set(false)
  assert.equal(ask('find my Green Basket receipt'), null)
})
