/** Pure helpers for Settings → Work (the work desk, plan 33): page addresses, counts and card text. */

export interface WorkStats { enabled: boolean; searchConfigured?: boolean; cards?: number; due?: number; samples?: number; approvedSamples?: number; drafts?: number }
export interface WorkSample { id: string; approved: boolean; chars: number; preview: string }
export interface WorkDraft { id: string; to: string; text: string; state: 'pending' | 'approved' | 'sent'; createdAt: number }
export interface SendTarget { id: string; name: string; host: string }
export interface WorkCard { id: string; question: string; answer: string; noteId: string }
export interface WorkReport { ok: boolean; reason?: string; markdown?: string; file?: string | null; droppedClaims?: number; unreachable?: number; searched?: boolean }

export const MAX_URLS = 6
export const MAX_NOTE_ID = 120

/** Grades the study deck accepts (0 to 5), with the wording shown on the buttons. */
export const GRADES: readonly { grade: number; label: string }[] = [
  { grade: 0, label: 'Forgot' },
  { grade: 3, label: 'Hard' },
  { grade: 4, label: 'Good' },
  { grade: 5, label: 'Easy' },
]

/** Web addresses typed one per line (or separated by spaces or commas); only http(s), no repeats, at most six. */
export function parseUrls(text: string): { urls: string[]; rejected: number } {
  const seen = new Set<string>()
  const urls: string[] = []
  let rejected = 0
  for (const raw of text.split(/[\s,]+/).filter(Boolean)) {
    let href: string | null = null
    try {
      const u = new URL(raw)
      if (u.protocol === 'https:' || u.protocol === 'http:') href = u.href
    } catch { /* not an address */ }
    if (!href) { rejected++; continue }
    if (seen.has(href)) continue
    seen.add(href)
    if (urls.length < MAX_URLS) urls.push(href)
    else rejected++
  }
  return { urls, rejected }
}

/** A note id from a title: short, with no control characters. */
export const noteIdFor = (title: string): string => [...title].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('').trim().slice(0, MAX_NOTE_ID)

/** The Diagnostics-style line: counts only, never a sample, draft or card. */
export function workStatsText(s: WorkStats | null): string {
  if (!s || !s.enabled) return 'off'
  const n = (k: number | undefined, one: string, many = `${one}s`) => `${k ?? 0} ${(k ?? 0) === 1 ? one : many}`
  return `${n(s.cards, 'card')} (${s.due ?? 0} due) · ${s.approvedSamples ?? 0} of ${n(s.samples, 'style sample')} approved · ${n(s.drafts, 'draft')} held`
}

export const draftStateText = (state: WorkDraft['state']): string =>
  state === 'approved' ? 'approved: this exact text' : state === 'sent' ? 'sent' : 'waiting for you'

/** A draft can be approved only while waiting, with text on the page. */
export const canApproveDraft = (d: Pick<WorkDraft, 'state'>, text: string): boolean => d.state === 'pending' && text.trim().length > 0

/** Send is offered only for a draft that is approved for the text on the page, and only when a target exists. */
export const canSendDraft = (d: Pick<WorkDraft, 'state' | 'text'>, shownText: string, targetCount: number): boolean =>
  d.state === 'approved' && shownText === d.text && targetCount > 0
