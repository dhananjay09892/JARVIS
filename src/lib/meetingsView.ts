/** Pure helpers for Settings → Meetings (the status line, keep-days check, minutes counts). */

export interface MeetingAccuracy {
  actionsExpected: number
  actionsCaptured: number
  actionsReturned: number
  recall: number | null
  precision: number | null
  decisionsExpected: number
  decisionsCaptured: number
}

export interface MeetingStatus {
  enabled: boolean
  capturing?: { id: string; title: string; startedAt: number; lines: number } | null
  saved?: number
  keepDays?: number
  accuracy?: MeetingAccuracy
}

export interface MinutesRow { id: string; title: string; startedAt: number; endedAt: number; decisions: number; actions: number; pending: number }

export interface ActionItem { id: string; text: string; owner?: string; due?: string; state: 'pending' | 'approved' | 'dismissed' }
export interface Minutes {
  id: string; title: string; startedAt: number; endedAt: number; speakers: string[]
  summary: string[]; decisions: string[]; actions: ActionItem[]
  /** Written by a model, shown labelled; the plain `summary` above is always rule-made. */
  modelSummary?: string
}

export interface Notice { id: string; text: string }

/** Same rule as the bridge: whole days, 1 to 365. */
export function keepDaysProblem(value: string): string | null {
  const v = value.trim()
  if (!/^\d{1,3}$/.test(v)) return 'Use a whole number of days, 1 to 365.'
  const n = Number(v)
  return n >= 1 && n <= 365 ? null : 'Use a whole number of days, 1 to 365.'
}

/** Whether Start may be pressed: the notice has been shown and the owner has ticked the box. */
export function canStart(s: { noticeShown: boolean; consent: boolean; enabled: boolean; capturing: boolean }): boolean {
  return s.enabled && s.noticeShown && s.consent && !s.capturing
}

/** Minutes the owner can read at a glance: "Launch sync · 2 decisions · 3 actions (1 waiting)". */
export function minutesRowText(r: MinutesRow): string {
  const n = (c: number, w: string) => `${c} ${w}${c === 1 ? '' : 's'}`
  const waiting = r.pending > 0 ? ` (${r.pending} waiting)` : ''
  return `${r.title} · ${n(r.decisions, 'decision')} · ${n(r.actions, 'action')}${waiting}`
}

/** One line for Diagnostics. Counts and percentages only, never a line from a meeting. */
export function meetingStatsText(s: MeetingStatus | null | undefined): string {
  if (!s || !s.enabled) return 'off'
  const parts = [s.capturing ? `capturing, ${s.capturing.lines} lines` : 'idle', `${s.saved ?? 0} saved`]
  const a = s.accuracy
  if (a && a.recall !== null) parts.push(`action items ${a.actionsCaptured}/${a.actionsExpected} on the test call (${a.recall}% found, ${a.precision}% right)`)
  return parts.join(' · ')
}

export type SummaryMode = 'off' | 'local' | 'cloud'
export const SUMMARY_MODE_LABELS: Record<SummaryMode, string> = {
  off: 'Off: never ask a model',
  local: 'Local: only a model on this computer',
  cloud: 'Cloud: the cloud brain may read the lines (secrets removed)',
}
export const parseSummaryMode = (v: unknown): SummaryMode => (v === 'local' || v === 'cloud' ? v : 'off')

export type SttMode = 'cloud' | 'local'
export const STT_MODE_LABELS: Record<SttMode, string> = {
  cloud: 'Cloud: every few seconds of sound go to the speech-to-text service, then are dropped',
  local: 'On this computer: no audio leaves it (needs a program and model installed)',
}
export const parseSttMode = (v: unknown): SttMode => (v === 'local' ? 'local' : 'cloud')

/** The bridge's answer about on-computer speech-to-text. */
export interface SttInfo { mode: SttMode; local: { available: boolean; folder: string; reason?: string } }

/** Why the on-computer option cannot be chosen or used yet, or null when it can. */
export const localSttProblem = (info: SttInfo | null): string | null =>
  !info ? 'Could not check for speech-to-text on this computer.' : info.local.available ? null : (info.local.reason ?? 'Speech-to-text on this computer is not installed.')

/** Where one piece of meeting sound is sent to become words, and in what form. */
export function sttRequest(mode: SttMode, blob: { type: string }, pcm: Uint8Array | null): { path: string; contentType: string } | null {
  if (mode === 'local') return pcm ? { path: '/meetings/stt', contentType: 'application/octet-stream' } : null
  return { path: '/stt', contentType: blob.type || 'audio/webm' }
}

/** The label on a model-written summary, so it is never mistaken for the plain minutes. */
export const MODEL_SUMMARY_LABEL = 'Written by a model (check it against the notes)'

/** Task drafts held for approval. Nothing here creates a task. */
export interface TaskDraft { id: string; to: string; text: string; state?: string }

export type AudioSource = 'mic' | 'system'

/** Label for the far side of a call (system sound is one source, so no speaker ID). */
export const FAR_SIDE_LABEL = 'Far side'

/** Who a line is from: the microphone uses speaker ID, call sound uses one fixed label. */
export function sourceLabel(source: AudioSource, reply: unknown): string {
  return source === 'system' ? FAR_SIDE_LABEL : speakerLabel(reply)
}

/** The speaker label for one chunk of speech, from the bridge's /speaker/identify answer. */
export function speakerLabel(reply: unknown): string {
  const name = (reply as { speaker?: { name?: unknown } } | null)?.speaker?.name
  return typeof name === 'string' && name.trim() ? name.trim().slice(0, 60) : 'Unknown'
}

/** Whether a transcribed chunk is worth sending as a line (not empty or a lone filler). */
export function usableLine(text: unknown): string | null {
  const t = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : ''
  return t.length >= 2 && /[\p{L}\p{N}]/u.test(t) ? t : null
}

/** An upcoming meeting's brief, as the bridge's /meetings/briefs route returns it. */
export interface BriefView { title: string; start: number | null; attendees: { name: string }[]; talkingPoints: string[]; text: string }

/** A follow-up draft held in the draft gate. Approving marks it; nothing here sends. */
export interface FollowUpDraft { id: string; to: string; text: string; state?: string }

/** One line for a brief in the list: the title and when it starts. */
export function briefHeading(b: Pick<BriefView, 'title' | 'start'>, now: number = Date.now()): string {
  if (typeof b.start !== 'number' || !Number.isFinite(b.start)) return b.title
  const mins = Math.round((b.start - now) / 60_000)
  const when = mins <= 0 ? 'now' : mins < 60 ? `in ${mins} min` : `in ${Math.round(mins / 6) / 10} h`
  return `${b.title} · ${when}`
}

/** What a follow-up draft's state means to the owner, in plain words. */
export function followUpStateText(state: string | undefined): string {
  if (state === 'approved') return 'Approved. It is not sent anywhere until a policy-checked channel is connected.'
  if (state === 'sent') return 'Sent.'
  return 'Waiting for your approval.'
}
