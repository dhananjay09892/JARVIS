/**
 * Renewals, expiry dates and subscriptions (Q101). Read-only: it lists what is
 * coming up and what recurs; it never pays, cancels or sends.
 *
 *   parseObligation(text)                    → { kind, due, amount } | null   a renewal or expiry date, with its source line
 *   listObligations(records, { now, days })  → { overdue, upcoming }          from vault records, soonest first
 *   obligationAlerts(items, { now })         → Notification[]                  for the notification policy (Q33)
 *   createObligationWatcher({...}).tick()    submits each alert once
 *   parseStatementCsv(csv)                   → { rows, skipped }               a bank or card export, kept in memory only
 *   findSubscriptions(rows)                  → { subscriptions, monthlyTotal, duplicates }
 *
 * Rules this module keeps:
 *   - Every date and amount keeps its source: the line and the words it came from.
 *     A date the owner has not confirmed is labelled as such in every list and alert.
 *   - A statement is read in memory and not stored: nothing here writes it to disk.
 *   - Text from a document is data. Nothing here runs it, opens a link in it, or acts on it.
 *   - There is no function here that moves money, cancels, sends or books.
 */

const DAY_MS = 86_400_000
const MAX_CSV_ROWS = 20_000
export const MAX_CSV_CHARS = 5_000_000

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

// --- dates -------------------------------------------------------------------

function utc(y, mo, d) {
  const t = new Date(Date.UTC(y, mo - 1, d))
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? t : null
}
const iso = (t) => t.toISOString().slice(0, 10)

/** First date in a line: { value: 'YYYY-MM-DD', text, ambiguous } or null. Day first when both orders fit. */
export function readDateIn(line) {
  const s = String(line ?? '')
  let m = s.match(/\b((?:19|20)\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/)
  if (m) { const t = utc(+m[1], +m[2], +m[3]); if (t) return { value: iso(t), text: m[0], ambiguous: false } }
  m = s.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.]((?:19|20)\d{2})\b/)
  if (m) {
    const a = +m[1]
    const b = +m[2]
    const t = a > 12 ? utc(+m[3], b, a) : b > 12 ? utc(+m[3], a, b) : utc(+m[3], b, a)
    if (t) return { value: iso(t), text: m[0], ambiguous: a <= 12 && b <= 12 && a !== b }
  }
  m = s.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?,?\s+((?:19|20)\d{2})\b/)
  if (m && MONTHS.includes(m[2].slice(0, 3).toLowerCase())) {
    const t = utc(+m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1])
    if (t) return { value: iso(t), text: m[0], ambiguous: false }
  }
  m = s.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+((?:19|20)\d{2})\b/)
  if (m && MONTHS.includes(m[1].slice(0, 3).toLowerCase())) {
    const t = utc(+m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2])
    if (t) return { value: iso(t), text: m[0], ambiguous: false }
  }
  return null
}

const dayNumber = (isoDate) => Math.floor(Date.parse(`${isoDate}T00:00:00Z`) / DAY_MS)
const today = (now) => Math.floor(now / DAY_MS)

// --- renewals and expiry -------------------------------------------------------

