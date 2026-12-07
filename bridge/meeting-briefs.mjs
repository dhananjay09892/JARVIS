/**
 * Pre-meeting briefs and follow-up drafts (plan 33 phase 3, task Q98).
 *
 * A brief is built by plain rules from what is already synced on this
 * computer (calendar, mail, tasks, meeting notes) and from saved meeting
 * minutes. No model is called and nothing is fetched or sent:
 *
 *   brief(entry, sources) → { title, start, attendees, interactions, openItems, talkingPoints }
 *
 * `createMeetingBriefs().tick()` looks for timed calendar entries that start
 * within `LEAD_MS` (ten minutes) and raises one alert per entry through the
 * notification policy, so quiet hours, "in a meeting", sleep and privacy apply
 * exactly as for any other alert. A brief is private: it is redacted to its
 * title when it cannot be known who is listening.
 *
 * Follow-up drafts are written from saved minutes (approved action items only)
 * and held in the draft gate (research-mission.mjs): a draft can be edited and
 * approved, and `send` refuses anything that is not approved text. This module
 * has no sender of its own; the bridge attaches none yet, so nothing is sent.
 *
 * Calendar, mail and task text is untrusted: it is clipped and only ever
 * shown, never followed.
 */

import { createDraftGate } from './research-mission.mjs'

export const LEAD_MS = 10 * 60 * 1000
export const CALENDAR_SOURCES = Object.freeze(['gcalendar'])
export const MAIL_SOURCES = Object.freeze(['gmail', 'gmail_imap', 'imap', 'outlook'])
export const TASK_SOURCES = Object.freeze(['google_tasks'])
export const NOTE_SOURCES = Object.freeze(['granola'])
export const MAX_ATTENDEES = 8
export const MAX_ITEMS = 3
export const MAX_BRIEFED = 500
export const POINTS = 3
export const MAX_FOLLOW_UP_ITEMS = 10

const MAX_DOCS = 200
const MAIL_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000
const MINUTES_LOOKBACK_MS = 90 * 24 * 60 * 60 * 1000
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const oneLine = (s, max) => String(s ?? '').replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
const fold = (s) => oneLine(s, 1000).toLowerCase()
const words = (s) => new Set(fold(s).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2))
const shares = (a, b) => [...a].some((w) => b.has(w))

/** A calendar document's timed start in ms, or null (all-day, cancelled, declined, or no time). */
export function timedStart(doc) {
  const m = isObject(doc?.meta) ? doc.meta : null
  if (!m || m.status === 'cancelled' || m.myResponse === 'declined' || m.allDay === true) return null
  if (/^Cancelled:/.test(String(doc.title ?? ''))) return null
  const start = typeof m.start === 'string' && m.start.includes('T') ? Date.parse(m.start) : NaN
  return Number.isFinite(start) ? start : null
}

/**
 * Names and addresses on the entry's "Attendees:" line, with replies removed:
 * `[{ name, email? }]`, at most MAX_ATTENDEES.
 */
