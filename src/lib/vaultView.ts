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
export interface VaultStats { enabled: boolean; records?: number; needsConfirm?: number; accuracy?: VaultAccuracy }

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

/** A file as base64 without the data-URL prefix. */
export function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
