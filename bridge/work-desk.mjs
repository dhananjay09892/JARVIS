/**
 * Knowledge-work desk (plan 33 phases 4, 5 and 7, task Q140): joins the research
 * mission, the writing-style loop and the study deck behind one switch.
 *
 *   research  the owner names the pages (or, with their own search key, the
 *             desk finds some); each is fetched through the guarded
 *             fetcher, claims are kept only if their quote is on the page, and
 *             the cited report is saved to a research folder.
 *   writing   approved style samples (kept locally) shape a draft; the draft is
 *             held in the draft gate. A draft goes out only when it is approved
 *             (the exact text) and the owner picks one of their own send targets;
 *             the target's sender (kill switch, approval, caps, audit) decides the
 *             rest. With no sender wired, nothing can be sent.
 *   study     notes the owner pastes become quote-checked cards on a spaced
 *             schedule; due cards raise one alert a day through the
 *             notification policy.
 *
 * Off until switched on (JARVIS_WORK). Pages and notes are untrusted text; the
 * model is supplied by the caller (`generate`), so tests use a mock.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { settingsDir } from './settings.mjs'
import { renameWithRetry } from './atomic-rename.mjs'
import { createResearchMission, createDraftGate } from './research-mission.mjs'
import { buildStyleProfile, draftInStyle, MAX_SAMPLES, MAX_SAMPLE_CHARS } from './style-profile.mjs'
import { createStudyDeck } from './study-cards.mjs'

export const WORK_SETTINGS = Object.freeze({ enabled: 'JARVIS_WORK' })
export const WORK_SETTING_IDS = Object.freeze(Object.values(WORK_SETTINGS))
export const MAX_URLS = 6
export const MAX_PAGE_BYTES = 600_000
export const FETCH_TIMEOUT_MS = 15_000
export const MAX_NOTE_ID = 120
export const MAX_NOTES_PER_CALL = 10
export const MAX_SEND_CHARS = 4000
export const REMINDER_EVERY_MS = 24 * 60 * 60 * 1000

const DAY = 86_400_000
const clip = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '')

export function defaultWorkDir(env = process.env) {
  if (env.JARVIS_WORK_DIR) return env.JARVIS_WORK_DIR
  return join(settingsDir(env), 'work')
}

/** Readable text from a fetched page: scripts, styles and tags removed. */
export function pageText(html) {
  return String(html ?? '')
    .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
}
const titleOf = (html) => clip(pageText((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html ?? '')) ?? [])[1] ?? ''), 160)

const sampleId = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12)

/**
 * @param {object} o
 * @param {string} o.dir folder for the deck, samples and research reports
 * @param {() => boolean} o.enabled
 * @param {(req: {system: string, prompt: string}) => Promise<string>} o.generate one model turn, no tools
 * @param {(url: string) => Promise<{text: string, url: string}>} o.fetchPage guarded fetch (bridge/net.mjs fetchText)
 * @param {{submit: (n: object) => unknown} | null} [o.notifier]
 * @param {() => {id: string, name: string, host?: string}[]} [o.sendTargets] the owner's own send targets (allow-list)
 * @param {((m: {target: string, text: string}) => Promise<{sent: boolean, reason?: string}>) | null} [o.sendMessage] the policy-checked sender
 * @param {{configured: () => boolean, find: (q: string, n?: number) => Promise<string[]>} | null} [o.webSearch] finds page addresses for a question (Q147); null: only owner-named pages
 */