export function attendeesOf(doc) {
  const line = /^Attendees: (.*)$/m.exec(String(doc?.text ?? ''))?.[1]
  if (!line) return []
  const out = []
  for (const raw of line.replace(/ and \d+ more$/, '').split(/,\s+(?=[^,]*(?:<|\(|$))/)) {
    const part = raw.replace(/\s*\((?:accepted|declined|tentative)\)\s*$/i, '').trim()
    const m = /^(.*?)\s*<([^>]+)>$/.exec(part) ?? (/^[^\s@]+@[^\s@]+$/.test(part) ? ['', '', part] : null)
    const name = oneLine(m ? m[1] : part, 80)
    const email = m ? oneLine(m[2], 120).toLowerCase() : undefined
    if (!name && !email) continue
    if (out.some((a) => (email && a.email === email) || (!email && a.name === name))) continue
    out.push({ name: name || email, ...(email && { email }) })
    if (out.length >= MAX_ATTENDEES) break
  }
  return out
}

const firstName = (a) => fold(a.name.includes('@') ? a.name.split('@')[0] : a.name).split(/\s+/)[0]

/** Whether free text (an author line, a title) names this attendee. */
function mentions(text, a) {
  const t = fold(text)
  if (a.email && t.includes(a.email)) return true
  const full = fold(a.name)
  return full.length > 2 && !full.includes('@') && t.includes(full)
}

/** The day a document was written, as "5 Nov" style text for speech and cards. */
const dayText = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

/**
 * The brief for one calendar entry.
 *
 * @param {object} entry the calendar document
 * @param {object} sources
 * @param {object[]} [sources.mail] mail documents
 * @param {object[]} [sources.tasks] task documents
 * @param {object[]} [sources.notes] meeting-note documents
 * @param {object[]} [sources.minutes] saved meeting minutes (meeting-capture.mjs `get`)
 * @param {number} sources.now
 */
export function buildBrief(entry, { mail = [], tasks = [], notes = [], minutes = [], now }) {
  const title = oneLine(entry.title, 120) || 'an untitled meeting'
  const start = timedStart(entry)
  const attendees = attendeesOf(entry)
  const titleWords = words(title)
  const related = (text) => shares(titleWords, words(text))

  // Last interactions: recent mail from or about an attendee, then earlier meetings of the same name or people.
  const interactions = []
  for (const d of mail) {
    if (!isObject(d) || interactions.length >= MAX_ITEMS) break
    const labels = String(d.meta?.labels ?? '').toUpperCase()
    if (/\b(SPAM|TRASH|DRAFT)\b/.test(labels)) continue
    const who = attendees.find((a) => mentions(d.author, a))
    if (!who) continue
    const at = Number.isFinite(d.updatedAt) ? d.updatedAt : Number.isFinite(d.createdAt) ? d.createdAt : null
    interactions.push({ kind: 'mail', who: who.name, text: oneLine(d.title, 100) || 'a message', ...(at !== null && { at }) })
  }
  const earlier = []
  for (const d of notes) {
    if (!isObject(d)) continue
    if (related(d.title) || attendees.some((a) => mentions(`${d.author ?? ''} ${d.text ?? ''}`.slice(0, 2000), a))) earlier.push({ at: d.updatedAt ?? d.createdAt, text: oneLine(d.title, 100) || 'a meeting' })
  }
  const pastMinutes = minutes
    .filter((m) => isObject(m) && Number.isFinite(m.endedAt) && m.endedAt < now && m.endedAt >= now - MINUTES_LOOKBACK_MS)
    .filter((m) => related(m.title) || (Array.isArray(m.participants) && attendees.some((a) => m.participants.some((p) => mentions(p, a) || fold(p) === firstName(a)))))
    .sort((a, b) => b.endedAt - a.endedAt)
  for (const m of pastMinutes) earlier.push({ at: m.endedAt, text: oneLine(m.title, 100) || 'a meeting' })
  for (const e of earlier.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, MAX_ITEMS)) {
    interactions.push({ kind: 'meeting', text: e.text, ...(Number.isFinite(e.at) && { at: e.at }) })
  }

  // Open items: pending or approved action items from earlier minutes, and open tasks about this meeting or its people.
  const openItems = []
  for (const m of pastMinutes) {
    for (const a of Array.isArray(m.actions) ? m.actions : []) {
      if (a?.state === 'dismissed' || a?.state === 'done') continue
      openItems.push({ kind: 'action', text: oneLine(a.text, 140), ...(a.owner && { owner: oneLine(a.owner, 60) }), ...(a.due && { due: oneLine(a.due, 40) }) })
    }
  }
  for (const d of tasks) {
    if (!isObject(d) || d.meta?.status === 'completed') continue
    const text = `${d.title ?? ''} ${d.text ?? ''}`.slice(0, 1000)
    if (related(d.title) || attendees.some((a) => mentions(text, a))) {
      openItems.push({ kind: 'task', text: oneLine(d.title, 140) || 'an untitled task', ...(typeof d.meta?.due === 'string' && { due: d.meta.due }) })
    }
  }
  const items = openItems.filter((it, i) => it.text && openItems.findIndex((o) => o.text.toLowerCase() === it.text.toLowerCase()) === i).slice(0, MAX_ITEMS * 2)

  // Three talking points, strongest first; padded so there are always three.
  const points = []
  const add = (p) => { if (points.length < POINTS && !points.includes(p)) points.push(p) }
  for (const it of items.slice(0, 2)) add(`Ask about: ${it.text}${it.owner ? ` (${it.owner})` : ''}`)
  for (const m of pastMinutes.slice(0, 1)) for (const d of (Array.isArray(m.decisions) ? m.decisions : []).slice(0, 1)) add(`Check this still holds: ${oneLine(d, 140)}`)
  for (const i of interactions.filter((x) => x.kind === 'mail').slice(0, 1)) add(`Reply to or mention: ${i.text} (${i.who})`)
  add('Agree what happens next, who does it and by when')
  add('Confirm the decisions made, so they can be written down')
  add('Ask what is blocking anyone')
  return { title, start, attendees, interactions, openItems: items, talkingPoints: points.slice(0, POINTS) }
}

