/**
 * Document vault wiring (Q148): the routes behind Settings → Documents and the
 * spoken search. Pure functions over a vault, so they are tested without a server.
 *
 *   createVaultRoutes({ vault, enabled }).handle({ method, path, body }) → { status, body } | null
 *   vaultLocalReply(said, { vault, enabled })                            → { text } | null
 *
 * Rules: the vault is off until the owner switches it on (`JARVIS_ADMIN_VAULT`);
 * a question naming a receipt is answered on this computer and never handed to
 * a brain (brain lookups are a separate switch, see admin-vault-tools.mjs);
 * nothing here pays, sends or transfers.
 */
import { describe } from './admin-vault.mjs'
import { receiptAccuracy } from './admin-vault-accuracy.mjs'
import { obligationAccuracy } from './admin-obligations-accuracy.mjs'
import { findSubscriptions, listObligations, MAX_CSV_CHARS, parseStatementCsv } from './admin-obligations.mjs'

/** Largest JSON body the upload route reads (a 20 MB file as base64, plus a little). */
export const VAULT_BODY_LIMIT = 28 * 1024 * 1024

const VAULT_WORDS = /\b(receipts?|invoices?|warrant(?:y|ies)|bills?)\b/i
const ASKING = /\b(find|search|show|where|which|what|how much|look(?:ing)? up|spend|spent|paid|list)\b/i
const FORBIDDEN = /\b(pay|transfer|send|wire|buy|purchase|order|refund)\b/i

const money = (r) => (r.total?.value != null ? `${r.currency ?? ''} ${r.total.value}`.trim() : 'no total read')
const line = (r) => {
  const d = describe(r)
  const flag = d.status === 'confirmed' ? '' : ' (not confirmed yet)'
  return `${d.vendor ?? 'unknown vendor'}, ${d.date ?? 'no date'}, ${money(r)}${flag} — from ${d.source}`
}

// The whole sentence must ask it: "draft an email about what is due" or "what
// tasks are due" is not a question about filed documents. "Today" is left out,
// because that is mostly asked about tasks.
const OPENER = String.raw`^(?:(?:hey |ok )?jarvis[, ]+)?(?:(?:so|and) )?`
const WINDOW = String.raw`(?: (this week|this month|next month|soon))`
const CLOSER = String.raw`(?: please)?[ ?.!]*$`
const DUE_QUESTION = new RegExp(`${OPENER}(?:what(?:'s|s| is| are)?|is (?:there )?anything|anything|(?:what|which) (?:renewals?|bills?)(?: is| are)?) (?:due|expiring|renewing|(?:coming )?up for renewal)${WINDOW}${CLOSER}`, 'i')
const RENEWALS_QUESTION = new RegExp(`${OPENER}(?:what|which) renewals (?:(?:are|do i have) )?(?:coming up|due)${WINDOW}?${CLOSER}`, 'i')
const SPOKEN_MAX = 6

const spokenDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
const spoken = (it) => {
  const amount = it.amount ? `, ${`${it.amount.currency ?? ''} ${it.amount.value}`.trim()}` : ''
  return `${it.title}, ${spokenDate(it.due)}${amount}${it.confirmed ? '' : ', not confirmed yet'}, from ${it.source}`
}
const some = (items) => `${items.slice(0, SPOKEN_MAX).map(spoken).join('. ')}${items.length > SPOKEN_MAX ? `. And ${items.length - SPOKEN_MAX} more in Settings` : ''}.`

/** Days to look ahead for a spoken window; "next month" also starts later. */
function windowOf(word, now) {
  const t = new Date(now)
  const day = Math.floor(now / 86_400_000)
  const monthEnd = (offset) => Math.floor(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + offset + 1, 0) / 86_400_000) - day
  if (word === 'this week') return { from: 0, to: 7, label: 'this week' }
  if (word === 'this month') return { from: 0, to: monthEnd(0), label: 'this month' }
  if (word === 'next month') return { from: monthEnd(0) + 1, to: monthEnd(1), label: 'next month' }
  return { from: 0, to: 31, label: 'in the next 31 days' }
}

/** The spoken "what is due" answer, or null when no filed document has a date. */
function dueAnswer(vault, word, now) {
  const { from, to, label } = windowOf(word, now)
  const { overdue, upcoming } = listObligations(vault.list(), { now, days: Infinity })
  if (!overdue.length && !upcoming.length) return null
  const due = upcoming.filter((x) => x.daysLeft >= from && x.daysLeft <= to)
  const parts = [due.length
    ? `From your filed documents, ${due.length} ${due.length === 1 ? 'thing' : 'things'} due ${label}: ${some(due)}`
    : `Nothing in your filed documents is due ${label}.`]
  if (overdue.length) parts.push(`Already overdue: ${some(overdue)}`)
  return parts.join(' ')
}

