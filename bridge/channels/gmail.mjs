/**
 * The Gmail channel adapter (task C58; plan 20, spec §3): talk to JARVIS from a
 * dedicated Gmail mailbox through the Gmail API instead of IMAP/SMTP. Like the
 * other adapters it translates and nothing else: authorisation, limits,
 * freeze, the reply filter and audit live in `index.mjs`.
 *
 * - Sign-in is the shared Google OAuth module (task C04) under its own
 *   `gmail_channel` grant: `gmail.readonly` + `gmail.send`, nothing broader
 *   (no modify, no delete, no mailbox-wide access). It is a separate grant from
 *   the read-only Gmail data connector, so connecting one never widens the
 *   other. Use a mailbox made for JARVIS, not your own.
 * - Inbound is polling the API's history (`messageAdded`, INBOX only), so the
 *   bridge has no public endpoint. When the adapter starts it takes a
 *   bookmark at the mailbox's current history id and hears only mail that
 *   arrives afterwards. JARVIS never marks, labels, moves or deletes mail. If
 *   Google forgets the bookmark (HTTP 404), it takes a fresh one: mail that
 *   arrived in the gap is not acted on.
 * - Outbound is `users.messages.send`, plain text, to the address a message
 *   came from and nowhere else (`Reply-To` is ignored), in the same Gmail
 *   thread. A daily cap on sends is kept across restarts and fails closed.
 * - Email is slow and the sender is easy to fake, so the channel's assurance is
 *   low: no private answers, no approvals, no freeze from chat. The
 *   `Authentication-Results` header Gmail adds (SPF, DKIM, DMARC) is read; a
 *   message that fails it is dropped. Automated senders are ignored. The
 *   message parsing, quote splitting and these rules are shared with the email
 *   channel (`normaliseMail`).
 * - Everything in a message is data. Attachments are described, never opened.
 * - Tokens never leave the OAuth module; this file never sees one.
 */
import { Buffer } from 'node:buffer'
import { createHttp, ConnectorError } from '../connectors/http.mjs'
import { buildMessage, cleanAddress } from './smtp.mjs'
import {
  DEFAULT_DAILY_CAP,
  DEFAULT_POLL_MS,
  MAX_REPLY_CHARS,
  MIN_POLL_MS,
  PER_RECIPIENT_INTERVAL_MS,
  createDailyUsageStore,
  normaliseMail,
  redact,
} from './email.mjs'

export { createDailyUsageStore, redact }
export const GMAIL_HOST = 'gmail.googleapis.com'
export const GMAIL_API = `https://${GMAIL_HOST}/gmail/v1/users/me`
const MESSAGE_ID = /^[0-9a-f]{8,32}$/i
const HISTORY_ID = /^[0-9]{1,24}$/
/** Messages here are not conversations with the owner: never read. */
const SKIP_LABELS = new Set(['SPAM', 'TRASH', 'DRAFT', 'SENT'])
const PER_POLL = 10
const MAX_PENDING = 200
const MAX_HISTORY_PAGES = 5
const SEEN_LIMIT = 500
const THREAD_LIMIT = 200