/** The brief as one short text for an alert body, a card or speech. */
export function briefText(brief) {
  const lines = []
  lines.push(brief.attendees.length ? `With ${brief.attendees.map((a) => a.name).join(', ')}.` : 'No attendee list on the entry.')
  if (brief.interactions.length) {
    lines.push(`Last time: ${brief.interactions.map((i) => `${i.kind === 'mail' ? `mail from ${i.who}: ` : ''}${i.text}${Number.isFinite(i.at) ? ` (${dayText(i.at)})` : ''}`).join('; ')}.`)
  } else lines.push('No earlier mail or meetings found.')
  if (brief.openItems.length) lines.push(`Open: ${brief.openItems.slice(0, MAX_ITEMS).map((i) => `${i.text}${i.owner ? ` (${i.owner})` : ''}${i.due ? `, due ${i.due}` : ''}`).join('; ')}.`)
  else lines.push('Nothing open.')
  lines.push(`Talking points: ${brief.talkingPoints.map((p, i) => `${i + 1}. ${p}`).join(' ')}`)
  return lines.join(' ')
}

/**
 * Looks at the synced sources every tick and raises each brief once.
 *
 * @param {object} o
 * @param {{ recent: Function } | null} o.store connector document store
 * @param {{ submit: Function } | null} o.notifier the notification policy engine
 * @param {() => object[]} [o.minutes] saved meeting minutes in full
 * @param {() => boolean} [o.enabled]
 */
export function createMeetingBriefs({ store = null, notifier = null, minutes = () => [], enabled = () => true, now = () => Date.now(), log = console } = {}) {
  const briefed = new Map()
  const counts = { raised: 0, errors: 0 }

  const read = (ids, opts) => {
    if (!store) return []
    const out = []
    for (const id of ids) {
      try {
        const docs = store.recent(id, opts)
        if (Array.isArray(docs)) out.push(...docs)
      } catch (err) {
        log.warn?.(`[jarvis] meeting briefs could not read ${id}:`, err?.message ?? err)
      }
    }
    return out
  }

  const sourcesAt = (t) => {
    let saved = []
    try { saved = minutes() ?? [] } catch (err) { log.warn?.('[jarvis] meeting briefs could not read minutes:', err?.message ?? err) }
    return {
      now: t,
      mail: read(MAIL_SOURCES, { since: t - MAIL_LOOKBACK_MS, limit: MAX_DOCS, classes: ['messages'] }),
      tasks: read(TASK_SOURCES, { limit: MAX_DOCS, classes: ['personal', 'work'] }),
      notes: read(NOTE_SOURCES, { since: t - MINUTES_LOOKBACK_MS, limit: MAX_DOCS }),
      minutes: saved,
    }
  }

  /** Timed entries starting after `t` and within `ahead` ms, soonest first. */
  const upcoming = (t, ahead) => read(CALENDAR_SOURCES, { limit: MAX_DOCS })
    .map((doc) => ({ doc, start: timedStart(doc) }))
    .filter((e) => e.start !== null && e.start > t && e.start - t <= ahead)
    .sort((a, b) => a.start - b.start)

  const keyOf = (doc, start) => `${doc.id}@${start}`

  return {
    /** Raises the brief of every entry about to start, once each. Returns how many were raised. */
    tick() {
      if (!enabled() || !notifier) return 0
      const t = now()
      let raised = 0
      let sources = null
      for (const { doc, start } of upcoming(t, LEAD_MS)) {
        const key = keyOf(doc, start)
        if (briefed.has(key)) continue
        try {
          sources ??= sourcesAt(t)
          const brief = buildBrief(doc, sources)
          notifier.submit({
            v: 1,
            id: `meeting-brief:${key}`.slice(0, 200),
            ts: t,
            source: 'calendar',
            urgency: 'normal',
            audience: ['household'],
            privacy: 'private',
            title: `${brief.title} starts in ${Math.max(1, Math.round((start - t) / 60_000))} min`,
            body: briefText(brief),
            expiresAt: start,
          })
          briefed.set(key, t)
          raised++
          counts.raised++
        } catch (err) {
          counts.errors++
          log.error?.('[jarvis] meeting brief failed:', err?.message ?? String(err))
        }
      }
      while (briefed.size > MAX_BRIEFED) briefed.delete(briefed.keys().next().value)
      return raised
    },
    /** The briefs of the next `hours` hours, without raising anything (for "what is my next meeting about?"). */
    preview({ hours = 12 } = {}) {
      const t = now()
      const sources = sourcesAt(t)
      return upcoming(t, Math.min(48, Math.max(1, hours)) * 3_600_000).slice(0, 10).map(({ doc, start }) => {
        const brief = buildBrief(doc, sources)
        return { ...brief, start, text: briefText(brief) }
      })
    },
    /** Counts only, never a title or a name. */
    stats() {
      return { ...counts, remembered: briefed.size }
    },
  }
}

