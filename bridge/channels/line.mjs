/**
 * The LINE channel adapter (task C60; plan 20, spec §3). It translates and
 * nothing else: authorisation, limits, freeze, the reply filter and audit live
 * in `index.mjs`.
 *
 * - Inbound is the LINE Messaging API webhook (HTTP). The bridge has no public
 *   address, so the owner points the channel's webhook URL at a relay or tunnel
 *   they chose; whatever receives the request hands it to `receive()`
 *   (service.mjs → `/inbound/line`). Nothing is listened on here.
 * - Every POST must carry a valid `X-Line-Signature` (base64 HMAC-SHA256 of the
 *   raw body keyed with the channel secret, compared in constant time) before
 *   the JSON is parsed. A bad request is refused and says nothing about why.
 * - Only one-to-one chats (`source.type: user`) in active mode with plain text
 *   are answered. Groups, rooms, follow/unfollow, postbacks and other events are
 *   dropped; images, audio, video and files are described, never fetched (spec
 *   D3, F3). LINE does not sign a timestamp, so replays are stopped by the
 *   webhook event id and message id (kept in memory) and by an age limit.
 *   LINE's own redeliveries carry the same event id and are dropped too.
 * - Outbound is the push endpoint with the channel access token, plain `text`
 *   messages only (no mentions, templates, flex or emoji substitution), to a
 *   user id. Reply tokens are not used: they expire quickly and a chat turn can
 *   take longer. A retry key makes a retried push idempotent. A daily send cap
 *   bounds cost (LINE also counts pushes against the account's monthly quota).
 * - Secrets are read through `getSecret` for each use, never kept on the
 *   object, and are redacted from every error, log line and `health()` field.
 *   It talks only to api.line.me and follows no redirect.
 * - LINE text is treated as medium assurance and never carries private answers
 *   (the vendor's cloud holds the messages). No approvals over chat.
 *
 * Facts used, *verify* in the live check (developers.line.biz was not reachable
 * from the build environment; these are from memory of the public docs):
 *   - signature: header `x-line-signature` = base64(HMAC-SHA256(channel secret, raw body)).
 *   - body: `{ destination, events: [ { type: 'message', mode: 'active', timestamp (ms),
 *     webhookEventId, deliveryContext: { isRedelivery }, source: { type: 'user', userId },
 *     replyToken, message: { id, type: 'text', text } } ] }`. The console's
 *     "Verify" button posts a signed body with an empty `events` list.
 *   - push: POST https://api.line.me/v2/bot/message/push, Bearer channel access
 *     token, `{ to, messages: [ { type: 'text', text } ] }`, up to 5 messages of
 *     up to 5000 characters, header `X-Line-Retry-Key` (UUID) for safe retries.
 *     429 means rate limit or monthly quota; 401 a bad or revoked token.
 *   - bot info: GET https://api.line.me/v2/bot/info → `{ userId, basicId, displayName }`.
 *   - user ids are `U` plus 32 hex characters.
 */
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { splitReply } from './telegram.mjs'

export const HOST = 'api.line.me'
export const SECRET_SECRET = 'LINE_CHANNEL_SECRET'
export const TOKEN_SECRET = 'LINE_CHANNEL_ACCESS_TOKEN'
export const CAP_SETTING = 'JARVIS_LINE_DAILY_CAP'
export const DEFAULT_DAILY_CAP = 50
export const MAX_MESSAGE_CHARS = 4500
export const MAX_PARTS = 3
export const MAX_INBOUND_CHARS = 16_000
export const MAX_WEBHOOK_BYTES = 256 * 1024
/** An event older than this is treated as a replay. */
export const MAX_AGE_MS = 5 * 60 * 1000
const SEEN_LIMIT = 500

export const CHANNEL_SECRET = /^[0-9a-f]{32}$/
export const ACCESS_TOKEN = /^[A-Za-z0-9+/=_-]{40,500}$/
const USER_ID = /^U[0-9a-f]{32}$/
const MESSAGE_ID = /^\d{5,30}$/
const EVENT_ID = /^[A-Za-z0-9_-]{8,64}$/
const SECRET_ANYWHERE = /\b(?:U[0-9a-f]{32}|[A-Za-z0-9+/=_-]{40,})\b/g

const reply = (status, body = '', contentType = 'text/plain; charset=utf-8') => ({ status, contentType, body })
const refuse = (status) => reply(status)
const abortError = () => Object.assign(new Error('stopped'), { name: 'AbortError' })