const abortError = () => Object.assign(new Error('stopped'), { name: 'AbortError' })
const dayKey = (t) => new Date(t).toISOString().slice(0, 10)

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError())
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(abortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const b64url = (buf) => Buffer.from(buf).toString('base64url')
const fromB64url = (s) => Buffer.from(String(s ?? ''), 'base64url')

/**
 * @param {object} deps
 * @param {object|(() => object)} deps.gmailOAuth  a `createGoogleOAuth({ connectorId: 'gmail_channel' })` (or a function returning one, built on first use)
 * @param {(name: string) => string|undefined} [deps.getSetting]  plain settings (poll seconds, daily cap)
 * @param {object} [deps.gmailUsage]  `{ load, save }` for the daily send count
 * @param {string} [deps.gmailUsageFile]  where the day's send count is kept
 * @param {typeof fetch} [deps.fetch]
 * @param {() => number} [deps.now]
 * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [deps.sleep]
 * @param {Console} [deps.log]
 */
export function createAdapter({
  gmailOAuth,
  getSetting = () => undefined,
  gmailUsage = null,
  gmailUsageFile: usageFile,
  fetch: doFetch = globalThis.fetch,
  now = () => Date.now(),
  sleep = wait,
  log = console,
} = {}) {
  if (!gmailOAuth) throw new Error('gmail: gmailOAuth is required')

  const store = gmailUsage ?? (usageFile ? createDailyUsageStore(usageFile) : null)
  const api = createHttp({ fetch: doFetch, sleep: (ms) => sleep(ms), now, allowedHosts: [GMAIL_HOST] })
  let oauthInstance = null
  const oauth = () => (oauthInstance ??= typeof gmailOAuth === 'function' ? gmailOAuth() : gmailOAuth)

  let running = false
  let controller = null
  let loop = null
  let lastError
  let lastPollAt
  let lastInboundAt
  let queued = 0
  let own = null // this mailbox's own address, from the API
  let history // the bookmark: the last history id handled
  let pending = []
  const counts = { heard: 0, dropped: 0, authFailed: 0, authNone: 0, automated: 0 }
  let lastAuth
  const seen = new Set()
  /** address → how to thread a reply to them (their subject and ids, our Gmail thread). */
  const threads = new Map()
  const lastSentTo = new Map()
  let sentToday = { day: dayKey(now()), count: 0 }
  let usageBroken = false

  if (store) {
    try {
      const v = store.load()
      if (v && v.day === sentToday.day) sentToday = v
    } catch {
      usageBroken = true
    }
  }

  const remember = (key) => {
    if (seen.has(key)) return false
    seen.add(key)
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value)
    return true
  }

  const dailyCap = () => {
    const n = Number.parseInt(String(getSetting('JARVIS_GMAIL_DAILY_CAP') ?? ''), 10)
    return Number.isInteger(n) && n > 0 ? Math.min(n, 1000) : DEFAULT_DAILY_CAP
  }
  const pollMs = () => {
    const n = Number.parseInt(String(getSetting('JARVIS_GMAIL_POLL_SECONDS') ?? ''), 10)
    return Number.isInteger(n) && n > 0 ? Math.max(MIN_POLL_MS, Math.min(n * 1000, 3_600_000)) : DEFAULT_POLL_MS
  }

  const get = (path, params) => {
    const qs = params ? `?${new URLSearchParams(params).toString()}` : ''
    return oauth().authorizedJson(api, `${GMAIL_API}${path}${qs}`)
  }
  const is404 = (err) => err instanceof ConnectorError && err.status === 404
  const clean = (err) => redact(err?.message ?? String(err), own)

  async function profile() {
    const p = await get('/profile')
    const address = cleanAddress(String(p?.emailAddress ?? ''))
    const h = p?.historyId === undefined ? '' : String(p.historyId)
    if (!address || !HISTORY_ID.test(h)) throw new ConnectorError('bad-response', { detail: 'profile' })
    return { address, historyId: h }
  }

  /** New INBOX messages since `start`, oldest first, and where history now ends. */
  async function historySince(start) {
    const ids = []
    let latest = start
    let pageToken
    for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
      const params = { startHistoryId: start, historyTypes: 'messageAdded', labelId: 'INBOX', maxResults: '100' }
      if (pageToken) params.pageToken = pageToken
      const body = await get('/history', params)
      if (!body || typeof body !== 'object') throw new ConnectorError('bad-response', { detail: 'history.list' })
      for (const h of Array.isArray(body.history) ? body.history : []) {
        for (const a of Array.isArray(h?.messagesAdded) ? h.messagesAdded : []) {
          const m = a?.message
          if (typeof m?.id !== 'string' || !MESSAGE_ID.test(m.id)) continue
          if (Array.isArray(m.labelIds) && m.labelIds.some((l) => SKIP_LABELS.has(l))) continue
          if (!ids.includes(m.id)) ids.push(m.id)
        }
      }
      if (body.historyId !== undefined && HISTORY_ID.test(String(body.historyId))) latest = String(body.historyId)
      if (typeof body.nextPageToken !== 'string' || !body.nextPageToken) break
      pageToken = body.nextPageToken
    }
    return { ids, latest }
  }

  /** One pass. Returns how many messages went to the pipeline. */
  async function poll(sink) {
    if (!own || history === undefined) {
      const p = await profile()
      own = p.address
      history = p.historyId // mail from before now is never acted on
      pending = []
      return 0
    }
    try {
      const { ids, latest } = await historySince(history)
      for (const id of ids) if (!pending.includes(id)) pending.push(id)
      pending = pending.slice(0, MAX_PENDING)
      history = latest
    } catch (err) {
      if (!is404(err)) throw err
      const p = await profile() // Google forgot our bookmark: start again from now
      history = p.historyId
      pending = []
      return 0
    }
    let delivered = 0
    const batch = pending.splice(0, PER_POLL)
    for (const id of batch) {
      if (!running) break
      let msg
      try {
        msg = await get(`/messages/${id}`, { format: 'raw' })
      } catch (err) {
        if (is404(err)) continue // deleted since it arrived
        pending.unshift(id)
        throw err
      }
      if (typeof msg?.raw !== 'string') continue
      if (Array.isArray(msg.labelIds) && msg.labelIds.some((l) => SKIP_LABELS.has(l))) continue
      const internalDate = Number(msg.internalDate)
      const out = normaliseMail({ raw: fromB64url(msg.raw), internalDate: Number.isFinite(internalDate) ? internalDate : undefined }, { own, now: now() })
      if (out.drop) {
        counts.dropped += 1
        if (out.drop === 'auth-failed') counts.authFailed += 1
        if (out.drop === 'automated') counts.automated += 1
        continue
      }
      if (!remember(out.raw.providerMessageId)) continue
      if (out.auth.verdict === 'none') counts.authNone += 1
      lastAuth = { verdict: out.auth.verdict, at: now() }
      const gmailThread = typeof msg.threadId === 'string' && MESSAGE_ID.test(msg.threadId) ? msg.threadId : undefined
      threads.set(out.raw.threadId, { ...out.thread, gmailThread })
      if (threads.size > THREAD_LIMIT) threads.delete(threads.keys().next().value)
      const raw = { ...out.raw, channel: 'gmail' }
      counts.heard += 1
      lastInboundAt = now()
      delivered += 1
      try {
        await sink(raw)
      } catch (err) {
        log?.warn?.('[jarvis] gmail message not handled:', clean(err))
      }
    }
    return delivered
  }

  async function run(sink) {
    let backoff = pollMs()
    while (running) {
      try {
        await poll(sink)
        lastError = undefined
        lastPollAt = now()
        backoff = pollMs()
        await sleep(backoff, controller.signal)
      } catch (err) {
        if (!running) break
        lastError = clean(err)
        log?.warn?.('[jarvis] gmail poll:', lastError)
        // A revoked or missing sign-in will not fix itself quickly; do not hammer Google.
        const dead = err instanceof ConnectorError && ['auth', 'revoked', 'setup-needed'].includes(err.code)
        backoff = Math.min(Math.max(backoff * 2, dead ? 600_000 : 0), 3_600_000)
        try {
          await sleep(backoff, controller.signal)
        } catch {
          break
        }
      }
    }
  }

  function takeSlot() {
    const t = now()
    const d = dayKey(t)
    if (sentToday.day !== d) sentToday = { day: d, count: 0 }
    if (usageBroken) throw new Error('gmail: the send count cannot be saved, so sending is stopped')
    if (sentToday.count >= dailyCap()) throw new Error('gmail: the daily send limit is reached')
    sentToday = { day: sentToday.day, count: sentToday.count + 1 }
    try {
      store?.save(sentToday)
    } catch {
      usageBroken = true
      throw new Error('gmail: the send count cannot be saved, so sending is stopped')
    }
  }

  return {
    id: 'gmail',
    capabilities() {
      return {
        text: true,
        maxTextChars: MAX_REPLY_CHARS,
        markup: 'none',
        voiceIn: false,
        voiceOut: false,
        imagesIn: false,
        imagesOut: false,
        buttons: false,
        threads: true,
        assurance: 'low', // the sender address can be faked (spec §3)
        noPrivate: true, // never a private answer, an approval or a freeze (spec §5.5)
        endToEnd: false,
        inbound: 'poll',
      }
    },

    /** Start polling; `sink(raw)` is called once per message. */
    async start(sink) {
      if (running) return
      if (typeof sink !== 'function') throw new Error('gmail: start needs a sink')
      running = true
      own = null
      history = undefined
      pending = []
      controller = new AbortController()
      loop = run(sink)
    },

    /** Stop polling and sending. Resolves within a second (freeze). */
    async stop() {
      if (!running) return
      running = false
      controller?.abort()
      await Promise.race([loop, wait(1000)]).catch(() => {})
      loop = null
    },

    /**
     * Reply to a sender we heard from since the bridge started. `out.threadId`
     * is their address; nothing else is ever an address JARVIS writes to.
     */
    async send(out) {
      if (!running) throw new Error('gmail: stopped')
      const to = cleanAddress(String(out?.threadId ?? ''))
      const thread = to ? threads.get(to) : undefined
      if (!to || !thread || !own) throw new Error('gmail: replies go only to a sender who has just written')
      const gap = PER_RECIPIENT_INTERVAL_MS - (now() - (lastSentTo.get(to) ?? -Infinity))
      if (gap > 0) await sleep(gap)
      if (!running) throw new Error('gmail: stopped')
      takeSlot()
      const subject = /^re\s*:/i.test(thread.subject) ? thread.subject : `Re: ${thread.subject || 'your message'}`
      queued += 1
      try {
        const m = buildMessage({
          from: own,
          to,
          subject,
          text: String(out.text ?? '').slice(0, MAX_REPLY_CHARS),
          inReplyTo: thread.messageId,
          references: thread.references,
          date: new Date(now()),
        })
        const body = { raw: b64url(m.data) }
        if (thread.gmailThread) body.threadId = thread.gmailThread
        const sent = await oauth().authorizedJson(api, `${GMAIL_API}/messages/send`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        lastSentTo.set(to, now())
        const id = typeof sent?.id === 'string' ? sent.id : m.id
        return { ok: true, parts: 1, providerMessageIds: [id] }
      } catch (err) {
        lastError = clean(err)
        throw new Error(lastError)
      } finally {
        queued -= 1
      }
    },

    /** Approval cards are not offered over email (low assurance). */
    async sendApproval() {
      throw new Error('gmail: approvals are not offered over email')
    },

    async ackCallback() {},

    /** The Settings "test" button: is the sign-in good, and whose mailbox is it? */
    async check() {
      try {
        const p = await profile()
        return { ok: true, username: p.address.replace(/^[^@]{1,3}[^@]*@/, '…@') }
      } catch (err) {
        throw new Error(clean(err))
      }
    },

    health() {
      return {
        ok: running && !lastError,
        running,
        connected: lastPollAt !== undefined && !lastError,
        lastPollAt,
        lastInboundAt,
        lastError,
        queued,
        heard: counts.heard,
        dropped: counts.dropped,
        authFailed: counts.authFailed,
        authNone: counts.authNone,
        automated: counts.automated,
        lastAuth,
        mailbox: own ? own.replace(/^[^@]{1,3}[^@]*@/, '…@') : undefined,
        sentToday: sentToday.day === dayKey(now()) ? sentToday.count : 0,
        dailyCap: dailyCap(),
      }
    },
  }
}