const DUE_LABEL = /\b(renewal\s+date|renews?\s+on|renews?|expiry\s+date|date\s+of\s+expiry|expiration\s+date|expires?(?:\s+on)?|valid\s+(?:until|till|through|upto|up\s+to)|due\s+date|payment\s+due|next\s+payment|next\s+billing\s+date|policy\s+end|end\s+date|due\s+by|last\s+date\s+to\s+pay|pay\s+before|warranty\s+(?:ends|until|valid\s+till))\b/i
const KINDS = [
  ['insurance', /\b(insurance|policy|premium|insured|assurance)\b/i],
  ['passport', /\bpassport\b/i],
  ['visa', /\bvisa\b/i],
  ['warranty', /\bwarrant(?:y|ies)\b/i],
  ['vehicle', /\b(vehicle|car|bike|rc book|puc|roadworthy|registration|mot)\b/i],
  ['licence', /\b(licen[cs]e|permit|certificate)\b/i],
  ['subscription', /\b(subscription|membership|plan|renewal)\b/i],
  ['bill', /\b(bill|invoice|statement|amount\s+due|electricity|broadband|water|gas)\b/i],
]
const AMOUNT_NEAR = /(?:(₹|rs\.?|inr|\$|usd|€|eur|£|gbp)\s*)(\d{1,3}(?:,\d{2,3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)/i
const CUR = { '₹': 'INR', rs: 'INR', 'rs.': 'INR', inr: 'INR', $: 'USD', usd: 'USD', '€': 'EUR', eur: 'EUR', '£': 'GBP', gbp: 'GBP' }
// A figure on one of these lines is never what is payable.
const AMOUNT_NOT = /\b(limit|minimum|available|sum\s+insured)\b/i
const AMOUNT_LABEL = /\b(amount\s+(?:due|payable)|total|premium|fee|charge|price|amount|tax)\b/i

/** The amount that goes with the due label at line `i`: a line that names it as payable wins. */
function amountNear(lines, i) {
  const found = lines.slice(Math.max(0, i - 3), i + 4)
    .filter((l) => !AMOUNT_NOT.test(l))
    .map((l) => ({ l, a: l.match(AMOUNT_NEAR) }))
    .filter((x) => x.a)
  return (found.find((x) => AMOUNT_LABEL.test(x.l)) ?? found[0])?.a ?? null
}

const AUTOPAY = /\b(auto[\s-]?pay|auto[\s-]?renew(?:al|s)?|standing\s+instruction|direct\s+debit)\b/i

/**
 * Find a renewal, expiry or due date in a document's text. Returns the first line
 * that carries a label and a date (the date may be on the next line); null when
 * there is none. The date keeps its line and words, so it can be checked.
 */
export function parseObligation(raw) {
  const lines = String(raw ?? '').slice(0, 200_000).split(/\r?\n|\f/).map((l) => l.trim())
  for (let i = 0; i < lines.length; i++) {
    if (!DUE_LABEL.test(lines[i])) continue
    const afterLabel = lines[i].slice(lines[i].search(DUE_LABEL))
    const hit = readDateIn(afterLabel) ?? readDateIn(lines[i]) ?? (lines[i + 1] ? readDateIn(lines[i + 1]) : null)
    if (!hit) continue
    const at = readDateIn(afterLabel) || readDateIn(lines[i]) ? i : i + 1
    const doc = lines.join('\n')
    const kind = KINDS.find(([, re]) => re.test(doc))?.[0] ?? 'other'
    const a = amountNear(lines, i)
    return {
      kind,
      due: { value: hit.value, line: at + 1, text: lines[at].slice(0, 120), ...(hit.ambiguous ? { ambiguous: true } : {}) },
      amount: a ? { value: Number(a[2].replace(/,/g, '')), currency: CUR[a[1].toLowerCase()] ?? null } : null,
      autopay: AUTOPAY.test(doc) ? true : null,
    }
  }
  return null
}

/**
 * Obligations from vault records (those that carry `obligation`), soonest first.
 * `overdue`: due date already past. `upcoming`: within `days` days (default 31).
 * Each item says whether its date is confirmed, and where it came from.
 */
export function listObligations(records, { now = Date.now(), days = 31 } = {}) {
  const t0 = today(now)
  const items = []
  for (const r of records ?? []) {
    const o = r?.obligation
    if (!o?.due?.value) continue
    const daysLeft = dayNumber(o.due.value) - t0
    items.push({
      id: r.id,
      kind: o.kind ?? 'other',
      title: titleOf(r),
      due: o.due.value,
      daysLeft,
      amount: o.amount ?? null,
      autopay: o.autopay ?? null,
      confirmed: r.status === 'confirmed',
      ambiguous: !!o.due.ambiguous && r.status !== 'confirmed',
      source: o.due.line ? `${r.source?.name ?? 'document'}, line ${o.due.line}` : `${r.source?.name ?? 'document'}, set by you`,
      words: o.due.line ? o.due.text : null,
    })
  }
  items.sort((a, b) => a.daysLeft - b.daysLeft)
  return {
    overdue: items.filter((x) => x.daysLeft < 0),
    upcoming: items.filter((x) => x.daysLeft >= 0 && x.daysLeft <= days),
  }
}

function titleOf(r) {
  const who = r.vendor?.value
  const kind = r.obligation?.kind ?? 'other'
  return who ? `${who} (${kind})` : kind
}

// --- alerts ------------------------------------------------------------------

/** Days before a due date at which one alert is raised, nearest last. */
export const ALERT_LEADS = Object.freeze([30, 7, 1, 0])

const clip = (s, n) => String(s ?? '').slice(0, n)

/**
 * Alerts for the notification policy. One per item per lead time reached, with a
 * stable id so the same alert is never raised twice. Only `important` or lower:
 * a renewal is never `urgent`, so it cannot break quiet hours. An unconfirmed
 * date is said to be unconfirmed, with its source.
 */
export function obligationAlerts(items, { now = Date.now() } = {}) {
  const out = []
  for (const it of items ?? []) {
    // The smallest lead not yet passed: 8-30 days -> 30, 2-7 -> 7, 1 -> 1, today -> 0.
    const reached = it.daysLeft < 0 ? 0 : ALERT_LEADS.filter((l) => l >= it.daysLeft).pop()
    if (reached == null) continue
    const overdue = it.daysLeft < 0
    const when = overdue ? `${-it.daysLeft} day${it.daysLeft === -1 ? '' : 's'} ago` : it.daysLeft === 0 ? 'today' : it.daysLeft === 1 ? 'tomorrow' : `in ${it.daysLeft} days`
    const check = it.confirmed ? '' : ` This date is not confirmed yet${it.ambiguous ? ' (day and month could be swapped)' : ''}: please check it in Settings → Documents.`
    out.push({
      v: 1,
      id: `obligation-${it.id}-${overdue ? 'overdue' : reached}`,
      ts: now,
      source: 'renewals',
      urgency: overdue || reached <= 7 ? 'important' : 'normal',
      audience: ['owner'],
      privacy: 'private',
      title: clip(`${it.title} ${overdue ? 'was due' : 'is due'} ${when}`, 120),
      body: clip(`Due ${it.due}, from ${it.source}.${it.autopay ? ' It looks set to renew by itself.' : ''}${check}`, 300),
    })
  }
  return out
}

/**
 * Raises each alert once while the bridge runs. `records` returns the vault's
 * records; it is not called while the vault is off.
 */
export function createObligationWatcher({ records, enabled = () => false, notify, now = () => Date.now(), days = 31 } = {}) {
  const sent = new Set()
  return Object.freeze({
    tick() {
      if (!enabled() || typeof notify !== 'function') return 0
      let n = 0
      const { overdue, upcoming } = listObligations(records(), { now: now(), days })
      for (const a of obligationAlerts([...overdue, ...upcoming], { now: now() })) {
        if (sent.has(a.id)) continue
        sent.add(a.id)
        notify(a)
        n++
      }
      return n
    },
  })
}

// --- statements and subscriptions ------------------------------------------------

function splitCsv(text) {
  const rows = []
  let row = []
  let cell = ''
  let q = false
  const s = String(text)
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') q = false
      else cell += c
    } else if (c === '"') q = true
    else if (c === ',' || c === ';' || c === '\t') { row.push(cell); cell = '' }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = '' }
    else if (c !== '\r') cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows.filter((r) => r.some((c) => c.trim()))
}

