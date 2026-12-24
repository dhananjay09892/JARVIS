/**
 * The Facebook Messenger channel adapter, over Meta's Messenger Platform (task
 * C63; plan 20, spec §3). It translates and nothing else: authorisation,
 * limits, freeze, the reply filter and audit live in `index.mjs`.
 *
 * - Inbound is a webhook. The bridge has no public address, so the owner
 *   points Meta at a relay or tunnel they chose; whatever receives the request
 *   hands it to `receive()` (service.mjs → `/inbound/messenger`). Nothing is
 *   listened on here.
 * - Meta's address check (GET with hub.mode, hub.verify_token and
 *   hub.challenge) is answered only when the token matches the one in
 *   Settings, compared in constant time.
 * - Every POST is checked with `X-Hub-Signature-256` (HMAC-SHA256 of the raw
 *   body, keyed by the app secret) in constant time before the JSON is parsed.
 *   Only a person's message to the Page is read: echoes of the Page's own
 *   messages, receipts, postbacks, standby events and other objects are
 *   dropped, and attachments are described, never fetched. Replays are stopped
 *   by message id (kept in memory) and by an age limit.
 * - Outbound is the Send API with the Page access token (in a header, never in
 *   the address), `messaging_type: RESPONSE`, plain text, to the person the
 *   pipeline replies to, and only inside the 24-hour window that opens when
 *   they write. No message tags and no unsolicited sends. A daily send cap
 *   bounds volume. It talks only to graph.facebook.com and follows no redirect.
 * - Secrets are read through `getSecret` for each use, never kept on the
 *   object, and are redacted from every error, log line and `health()` field.
 * - Messenger is treated as low assurance and never carries private answers.
 *   No approvals over chat.
 *
 * Facts used, *verify* in the live check (developers.facebook.com was not
 * reachable from the build environment; the signature header was cross-checked
 * against search summaries, the rest is from memory of the public docs):
 *   - GET verify: hub.mode=subscribe, hub.verify_token, hub.challenge → 200
 *     with the challenge as the body.
 *   - POST: `X-Hub-Signature-256: sha256=<hex>`; body `{ object: 'page', entry:
 *     [{ id, time, messaging: [{ sender: { id }, recipient: { id }, timestamp
 *     (ms), message: { mid, text, attachments: [{ type }], is_echo } }] }] }`.
 *   - Send: POST https://graph.facebook.com/v{N}/me/messages, `{ recipient: {
 *     id }, messaging_type: 'RESPONSE', message: { text } }`; answer `{
 *     recipient_id, message_id }`; text up to 2,000 characters.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { splitReply } from './telegram.mjs'

export const API_HOST = 'graph.facebook.com'
export const GRAPH_VERSION = 'v27.0'
export const GRAPH_API = `https://${API_HOST}/${GRAPH_VERSION}`
export const TOKEN_SECRET = 'MESSENGER_PAGE_ACCESS_TOKEN'
export const APP_SECRET = 'MESSENGER_APP_SECRET'
export const VERIFY_SECRET = 'MESSENGER_VERIFY_TOKEN'
export const CAP_SETTING = 'JARVIS_MESSENGER_DAILY_CAP'
export const DEFAULT_DAILY_CAP = 100
export const MAX_MESSAGE_CHARS = 1500
export const MAX_PARTS = 3
export const MAX_INBOUND_CHARS = 16_000
export const MAX_WEBHOOK_BYTES = 256 * 1024
/** Replies are allowed for 24 hours after the person's last message. */
export const WINDOW_MS = 24 * 60 * 60 * 1000
/** A signed message older than this is treated as a replay. */
export const MAX_AGE_MS = 5 * 60 * 1000
const SEEN_LIMIT = 500
const WINDOW_LIMIT = 200

export const ACCESS_TOKEN = /^[A-Za-z0-9_-]{40,600}$/
export const APP_SECRET_SHAPE = /^[0-9a-f]{32}$/
export const VERIFY_TOKEN = /^[A-Za-z0-9_-]{8,100}$/
/** A page-scoped user id. */
export const PSID = /^\d{5,30}$/
const MESSAGE_ID = /^[A-Za-z0-9+/=_.$:-]{8,300}$/
const LONG_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g
const ID_ANYWHERE = /\d{9,30}/g

const text = (status, body = '') => ({ status, contentType: 'text/plain; charset=utf-8', body })
const refuse = (status) => text(status)
const abortError = () => Object.assign(new Error('stopped'), { name: 'AbortError' })
const first = (v) => (Array.isArray(v) ? v[0] : v)

/** Remove secrets (and anything secret-shaped) and user ids from text. */
export function redact(value, ...secrets) {
  let s = String(value ?? '')
  for (const t of secrets) if (t) s = s.split(t).join('[redacted]')
  return s.replace(LONG_TOKEN, '[redacted]').replace(ID_ANYWHERE, '[number]')
}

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

const clip = (s, n = MAX_INBOUND_CHARS) => (typeof s === 'string' && s ? s.slice(0, n) : undefined)

