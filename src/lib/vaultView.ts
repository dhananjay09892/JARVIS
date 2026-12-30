/** Pure helpers for Settings → Documents (the document vault, plan 31). */

export interface VaultRecord {
  id: string
  status: string
  vendor: string | null
  date: string | null
  total: number | string | null
  currency: string | null
  category: string | null
  source: string
}

export interface VaultAccuracy { documents: number; date: number; total: number; target: number; missed: number }
export interface DueAccuracy { documents: number; date: number; amount: number; target: number; missed: number }
export interface VaultStats { enabled: boolean; records?: number; needsConfirm?: number; accuracy?: VaultAccuracy; obligationAccuracy?: DueAccuracy }

export interface Obligation {
  id: string
  kind: string
  title: string
  due: string
  daysLeft: number
  amount: { value: number; currency: string | null } | null
  autopay: boolean | null
  confirmed: boolean
  ambiguous: boolean
  source: string
  words: string | null
}

export interface Subscription {
  merchant: string
  cadence: string
  lastDate: string
  lastAmount: number
  priceIncrease: { from: number; to: number } | null
  lines: number[]
}
export interface Duplicate { merchant: string; amount: number; dates: string[]; lines: number[] }
export interface Subscriptions { subscriptions: Subscription[]; duplicates: Duplicate[]; monthlyTotal: number; skipped: number }

/** The largest file the vault takes; the bridge refuses more. */
export const MAX_VAULT_FILE_BYTES = 20 * 1024 * 1024

const EXTENSIONS = /\.(txt|md|eml|log|pdf|docx|png|jpe?g|webp|heic)$/i

/** A reason the file cannot be filed, or null. */
export function fileProblem(name: string, size: number): string | null {
  if (!name.trim()) return 'Choose a file.'
  if (!EXTENSIONS.test(name)) return 'The vault takes text, e-mail, PDF, Word and photo files.'
  if (size > MAX_VAULT_FILE_BYTES) return 'That file is larger than 20 MB.'
  return null
}

/** A reason pasted text cannot be filed, or null. */
export function pasteProblem(name: string, text: string): string | null {
  if (!name.trim()) return 'Give the document a name, such as “laptop receipt”.'
  if (!text.trim()) return 'Paste the text of the receipt.'
  return null
}

/** The name a pasted document is filed under. */
export const pastedFileName = (name: string) => `${name.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').slice(0, 80)}.txt`

export const needsConfirm = (r: VaultRecord) => r.status !== 'confirmed'

/** One line per record. Shows where each detail came from. Plain text. */
export function recordLine(r: VaultRecord): string {
  const total = r.total !== null && r.total !== '' ? `${r.currency ?? ''} ${r.total}`.trim() : 'no total read'
  const state = r.status === 'confirmed' ? '' : r.status === 'needs-text' ? ' · no text could be read' : ' · not confirmed yet'
  return `${r.vendor ?? 'unknown vendor'} · ${r.date ?? 'no date'} · ${total}${r.category ? ` · ${r.category}` : ''}${state} — from ${r.source}`
}

/** What the person typed in the Edit boxes, as the edits the bridge accepts. Empty boxes change nothing. */
export function editsFrom(form: { vendor: string; date: string; total: string; category: string }): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of ['vendor', 'date', 'total', 'category'] as const) {
    const v = form[k].trim()
    if (v) out[k] = v
  }
  return out
}

/** The counts line for Settings. Numbers only. */
export function vaultStatsText(stats: VaultStats | null | undefined): string {
  if (!stats || !stats.enabled) return 'off'
  const n = stats.records ?? 0
  const c = stats.needsConfirm ?? 0
  return `${n} ${n === 1 ? 'document' : 'documents'}${c > 0 ? ` · ${c} to confirm` : ''}`
}

/** The reading score for Diagnostics, or null when the bridge sends none. */
export function accuracyText(a: VaultAccuracy | undefined): string | null {
  if (!a) return null
  return `date ${a.date}% · total ${a.total}% on ${a.documents} made-up receipts (target ${a.target}%)`
}

export const accuracyLow = (a: VaultAccuracy | undefined) => Boolean(a && (a.date < a.target || a.total < a.target))

/** One line per thing coming up, with the words its date was read from. Plain text. */
export function obligationLine(o: Obligation): string {
  const n = Math.abs(o.daysLeft)
  const when = o.daysLeft === 0 ? 'today' : o.daysLeft < 0 ? `${n} ${n === 1 ? 'day' : 'days'} overdue` : `in ${n} ${n === 1 ? 'day' : 'days'}`
  const parts = [o.title, `due ${o.due} (${when})`]
  if (o.amount) parts.push(`${o.amount.currency ?? ''} ${o.amount.value}`.trim())
  if (o.autopay) parts.push('renews by itself')
  if (!o.confirmed) parts.push(`date not confirmed${o.ambiguous ? ', day and month could be swapped' : ''}`)
  return `${parts.join(' · ')} — ${o.source}${o.words ? `: “${o.words}”` : ''}`
}

/** The largest statement the bridge reads (characters). */
const MAX_STATEMENT = 5_000_000

export function statementProblem(name: string, size: number): string | null {
  if (!/\.(csv|tsv|txt)$/i.test(name)) return 'Choose a CSV export from your bank or card.'
  if (size > MAX_STATEMENT) return 'That statement is too large. Export a shorter period.'
  return null
}

export function subscriptionsSummary(s: Subscriptions): string {
  const n = s.subscriptions.length
  const head = n ? `${n} recurring ${n === 1 ? 'charge' : 'charges'} · about ${s.monthlyTotal} a month` : 'No recurring charges found.'
  if (!s.skipped) return head
  return `${head}${n ? '.' : ''} ${s.skipped} ${s.skipped === 1 ? 'row' : 'rows'} could not be read.`
}

export function subscriptionLine(s: Subscription): string {
  const rise = s.priceIncrease ? ` · price rose from ${s.priceIncrease.from} to ${s.priceIncrease.to}` : ''
  return `${s.merchant} · ${s.lastAmount} ${s.cadence} · last ${s.lastDate}${rise} · lines ${s.lines.join(', ')}`
}

export const duplicateLine = (d: Duplicate) => `Possible duplicate: ${d.merchant} ${d.amount} on ${d.dates.join(' and ')} (lines ${d.lines.join(', ')})`

/** The due-date reading score for Diagnostics, or null when the bridge sends none. */
export function dueAccuracyText(a: DueAccuracy | undefined): string | null {
  if (!a) return null
  return `date ${a.date}% · amount ${a.amount}% on ${a.documents} made-up documents (target ${a.target}%)`
}

export const dueAccuracyLow = (a: DueAccuracy | undefined) => Boolean(a && (a.date < a.target || a.amount < a.target))

/** A file as base64 without the data-URL prefix. */
export function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