/** Remove secrets (and anything secret- or id-shaped) from text. */
export function redact(value, ...secrets) {
  let s = String(value ?? '')
  for (const t of secrets) if (t) s = s.split(t).join('[redacted]')
  return s.replace(SECRET_ANYWHERE, '[redacted]')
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

/** The signature LINE puts in `X-Line-Signature`. */
export const computeSignature = (channelSecret, rawBody) => createHmac('sha256', channelSecret).update(rawBody).digest('base64')

export function verifySignature(rawBody, signature, channelSecret) {
  if (typeof signature !== 'string' || !signature || typeof channelSecret !== 'string' || !channelSecret) return false
  return equal(computeSignature(channelSecret, rawBody), signature)
}

/** LINE text messages have no markup, so only control characters are removed. */
export const cleanText = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')

/**
 * Turn one webhook event into a RawInbound, or null when it is not something
 * JARVIS listens to. Raw LINE objects never leave here.
 */
export function normaliseEvent(event, { now = Date.now() } = {}) {
  if (event?.type !== 'message' || event.mode === 'standby') return null
  if (event.source?.type !== 'user') return null // D3: one-to-one only
  const senderId = event.source.userId
  if (typeof senderId !== 'string' || !USER_ID.test(senderId)) return null
  const m = event.message
  if (!m || typeof m.id !== 'string' || !MESSAGE_ID.test(m.id)) return null
  const ts = Number(event.timestamp)
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_AGE_MS) return null
  const raw = { channel: 'line', senderId, threadId: senderId, providerMessageId: m.id, receivedAt: ts }
  if (m.type === 'text') {
    const body = clip(m.text)
    if (body) raw.text = body
  } else if (['image', 'audio', 'video', 'file', 'sticker'].includes(m.type)) {
    const kind = m.type === 'audio' ? 'audio' : m.type === 'image' || m.type === 'sticker' ? 'image' : 'file'
    raw.attachments = [{ kind, bytes: null, refused: 'not-downloaded' }]
  }
  if (!raw.text && !raw.attachments) return null
  return raw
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
  if (typeof getSecret !== 'function') throw new Error('line: getSecret is required')

  let running = false
  let sink = null
  let controller = null
  let lastError
  let lastInboundAt
  let queued = 0
  let sentDay = new Date(now()).toISOString().slice(0, 10)
  let sentCount = 0
  const seen = new Set()

  const remember = (key) => {
    if (seen.has(key)) return false
    seen.add(key)
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value)
    return true
  }

  async function read(name, shape, label) {
    const v = await getSecret(name)
    if (typeof v !== 'string' || !shape.test(v)) throw new Error(`LINE ${label} is not set`)
    return v
  }

  /** One API call. Errors are redacted before they leave this function. */
  async function call(method, path, json, { retryKey, timeoutMs = 15_000 } = {}) {
    const token = await read(TOKEN_SECRET, ACCESS_TOKEN, 'channel access token')
    try {
      const timeout = AbortSignal.timeout(timeoutMs)
      const res = await doFetch(`https://${HOST}/v2/bot/${path}`, {
        method,
        headers: {
          accept: 'application/json',
          authorization: `Bearer ${token}`,
          ...(json ? { 'content-type': 'application/json; charset=utf-8' } : {}),
          ...(retryKey ? { 'x-line-retry-key': retryKey } : {}),
        },
        body: json ? JSON.stringify(json) : undefined,
        redirect: 'error',
        signal: controller ? AbortSignal.any([controller.signal, timeout]) : timeout,
      })
      if (res.url && new URL(res.url).host !== HOST) throw new Error('line: answer came from another host')
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        const err = new Error(`line ${method} failed: ${res.status}`)
        err.status = res.status
        const ra = Number(res.headers?.get?.('retry-after'))
        err.retryAfter = Number.isFinite(ra) && ra > 0 ? ra : undefined
        throw err
      }
      return body ?? {}
    } catch (err) {
      if (err?.name === 'AbortError' && controller?.signal.aborted) throw abortError()
      const safe = new Error(redact(err?.message ?? String(err), token))
      safe.status = err?.status
      safe.retryAfter = err?.retryAfter
      throw safe
    }
  }

  /** A call that retries a rate limit or server error twice, then gives up. */
  async function withRetry(method, path, json, retryKey) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await call(method, path, json, { retryKey })
      } catch (err) {
        const retryable = err?.status === 429 || (err?.status >= 500 && err?.status < 600)
        if (!retryable || attempt >= 2) throw err
        await sleep(err.retryAfter ? err.retryAfter * 1000 : 500 * 2 ** attempt, controller?.signal)
      }
    }
  }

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
      throw new Error('line: daily message cap reached')
    }
    sentCount += parts
  }

  return {
    id: 'line',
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
        assurance: 'low', // first slice: no approvals or chat freeze over LINE
        endToEnd: false,
        noPrivate: true,
        inbound: 'webhook',
      }
    },

    async start(handler) {
      if (running) return
      if (typeof handler !== 'function') throw new Error('line: start needs a sink')
      running = true
      sink = handler
      controller = new AbortController()
    },

    /** Stop accepting callbacks and sending. Immediate (freeze). */
    async stop() {
      running = false
      sink = null
      controller?.abort()
    },

    /**
     * One inbound webhook: `{ method, headers, body }` with the raw body.
     * Resolves to `{ status, contentType, body }`. Nothing about why a request
     * was refused goes back.
     */
    async receive({ method = 'POST', headers = {}, body = '' } = {}) {
      if (!running || !sink) return refuse(503)
      try {
        if (method !== 'POST') return refuse(405)
        if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_WEBHOOK_BYTES) return refuse(413)
        const secret = await getSecret(SECRET_SECRET)
        const first = (v) => (Array.isArray(v) ? v[0] : v)
        if (typeof secret !== 'string' || !CHANNEL_SECRET.test(secret) || !verifySignature(body, first(headers['x-line-signature']), secret)) {
          lastError = 'a webhook with a bad signature was refused'
          return refuse(403)
        }
        // Signed, so LINE sent it. From here on nothing is an error for LINE: answer 200 and move on.
        let payload
        try {
          payload = JSON.parse(body)
        } catch {
          return refuse(200)
        }
        const t = now()
        const events = Array.isArray(payload?.events) ? payload.events.slice(0, 50) : []
        for (const ev of events) {
          const eventId = ev?.webhookEventId
          if (typeof eventId !== 'string' || !EVENT_ID.test(eventId) || !remember(`e:${eventId}`)) continue // a replay or redelivery
          const raw = normaliseEvent(ev, { now: t })
          if (!raw || !remember(`m:${raw.providerMessageId}`)) continue
          lastInboundAt = t
          lastError = undefined
          // LINE expects a quick answer; a chat turn can take longer, so do not hold the request.
          Promise.resolve(sink(raw)).catch((err) => log?.error?.('[jarvis] line: message not handled:', redact(err?.message ?? err)))
        }
        return refuse(200)
      } catch (err) {
        lastError = redact(err?.message ?? String(err))
        log?.warn?.('[jarvis] line webhook:', lastError)
        return refuse(500)
      }
    },

    /** Send one reply to a one-to-one chat, split at the limit. `out.threadId` is the user id. */
    async send(out) {
      if (!running) throw new Error('line: stopped')
      const to = String(out?.threadId ?? '')
      if (!USER_ID.test(to)) throw new Error('line: replies go to a one-to-one chat only')
      const parts = splitReply(cleanText(out.text), { max: MAX_MESSAGE_CHARS, parts: MAX_PARTS })
      queued += 1
      try {
        await takeFromCap(parts.length)
        if (!running) throw new Error('line: stopped')
        await withRetry('POST', 'message/push', { to, messages: parts.map((text) => ({ type: 'text', text })) }, randomUUID())
        return { ok: true, parts: parts.length, providerMessageIds: [] }
      } finally {
        queued -= 1
      }
    },

    async sendApproval() {
      throw new Error('line: approvals are not offered over LINE')
    },

    async ackCallback() {},

    /** The Settings "test" button: access token good. Names only. */
    async check() {
      const r = await withRetry('GET', 'info')
      return { ok: true, username: typeof r?.displayName === 'string' ? r.displayName.slice(0, 64) : undefined }
    },

    health() {
      const today = new Date(now()).toISOString().slice(0, 10) === sentDay
      return { ok: running && !lastError, running, connected: running, lastPollAt: lastInboundAt, lastError, queued, sentToday: today ? sentCount : 0 }
    },
  }
}