function equal(a, b) {
  const x = Buffer.from(String(a))
  const y = Buffer.from(String(b))
  if (x.length !== y.length) {
    timingSafeEqual(x, x)
    return false
  }
  return timingSafeEqual(x, y)
}

/** Meta's signature header value for a raw body. */
export function computeSignature(rawBody, appSecret) {
  return `sha256=${createHmac('sha256', appSecret).update(rawBody).digest('hex')}`
}

export function verifySignature(rawBody, signature, appSecret) {
  if (typeof signature !== 'string' || !signature.startsWith('sha256=') || !appSecret) return false
  return equal(computeSignature(rawBody, appSecret), signature)
}

/**
 * Every message a person sent the Page in one verified payload, as RawInbound
 * objects. Raw Messenger objects never leave here.
 */
export function normaliseInbound(payload, { now = Date.now() } = {}) {
  const out = []
  if (payload?.object !== 'page' || !Array.isArray(payload.entry)) return out
  for (const entry of payload.entry.slice(0, 20)) {
    for (const event of Array.isArray(entry?.messaging) ? entry.messaging.slice(0, 50) : []) {
      const m = event?.message
      if (!m || m.is_echo) continue
      const senderId = event.sender?.id
      if (typeof senderId !== 'string' || !PSID.test(senderId) || senderId === entry.id) continue
      if (typeof m.mid !== 'string' || !MESSAGE_ID.test(m.mid)) continue
      const ts = Number(event.timestamp)
      if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_AGE_MS) continue
      const raw = { channel: 'messenger', senderId, threadId: senderId, providerMessageId: m.mid, receivedAt: ts }
      const body = clip(m.text)
      if (body) raw.text = body
      if (Array.isArray(m.attachments) && m.attachments.length) {
        raw.attachments = m.attachments.slice(0, 10).map((a) => ({
          kind: a?.type === 'audio' ? 'audio' : a?.type === 'image' ? 'image' : 'file',
          bytes: null,
          refused: 'not-downloaded',
        }))
      }
      if (!raw.text && !raw.attachments) continue
      out.push(raw)
    }
  }
  return out
}

/**
 * @param {object} deps
 * @param {(name: string) => Promise<string|undefined>|string|undefined} deps.getSecret  vault / settings read
 * @param {typeof fetch} [deps.fetch]
 * @param {() => number} [deps.now]
 * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [deps.sleep]
 * @param {Console} [deps.log]
 */