const num = (s) => {
  const t = String(s ?? '').trim()
  if (!t) return null
  const neg = /^\(.*\)$/.test(t) || /-/.test(t) || /\bDr\b/i.test(t)
  const v = Number(t.replace(/[^\d.]/g, ''))
  return Number.isFinite(v) && /\d/.test(t) ? (neg ? -v : v) : null
}

/**
 * Read a bank or card export. The header row names the columns (date, description
 * or merchant or narration, amount or debit/credit). Each row keeps its line number.
 * Returns spend only, as positive amounts. Nothing is written anywhere.
 */
export function parseStatementCsv(csv) {
  const text = String(csv ?? '').slice(0, MAX_CSV_CHARS)
  const all = splitCsv(text).slice(0, MAX_CSV_ROWS + 1)
  const head = (all[0] ?? []).map((h) => h.trim().toLowerCase())
  const col = (re) => head.findIndex((h) => re.test(h))
  const iDate = col(/date/)
  const iDesc = col(/desc|merchant|narration|detail|payee|particular|name/)
  const iAmt = col(/^(amount|amt|value)\b|amount/)
  const iDebit = col(/debit|withdraw|paid out|spent/)
  const iCredit = col(/credit|deposit|paid in/)
  if (iDate < 0 || iDesc < 0 || (iAmt < 0 && iDebit < 0)) {
    return { rows: [], skipped: all.length, reason: 'The first row must name a date, a description and an amount (or debit) column.' }
  }
  const rows = []
  let skipped = 0
  const signed = []
  all.slice(1).forEach((r, k) => {
    const d = readDateIn(r[iDate])
    const desc = String(r[iDesc] ?? '').trim()
    let a = null
    if (iDebit >= 0) { const v = num(r[iDebit]); a = v != null ? Math.abs(v) : null }
    else a = num(r[iAmt])
    if (!d || !desc || a == null || a === 0) { skipped++; return }
    signed.push(a)
    rows.push({ line: k + 2, date: d.value, description: desc.slice(0, 120), amount: a, credit: iCredit >= 0 && num(r[iCredit]) ? true : false })
  })
  // One signed amount column: negatives are spend. If every figure is positive, all are spend.
  const anyNeg = iDebit < 0 && signed.some((v) => v < 0)
  const spend = rows
    .map((r) => ({ ...r, amount: Math.abs(r.amount), _neg: r.amount < 0 }))
    .filter((r) => !r.credit && (!anyNeg || r._neg))
    .map(({ _neg, credit: _credit, ...r }) => r)
  return { rows: spend, skipped }
}