// The scores on the synthetic sets do not change while the bridge runs.
const once = (measure) => {
  let score = null
  return () => {
    if (!score) {
      const { misses, ...rest } = measure()
      score = { ...rest, missed: misses.length }
    }
    return score
  }
}
const accuracy = once(receiptAccuracy)
const dueAccuracy = once(obligationAccuracy)

export function createVaultRoutes({ vault, enabled = () => false, now = () => Date.now() } = {}) {
  const off = { status: 200, body: { ok: false, reason: 'The document vault is switched off.' } }
  const fail = (status, reason) => ({ status, body: { ok: false, reason } })
  const guard = (fn) => {
    try { return fn() } catch (err) { return fail(400, String(err?.message ?? err).slice(0, 200)) }
  }
  return Object.freeze({
    handle({ method, path, body } = {}) {
      if (!path.startsWith('/vault/')) return null
      if (method === 'GET' && path === '/vault/stats') {
        return { status: 200, body: { ...(enabled() ? { enabled: true, ...guard(() => vault().stats()) } : { enabled: false }), accuracy: accuracy(), obligationAccuracy: dueAccuracy() } }
      }
      if (method === 'GET' && path === '/vault/list') {
        if (!enabled()) return off
        const r = guard(() => ({ status: 200, body: { ok: true, records: vault().list().map(describe) } }))
        return r
      }
      if (method === 'GET' && path === '/vault/obligations') {
        if (!enabled()) return off
        return guard(() => ({ status: 200, body: { ok: true, ...listObligations(vault().list(), { now: now() }) } }))
      }
      if (method !== 'POST') return null
      if (!enabled()) return off
      if (!body || typeof body !== 'object') return fail(400, 'Send JSON.')
      if (path === '/vault/ingest') {
        const { name, text, base64 } = body
        if (typeof name !== 'string' || !name.trim()) return fail(400, 'Send the file name.')
        if (typeof base64 === 'string') {
          if (!/^[A-Za-z0-9+/=\s]*$/.test(base64)) return fail(400, 'The file was not sent correctly.')
          return guard(() => ({ status: 200, body: { ok: true, record: vault().ingest({ name, buffer: Buffer.from(base64, 'base64') }) } }))
        }
        if (typeof text === 'string') return guard(() => ({ status: 200, body: { ok: true, record: vault().ingest({ name, text }) } }))
        return fail(400, 'Send the file or its text.')
      }
      if (path === '/vault/confirm') {
        if (typeof body.id !== 'string') return fail(400, 'Send the record id.')
        const e = body.edits && typeof body.edits === 'object' ? body.edits : {}
        return guard(() => ({ status: 200, body: { ok: true, record: vault().confirm(body.id, e) } }))
      }
      if (path === '/vault/remove') {
        if (typeof body.id !== 'string') return fail(400, 'Send the record id.')
        return guard(() => ({ status: 200, body: { ok: true, removed: vault().remove(body.id) } }))
      }
      if (path === '/vault/subscriptions') {
        // A statement is read in memory and dropped; it is never filed.
        if (typeof body.csv !== 'string' || !body.csv.trim()) return fail(400, 'Send the statement as CSV text.')
        // Refused rather than cut short, so a total never rests on part of a file.
        if (body.csv.length > MAX_CSV_CHARS) return fail(400, 'That statement is too large. Export a shorter period.')
        return guard(() => {
          const read = parseStatementCsv(body.csv)
          if (read.reason) return fail(400, read.reason)
          return { status: 200, body: { ok: true, skipped: read.skipped, ...findSubscriptions(read.rows) } }
        })
      }
      if (path === '/vault/ask') {
        if (typeof body.question !== 'string' || !body.question.trim()) return fail(400, 'Send a question.')
        return guard(() => ({ status: 200, body: { ok: true, ...answer(vault(), body.question) } }))
      }
      return null
    },
  })
}

function answer(vault, question) {
  const r = vault.search(question)
  if (!r.found) return { found: false, text: 'I did not find that in your documents.', hits: [] }
  const head = r.hits.length === 1 ? 'I found one record.' : `I found ${r.hits.length} records.`
  return { found: true, text: `${head} ${r.hits.map(line).join('. ')}.`, hits: r.hits.map(describe) }
}

/**
 * A spoken question about receipts, or about what is due, answered here from the vault. It never
 * reaches a brain: the words of a receipt stay on this computer. A sentence that
 * asks for money to move is not answered here, so the usual policy handles it.
 */
export function vaultLocalReply(said, { vault, enabled = () => false, now = () => Date.now() } = {}) {
  try {
    if (typeof said !== 'string' || !enabled()) return null
    const q = said.trim().replace(/\u2019/g, "'")
    const asked = q.match(DUE_QUESTION) ?? q.match(RENEWALS_QUESTION)
    if (asked) {
      const text = dueAnswer(vault(), asked[1]?.toLowerCase(), now())
      return text ? { text } : null
    }
    if (!VAULT_WORDS.test(said) || !ASKING.test(said) || FORBIDDEN.test(said)) return null
    return { text: answer(vault(), said).text }
  } catch {
    return null
  }
}