export function createAdapter({ getSecret, fetch: doFetch = globalThis.fetch, now = () => Date.now(), sleep = wait, log = console } = {}) {
  if (typeof getSecret !== 'function') throw new Error('messenger: getSecret is required')

  let running = false
  let sink = null
  let controller = null
  let lastError
  let lastInboundAt
  let queued = 0
  let sentDay = new Date(now()).toISOString().slice(0, 10)
  let sentCount = 0
  /** sender id → when they last wrote to us (opens the 24-hour window) */
  const lastInbound = new Map()
  const seen = new Set()

  const remember = (key) => {
    if (seen.has(key)) return false
    seen.add(key)
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value)
    return true
  }

  /** One Graph API call. Errors are redacted before they leave this function. */
  async function call(method, path, json, { timeoutMs = 15_000 } = {}) {
    const token = await getSecret(TOKEN_SECRET)
    if (typeof token !== 'string' || !ACCESS_TOKEN.test(token)) throw new Error('Messenger Page access token is not set')
    try {
      const timeout = AbortSignal.timeout(timeoutMs)
      const res = await doFetch(`${GRAPH_API}/${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(json ? { 'content-type': 'application/json' } : {}) },
        body: json ? JSON.stringify(json) : undefined,
        redirect: 'error',
        signal: controller ? AbortSignal.any([controller.signal, timeout]) : timeout,
      })
      if (res.url && new URL(res.url).host !== API_HOST) throw new Error('messenger: answer came from another host')
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        const code = body?.error?.code
        const err = new Error(`messenger ${method} failed: ${res.status}${code ? ` (${code})` : ''}`)
        err.status = res.status
        err.code = code
        const ra = Number(res.headers?.get?.('retry-after'))
        err.retryAfter = Number.isFinite(ra) && ra > 0 ? ra : undefined
        throw err
      }
      return body ?? {}
    } catch (err) {
      if (err?.name === 'AbortError' && controller?.signal.aborted) throw abortError()
      const safe = new Error(redact(err?.message ?? String(err), token))
      safe.status = err?.status
      safe.code = err?.code
      safe.retryAfter = err?.retryAfter
      throw safe
    }
  }

  /** Daily send cap. The setting may lower or raise it; none set means the default. */
  async function takeFromCap(parts) {
    const raw = await getSecret(CAP_SETTING)
    const parsed = Number.parseInt(String(raw ?? ''), 10)
    const cap = Number.isInteger(parsed) && parsed >= 1 ? parsed : DEFAULT_DAILY_CAP
    const day = new Date(now()).toISOString().slice(0, 10)
    if (day !== sentDay) {
      sentDay = day
      sentCount = 0
    }
    if (sentCount + parts > cap) {
      lastError = 'daily message cap reached'
      throw new Error('messenger: daily message cap reached')
    }
    sentCount += parts
  }

  /** One message, retrying a rate limit or server error twice. */
  async function post(to, body) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await call('POST', 'me/messages', { recipient: { id: to }, messaging_type: 'RESPONSE', message: { text: body } })
      } catch (err) {
        const retryable = err?.status === 429 || err?.code === 613 || (err?.status >= 500 && err?.status < 600)
        if (!retryable || attempt >= 2) throw err
        await sleep(err.retryAfter ? err.retryAfter * 1000 : 500 * 2 ** attempt, controller?.signal)
      }
    }
  }

  return {
    id: 'messenger',
    capabilities() {
      return {
        text: true,
        maxTextChars: MAX_MESSAGE_CHARS,
        markup: 'none',
        voiceIn: false,
        voiceOut: false,
        imagesIn: false,
        imagesOut: false,
        buttons: false,
        threads: false,
        assurance: 'low', // first slice: no approvals or chat freeze over Messenger
        endToEnd: false,
        noPrivate: true,
        inbound: 'webhook',
      }
    },

    async start(handler) {
      if (running) return
      if (typeof handler !== 'function') throw new Error('messenger: start needs a sink')
      running = true
      sink = handler
      controller = new AbortController()
    },

    /** Stop accepting webhooks and sending. Immediate (freeze). */
    async stop() {
      running = false
      sink = null
      controller?.abort()
    },

    /**
     * One inbound webhook request: `{ method, query, headers, body }` with the
     * raw body. Resolves to `{ status, contentType, body }`. Nothing about why
     * a request was refused goes back.
     */
    async receive({ method = 'POST', query = {}, headers = {}, body = '' } = {}) {
      if (!running || !sink) return refuse(503)
      try {
        if (method === 'GET') {
          const want = await getSecret(VERIFY_SECRET)
          const challenge = query['hub.challenge']
          if (query['hub.mode'] !== 'subscribe' || typeof want !== 'string' || !VERIFY_TOKEN.test(want) || !equal(query['hub.verify_token'] ?? '', want) || typeof challenge !== 'string' || !/^\d{1,20}$/.test(challenge)) return refuse(403)
          return text(200, challenge)
        }
        if (method !== 'POST') return refuse(405)
        if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_WEBHOOK_BYTES) return refuse(413)
        const secret = await getSecret(APP_SECRET)
        if (typeof secret !== 'string' || !APP_SECRET_SHAPE.test(secret) || !verifySignature(body, first(headers['x-hub-signature-256']), secret)) {
          lastError = 'a webhook with a bad signature was refused'
          return refuse(403)
        }
        // Signed, so Meta sent it. From here on nothing is an error for Meta: answer 200 and move on.
        let payload
        try {
          payload = JSON.parse(body)
        } catch {
          return refuse(200)
        }
        const t = now()
        for (const raw of normaliseInbound(payload, { now: t })) {
          if (!remember(raw.providerMessageId)) continue // a replay
          lastInbound.delete(raw.senderId)
          lastInbound.set(raw.senderId, t)
          if (lastInbound.size > WINDOW_LIMIT) lastInbound.delete(lastInbound.keys().next().value)
          lastInboundAt = t
          lastError = undefined
          // Meta expects a quick answer; a chat turn can take longer, so do not hold the request.
          Promise.resolve(sink(raw)).catch((err) => log?.error?.('[jarvis] messenger: message not handled:', redact(err?.message ?? err)))
        }
        return refuse(200)
      } catch (err) {
        lastError = redact(err?.message ?? String(err))
        log?.warn?.('[jarvis] messenger webhook:', lastError)
        return refuse(500)
      }
    },

    /** Send one reply to a person, split at the limit, inside their 24-hour window. */
    async send(out) {
      if (!running) throw new Error('messenger: stopped')
      const to = String(out?.threadId ?? '')
      if (!PSID.test(to)) throw new Error('messenger: replies go to a person only')
      const last = lastInbound.get(to)
      if (last === undefined || now() - last > WINDOW_MS) throw new Error('messenger: outside the 24-hour window, so nothing was sent')
      const parts = splitReply(out.text, { max: MAX_MESSAGE_CHARS, parts: MAX_PARTS })
      queued += 1
      try {
        await takeFromCap(parts.length)
        const ids = []
        for (const part of parts) {
          if (!running) throw new Error('messenger: stopped')
          const r = await post(to, part)
          ids.push(String(r?.message_id ?? ''))
        }
        return { ok: true, parts: parts.length, providerMessageIds: ids }
      } finally {
        queued -= 1
      }
    },

    async sendApproval() {
      throw new Error('messenger: approvals are not offered over Messenger')
    },

    async ackCallback() {},

    /** The Settings "test" button: the Page token is good. Names only. */
    async check() {
      const r = await call('GET', 'me?fields=name')
      return { ok: true, username: typeof r?.name === 'string' ? r.name.slice(0, 64) : undefined }
    },

    health() {
      const today = new Date(now()).toISOString().slice(0, 10) === sentDay
      return { ok: running && !lastError, running, connected: running, lastPollAt: lastInboundAt, lastError, queued, sentToday: today ? sentCount : 0 }
    },
  }
}