/** A merchant key: lower case, no digits or reference codes, first three words. */
export function merchantKey(description) {
  return String(description ?? '')
    .toLowerCase()
    .normalize('NFKC')
    .replace(/\b(upi|pos|ach|neft|imps|card|purchase|payment|debit|recurring|autopay|ref|txn|id)\b/g, ' ')
    .replace(/[^\p{L}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1)
    .slice(0, 3)
    .join(' ')
}

const cadenceOf = (gaps) => {
  const med = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)]
  if (med >= 26 && med <= 35) return { name: 'monthly', perMonth: 1 }
  if (med >= 85 && med <= 95) return { name: 'quarterly', perMonth: 1 / 3 }
  if (med >= 350 && med <= 380) return { name: 'yearly', perMonth: 1 / 12 }
  return null
}

/**
 * Recurring charges: same merchant, at least two charges, gaps near a month, a
 * quarter or a year. Also flags a price increase (the latest charge is above
 * the one before) and a possible duplicate (the same merchant and amount twice
 * within a week). Every item lists the statement lines it rests on.
 */
export function findSubscriptions(rows) {
  const groups = new Map()
  for (const r of rows ?? []) {
    const k = merchantKey(r.description)
    if (!k) continue
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(r)
  }
  const subscriptions = []
  const duplicates = []
  for (const [merchant, list] of groups) {
    list.sort((a, b) => a.date.localeCompare(b.date) || a.line - b.line)
    const dups = []
    for (let i = 1; i < list.length; i++) {
      const gap = dayNumber(list[i].date) - dayNumber(list[i - 1].date)
      if (gap <= 7 && list[i].amount === list[i - 1].amount) dups.push([list[i - 1], list[i]])
    }
    for (const [a, b] of dups) duplicates.push({ merchant, amount: b.amount, dates: [a.date, b.date], lines: [a.line, b.line] })
    // Cadence is read from the charges with duplicates collapsed.
    const spaced = list.filter((r, i) => i === 0 || dayNumber(r.date) - dayNumber(list[i - 1].date) > 7)
    if (spaced.length < 2) continue
    const gaps = spaced.slice(1).map((r, i) => dayNumber(r.date) - dayNumber(spaced[i].date))
    const cad = cadenceOf(gaps)
    if (!cad) continue
    const last = spaced[spaced.length - 1]
    const prev = spaced[spaced.length - 2]
    subscriptions.push({
      merchant,
      cadence: cad.name,
      charges: spaced.length,
      lastDate: last.date,
      lastAmount: last.amount,
      perMonth: Math.round(last.amount * cad.perMonth * 100) / 100,
      priceIncrease: last.amount > prev.amount * 1.005 ? { from: prev.amount, to: last.amount, since: last.date } : null,
      lines: spaced.map((r) => r.line),
    })
  }
  subscriptions.sort((a, b) => b.perMonth - a.perMonth)
  const monthlyTotal = Math.round(subscriptions.reduce((s, x) => s + x.perMonth, 0) * 100) / 100
  return { subscriptions, monthlyTotal, duplicates }
}