// ---------------------------------------------------------------------------
// Follow-up drafts

/**
 * A follow-up message for saved minutes: a thank-you, the decisions, and the
 * action items the owner approved (pending and dismissed ones are left out).
 * `{ to, text }`, or null when the minutes have nothing to follow up.
 */
export function followUpFrom(minutes, { name = '' } = {}) {
  if (!isObject(minutes)) return null
  const decisions = (Array.isArray(minutes.decisions) ? minutes.decisions : []).slice(0, MAX_FOLLOW_UP_ITEMS)
  const actions = (Array.isArray(minutes.actions) ? minutes.actions : []).filter((a) => a?.state === 'approved').slice(0, MAX_FOLLOW_UP_ITEMS)
  if (!decisions.length && !actions.length) return null
  const title = oneLine(minutes.title, 120) || 'our meeting'
  const lines = [`Hi all,`, '', `Thanks for joining ${title}. A short recap:`]
  if (decisions.length) lines.push('', 'Decided:', ...decisions.map((d) => `- ${oneLine(d, 240)}`))
  if (actions.length) {
    const step = (x) => {
      const who = [x.owner && oneLine(x.owner, 60), x.due && `by ${oneLine(x.due, 40)}`].filter(Boolean).join(', ')
      return `- ${oneLine(x.text, 240)}${who ? ` (${who})` : ''}`
    }
    lines.push('', 'Next steps:', ...actions.map(step))
  }
  lines.push('', 'Tell me if I missed anything.', '', oneLine(name, 60) || 'Me')
  const to = (Array.isArray(minutes.participants) && minutes.participants.length ? minutes.participants : minutes.speakers ?? []).map((p) => oneLine(p, 60)).filter(Boolean).join(', ')
  return { to: to || 'the people who were there', text: lines.join('\n') }
}

/**
 * Follow-up drafts for saved minutes, held in the draft gate. Nothing here
 * sends: `send` needs a sender, text the owner approved exactly as it stands,
 * and the bridge supplies none today.
 *
 * @param {object} o
 * @param {(id: string) => object | null} o.minutes reads saved minutes in full
 */
export function createFollowUps({ minutes, gate = createDraftGate({ now: () => Date.now() }), name = () => '' } = {}) {
  if (typeof minutes !== 'function') throw new TypeError('Follow-ups need a way to read minutes.')
  const byMinutes = new Map()
  return {
    /** Writes (or returns the existing) draft for these minutes. */
    draft(minutesId) {
      const m = minutes(String(minutesId))
      if (!m) return { ok: false, reason: 'No such minutes.' }
      const known = byMinutes.get(m.id)
      if (known && gate.get(known)) return { ok: true, draft: gate.get(known), existing: true }
      const made = followUpFrom(m, { name: name() })
      if (!made) return { ok: false, reason: 'There are no decisions or approved action items to follow up.' }
      const out = gate.create(made)
      if (out.ok) byMinutes.set(m.id, out.draft.id)
      return out
    },
    revise: (id, text) => gate.revise(id, text),
    approve: (id, seenText) => gate.approve(id, seenText),
    send: (id, sender) => gate.send(id, sender),
    get: (id) => gate.get(id),
    list: () => gate.list(),
    discard(id) {
      for (const [k, v] of byMinutes) if (v === id) byMinutes.delete(k)
      return gate.discard(id)
    },
  }
}