export function createWorkDesk({ dir, enabled, generate, fetchPage, notifier = null, sendTargets = () => [], sendMessage = null, webSearch = null, now = () => Date.now() }) {
  const samplesFile = join(dir, 'style-samples.json')
  const remindFile = join(dir, 'study-reminder.json')
  let samples = []
  try { const v = JSON.parse(readFileSync(samplesFile, 'utf8')); if (Array.isArray(v?.samples)) samples = v.samples } catch { /* none yet */ }
  let lastReminder = 0
  try { lastReminder = Number(JSON.parse(readFileSync(remindFile, 'utf8')).at) || 0 } catch { /* never */ }

  const writeJson = (file, value) => {
    mkdirSync(dir, { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(value, null, 1))
    renameWithRetry(tmp, file)
  }
  const saveSamples = () => writeJson(samplesFile, { samples })
  const off = () => ({ ok: false, reason: 'The work desk is switched off.' })

  const deck = createStudyDeck({ file: join(dir, 'study-deck.json'), generate, now })
  const gate = createDraftGate({ now })

  const targetList = () => {
    if (!enabled() || !sendMessage) return []
    let list = []
    try { list = sendTargets() } catch { /* none */ }
    return (Array.isArray(list) ? list : []).map((t) => ({ id: String(t.id), name: String(t.name ?? t.id), host: t.host ? String(t.host) : '' }))
  }

  const viewSample = (s) => ({ id: s.id, approved: s.approved === true, chars: s.text.length, preview: s.text.slice(0, 80) })

  return {
    enabled,
    // -- research ----------------------------------------------------------
    async research({ question, urls }) {
      if (!enabled()) return off()
      let list = [...new Set((Array.isArray(urls) ? urls : []).filter((u) => typeof u === 'string').map((u) => u.trim()).filter(Boolean))].slice(0, MAX_URLS)
      if (!clip(question, 400)) return { ok: false, reason: 'Send a question.' }
      let searched = false
      if (!list.length) {
        // No addresses: look for pages, only if the owner set up a search key.
        if (!webSearch?.configured()) return { ok: false, reason: 'Send at least one page address (https), or add a web search key in Settings → Work.' }
        try { list = (await webSearch.find(clip(question, 400), MAX_URLS)).slice(0, MAX_URLS) } catch { return { ok: false, reason: 'The web search did not work. Try again, or name the pages yourself.' } }
        if (!list.length) return { ok: false, reason: 'The web search found no pages for that question.' }
        searched = true
      }
      let failed = 0
      const run = createResearchMission({
        dir: join(dir, 'research'),
        now: () => new Date(now()),
        extract: generate,
        search: async () => {
          const pages = []
          for (const u of list) {
            try {
              const got = await fetchPage(u)
              const html = String(got.text ?? '')
              pages.push({ url: got.url ?? u, title: titleOf(html), text: pageText(html) })
            } catch { failed++ }
          }
          return pages
        },
      })
      const out = await run.run(question)
      return out.ok ? { ...out, unreachable: failed, searched } : out
    },
    // -- writing style -----------------------------------------------------
    addSample(text) {
      if (!enabled()) return off()
      const body = clip(text, MAX_SAMPLE_CHARS)
      if (body.length < 20) return { ok: false, reason: 'That sample is too short.' }
      const id = sampleId(body)
      if (samples.some((s) => s.id === id)) return { ok: false, reason: 'Already added.' }
      if (samples.length >= MAX_SAMPLES) return { ok: false, reason: `At most ${MAX_SAMPLES} samples.` }
      samples.push({ id, text: body, approved: false })
      saveSamples()
      return { ok: true, sample: viewSample(samples.at(-1)) }
    },
    /** Only the owner's explicit approval makes a sample count toward the profile. */
    approveSample(id, approved = true) {
      if (!enabled()) return off()
      const s = samples.find((x) => x.id === id)
      if (!s) return { ok: false, reason: 'No such sample.' }
      s.approved = approved === true
      saveSamples()
      return { ok: true, sample: viewSample(s) }
    },
    removeSample(id) {
      const n = samples.length
      samples = samples.filter((s) => s.id !== id)
      saveSamples()
      return { ok: samples.length < n }
    },
    forgetSamples() { samples = []; saveSamples(); return { ok: true } },
    samples: () => samples.map(viewSample),
    profile: () => buildStyleProfile(samples),
    async draft({ brief, to, feedback = [] }) {
      if (!enabled()) return off()
      if (!clip(brief, 800)) return { ok: false, reason: 'Say what to write.' }
      if (!clip(to, 200)) return { ok: false, reason: 'Say who it is for.' }
      const out = await draftInStyle({ brief, profile: buildStyleProfile(samples), generate, feedback: Array.isArray(feedback) ? feedback : [], gate, to })
      if (!out.held?.ok) return { ok: false, reason: out.held?.reason ?? 'The draft could not be held.' }
      return { ok: true, outline: out.outline, revisions: out.revisions, draft: out.held.draft }
    },
    drafts: () => gate.list(),
    reviseDraft: (id, text) => (enabled() ? gate.revise(id, text) : off()),
    approveDraft: (id, seenText) => (enabled() ? gate.approve(id, seenText) : off()),
    discardDraft: (id) => ({ ok: gate.discard(id) }),
    /** Where an approved draft may go: only targets the owner added themselves. */
    sendTargets: () => ({ ok: true, targets: targetList() }),
    /**
     * Send an approved draft to one of the owner's targets. Refuses a draft that
     * is not approved for its current text, a target that is not on the list,
     * and text too long to send. The sender applies the kill switch, asks the
     * owner (unless the target is pre-approved), and writes the audit row. A
     * failed send leaves the draft approved, not sent.
     */
    async sendDraft(id, target) {
      if (!enabled()) return off()
      if (!sendMessage) return { ok: false, reason: 'Sending is not set up. Add a send target in Settings → Channels.' }
      const draft = gate.get(String(id ?? ''))
      if (!draft) return { ok: false, reason: 'No such draft.' }
      if (draft.state !== 'approved') return { ok: false, reason: draft.state === 'sent' ? 'Already sent.' : 'Approve the draft first.' }
      const t = String(target ?? '')
      if (!targetList().some((x) => x.id === t)) return { ok: false, reason: 'Pick one of your send targets.' }
      if (draft.text.length > MAX_SEND_CHARS) return { ok: false, reason: `That draft is over ${MAX_SEND_CHARS} characters. Shorten it to send.` }
      let failure = ''
      const out = await gate.send(draft.id, async ({ text }) => {
        let r
        try { r = await sendMessage({ target: t, text }) } catch { r = { sent: false, reason: 'The send did not work.' } }
        if (r?.sent !== true) { failure = clip(r?.reason, 200) || 'The send did not work.'; throw new Error(failure) }
      }).catch(() => ({ ok: false, reason: failure || 'The send did not work.' }))
      return out.ok ? { ok: true, draft: out.draft } : { ok: false, reason: out.reason }
    },
    // -- study -------------------------------------------------------------
    async addNotes(notes) {
      if (!enabled()) return off()
      const list = (Array.isArray(notes) ? notes : []).slice(0, MAX_NOTES_PER_CALL)
        .map((n) => ({ id: clip(n?.id, MAX_NOTE_ID), text: typeof n?.text === 'string' ? n.text : '' }))
        .filter((n) => n.id && n.text.trim())
      if (!list.length) return { ok: false, reason: 'Send notes as {id, text}.' }
      return { ok: true, ...(await deck.addNotes(list)) }
    },
    due: (limit = 10) => (enabled() ? { ok: true, cards: deck.due(limit).map(({ id, question, answer, noteId }) => ({ id, question, answer, noteId })) } : off()),
    grade(id, grade) {
      if (!enabled()) return off()
      let card
      try { card = deck.grade(id, grade) } catch { return { ok: false, reason: 'Grade is a number from 0 to 5.' } }
      return card ? { ok: true, due: card.due, interval: card.interval } : { ok: false, reason: 'No such card.' }
    },
    forgetNote: (noteId) => ({ ok: true, removed: deck.forget(String(noteId ?? '')) }),
    stats() {
      const all = deck.all()
      return { enabled: enabled(), searchConfigured: webSearch?.configured() === true, cards: all.length, due: enabled() ? deck.due(1000).length : 0, samples: samples.length, approvedSamples: samples.filter((s) => s.approved).length, drafts: gate.list().length }
    },
    /** At most one study reminder a day, through the notification policy; never speaks by itself. */
    tick() {
      if (!enabled() || !notifier) return 0
      const t = now()
      if (t - lastReminder < REMINDER_EVERY_MS) return 0
      const n = deck.due(1000).length
      if (!n) return 0
      try {
        notifier.submit({
          v: 1, id: `study-due:${Math.floor(t / DAY)}`, ts: t, source: 'study', urgency: 'info',
          audience: ['household'], privacy: 'private',
          title: `${n} study card${n === 1 ? '' : 's'} due`, body: `You have ${n} card${n === 1 ? '' : 's'} to review in Settings → Work.`, expiresAt: t + DAY,
        })
      } catch { return 0 }
      lastReminder = t
      try { writeJson(remindFile, { at: t }) } catch { /* reminder may repeat after a restart */ }
      return 1
    },
  }
}
