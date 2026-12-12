/**
 * The Feishu / Lark channel adapter (task C57; plan 20, spec §3). It translates
 * and nothing else: authorisation, limits, freeze, the reply filter and audit
 * live in `index.mjs`.
 *
 * - Inbound is the event callback (HTTP). The bridge has no public address, so
 *   the owner points the app's request URL at a relay or tunnel they chose;
 *   whatever receives the request hands it to `receive()` (service.mjs →
 *   `/inbound/feishu`). Nothing is listened on here. (Feishu's long-connection
 *   mode needs the vendor SDK's binary framing; it is left for a later slice.)
 * - Every POST must carry a valid `X-Lark-Signature` (SHA-256 of timestamp +
 *   nonce + encrypt key + raw body, compared in constant time) and a timestamp
 *   under five minutes old, before the JSON is parsed. The encrypt key is
 *   required: the payload is then AES-256-CBC encrypted and is decrypted here.
 *   The verification token inside the event must match too, and the event must
 *   be for our own app id. A bad request is refused and says nothing about why.
 * - The one-time address check (`type: url_verification`) is answered only when
 *   it is signed and its token matches; the challenge is echoed only if it is a
 *   plain token-like string.
 * - Only one-to-one chats (`p2p`) with a real person (`sender_type: user`) and
 *   plain text are answered. Groups, bots, edits and other message types are
 *   dropped; media is described, never fetched (spec D3, F3). Replays are
 *   dropped by event id and message id.
 * - Outbound is `im/v1/messages` with a tenant access token (fetched with the
 *   app id and secret, cached until just before it expires), plain text only,
 *   to a one-to-one chat id (`oc_…`). `<` is replaced so reply text cannot
 *   become an `<at>` mention or markup (spec I6). A daily send cap bounds cost.
 * - Secrets are read through `getSecret` for each use, never kept on the
 *   object, and are redacted from every error, log line and `health()` field.
 *   It talks only to open.feishu.cn or open.larksuite.com (a Setting) and
 *   follows no redirect.
 * - Feishu text is treated as medium assurance and never carries private
 *   answers (the vendor's cloud holds the messages). No approvals over chat.
 *
 * Facts used, *verify* in the live check (the Feishu docs were not reachable
 * from the build environment; these are from memory and third-party write-ups):
 *   - tenant token: POST /open-apis/auth/v3/tenant_access_token/internal
 *     `{ app_id, app_secret }` → `{ code: 0, tenant_access_token, expire }` (seconds).
 *   - send: POST /open-apis/im/v1/messages?receive_id_type=chat_id, Bearer token,
 *     `{ receive_id, msg_type: 'text', content: '{"text":"…"}', uuid }` →
 *     `{ code: 0, data: { message_id } }`. Errors are HTTP 200 with a non-zero
 *     `code` (99991663 / 99991661 / 99991668: token invalid or expired; 99991400
 *     and HTTP 429: rate limited).
 *   - event v2: `{ schema: '2.0', header: { event_id, event_type:
 *     'im.message.receive_v1', create_time (ms), token, app_id }, event: { sender:
 *     { sender_id: { open_id }, sender_type }, message: { message_id, chat_id,
 *     chat_type, message_type, content (JSON string), create_time } } }`.
 *   - encrypted body: `{ encrypt: base64 }`; key = SHA-256(encrypt key); the
 *     first 16 bytes are the IV; AES-256-CBC, PKCS#7.
 *   - signature: `X-Lark-Request-Timestamp`, `X-Lark-Request-Nonce`,
 *     `X-Lark-Signature` = hex SHA-256(timestamp + nonce + encryptKey + body).
 *   - bot info: GET /open-apis/bot/v3/info → `{ bot: { app_name } }`.
 */
import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto'
import { splitReply } from './telegram.mjs'

export const HOSTS = Object.freeze({ feishu: 'open.feishu.cn', lark: 'open.larksuite.com' })
export const APP_ID_SECRET = 'FEISHU_APP_ID'
export const APP_SECRET = 'FEISHU_APP_SECRET'
export const TOKEN_SECRET = 'FEISHU_VERIFICATION_TOKEN'
export const KEY_SECRET = 'FEISHU_ENCRYPT_KEY'
export const REGION_SETTING = 'FEISHU_REGION'
export const CAP_SETTING = 'JARVIS_FEISHU_DAILY_CAP'
export const DEFAULT_DAILY_CAP = 100
export const MAX_MESSAGE_CHARS = 3000
export const MAX_PARTS = 3
export const MAX_INBOUND_CHARS = 16_000
export const MAX_WEBHOOK_BYTES = 256 * 1024
/** A signed request older than this is treated as a replay. */
export const MAX_AGE_MS = 5 * 60 * 1000
const SEEN_LIMIT = 500

export const APP_ID = /^cli_[a-z0-9]{8,40}$/
export const APP_SECRET_SHAPE = /^[A-Za-z0-9]{16,80}$/
export const VERIFICATION_TOKEN = /^[A-Za-z0-9_-]{8,80}$/
export const ENCRYPT_KEY = /^[A-Za-z0-9_-]{1,80}$/
const OPEN_ID = /^ou_[A-Za-z0-9]{8,64}$/
const CHAT_ID = /^oc_[A-Za-z0-9]{8,64}$/
const MESSAGE_ID = /^om_[A-Za-z0-9]{8,64}$/
const EVENT_ID = /^[A-Za-z0-9_-]{8,100}$/
const CHALLENGE = /^[A-Za-z0-9_-]{1,200}$/
const SECRET_ANYWHERE = /\b(?:t-[A-Za-z0-9]{10,}|cli_[a-z0-9]{8,}|o[ucn]_[A-Za-z0-9]{8,}|[A-Za-z0-9]{32,})\b/g
const TOKEN_EXPIRED = new Set([99991663, 99991661, 99991668])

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

/** The signature Feishu puts in `X-Lark-Signature`. */
export function computeSignature(timestamp, nonce, encryptKey, rawBody) {
  return createHash('sha256').update(String(timestamp) + String(nonce) + String(encryptKey) + rawBody).digest('hex')
}

export function verifySignature(rawBody, { timestamp, nonce, signature }, encryptKey, nowMs = Date.now()) {
  if (typeof timestamp !== 'string' || typeof nonce !== 'string' || typeof signature !== 'string' || !encryptKey) return false
  const ts = Number(timestamp) * (timestamp.length <= 11 ? 1000 : 1)
  if (!Number.isFinite(ts) || Math.abs(nowMs - ts) > MAX_AGE_MS) return false
  return equal(computeSignature(timestamp, nonce, encryptKey, rawBody), signature)
}

/** Decrypt an `encrypt` field. Throws on anything malformed. */
export function decrypt(encrypted, encryptKey) {
  const buf = Buffer.from(String(encrypted), 'base64')
  if (buf.length < 32 || (buf.length - 16) % 16 !== 0) throw new Error('feishu: bad encrypted payload')
  const key = createHash('sha256').update(encryptKey).digest()
  const d = createDecipheriv('aes-256-cbc', key, buf.subarray(0, 16))
  return Buffer.concat([d.update(buf.subarray(16)), d.final()]).toString('utf8')
}

/** Escape text for a Feishu text message so it cannot make a mention or markup. */
export const escapeText = (s) => String(s ?? '').replace(/</g, '＜')

/**
 * Turn one decrypted v2 event into a RawInbound, or null when it is not
 * something JARVIS listens to. Raw Feishu objects never leave here.
 */
export function normaliseEvent(payload, { appId, now = Date.now() } = {}) {
  if (payload?.schema !== '2.0' || payload.header?.event_type !== 'im.message.receive_v1') return null
  if (appId && payload.header.app_id !== appId) return null
  const e = payload.event
  const m = e?.message
  if (!m || e.sender?.sender_type !== 'user') return null // F3: never bots
  if (m.chat_type !== 'p2p') return null // D3: one-to-one only
  const senderId = e.sender.sender_id?.open_id
  if (typeof senderId !== 'string' || !OPEN_ID.test(senderId)) return null
  if (typeof m.chat_id !== 'string' || !CHAT_ID.test(m.chat_id)) return null
  if (typeof m.message_id !== 'string' || !MESSAGE_ID.test(m.message_id)) return null
  const ts = Number(m.create_time)
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_AGE_MS) return null
  const raw = { channel: 'feishu', senderId, threadId: m.chat_id, providerMessageId: m.message_id, receivedAt: ts }
  if (m.message_type === 'text') {
    let content
    try {
      content = JSON.parse(m.content)
    } catch {
      return null
    }
    const body = clip(content?.text)
    if (body) raw.text = body
  } else if (['image', 'audio', 'media', 'file', 'sticker'].includes(m.message_type)) {
    const kind = m.message_type === 'audio' ? 'audio' : m.message_type === 'image' || m.message_type === 'sticker' ? 'image' : 'file'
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
  if (typeof getSecret !== 'function') throw new Error('feishu: getSecret is required')

  let running = false
  let sink = null
  let controller = null
  let lastError
  let lastInboundAt
  let queued = 0
  let sentDay = new Date(now()).toISOString().slice(0, 10)
  let sentCount = 0
  let cached = null // { token, until }
  const seen = new Set()

  const remember = (key) => {
    if (seen.has(key)) return false
    seen.add(key)
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value)
    return true
  }

  async function read(name, shape, label) {
    const v = await getSecret(name)
    if (typeof v !== 'string' || !shape.test(v)) throw new Error(`Feishu ${label} is not set`)
    return v
  }

  async function host() {
    const r = await getSecret(REGION_SETTING)
    return r === 'lark' ? HOSTS.lark : HOSTS.feishu
  }

  /** One API call. Errors are redacted before they leave this function. */
  async function call(method, path, json, { token, timeoutMs = 15_000 } = {}) {
    const h = await host()
    try {
      const timeout = AbortSignal.timeout(timeoutMs)
      const res = await doFetch(`https://${h}/open-apis/${path}`, {
        method,
        headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(json ? { 'content-type': 'application/json; charset=utf-8' } : {}) },
        body: json ? JSON.stringify(json) : undefined,
        redirect: 'error',
        signal: controller ? AbortSignal.any([controller.signal, timeout]) : timeout,
      })
      if (res.url && new URL(res.url).host !== h) throw new Error('feishu: answer came from another host')
      const body = await res.json().catch(() => null)
      if (!res.ok || (body && body.code !== undefined && body.code !== 0)) {
        const err = new Error(`feishu ${method} failed: ${res.ok ? '' : `${res.status} `}${body?.code ?? ''}`.trim())
        err.status = res.status
        err.code = body?.code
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

  async function tenantToken(force = false) {
    if (!force && cached && cached.until > now()) return cached.token
    const appId = await read(APP_ID_SECRET, APP_ID, 'app id')
    const appSecret = await read(APP_SECRET, APP_SECRET_SHAPE, 'app secret')
    let r
    try {
      r = await call('POST', 'auth/v3/tenant_access_token/internal', { app_id: appId, app_secret: appSecret })
    } catch (err) {
      throw new Error(redact(err.message, appSecret, appId))
    }
    if (typeof r.tenant_access_token !== 'string' || !r.tenant_access_token) throw new Error('feishu: no access token in the answer')
    const ttl = Number.isFinite(r.expire) && r.expire > 120 ? r.expire : 600
    cached = { token: r.tenant_access_token, until: now() + (ttl - 60) * 1000 }
    return cached.token
  }

  /** An authenticated call that refreshes an expired token once. */
  async function authed(method, path, json) {
    let token = await tenantToken()
    for (let attempt = 0; ; attempt++) {
      try {
        return await call(method, path, json, { token })
      } catch (err) {
        if (TOKEN_EXPIRED.has(err?.code) && attempt === 0) {
          token = await tenantToken(true)
          continue
        }
        const retryable = err?.status === 429 || err?.code === 99991400 || (err?.status >= 500 && err?.status < 600)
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
      throw new Error('feishu: daily message cap reached')
    }
    sentCount += parts
  }

  return {
    id: 'feishu',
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
        assurance: 'low', // first slice: no approvals or chat freeze over Feishu
        endToEnd: false,
        noPrivate: true,
        inbound: 'webhook',
      }
    },

    async start(handler) {
      if (running) return
      if (typeof handler !== 'function') throw new Error('feishu: start needs a sink')
      running = true
      sink = handler
      controller = new AbortController()
    },

    /** Stop accepting callbacks and sending. Immediate (freeze). */
    async stop() {
      running = false
      sink = null
      cached = null
      controller?.abort()
    },

    /**
     * One inbound callback: `{ method, headers, body }` with the raw body.
     * Resolves to `{ status, contentType, body }`. Nothing about why a request
     * was refused goes back.
     */
    async receive({ method = 'POST', headers = {}, body = '' } = {}) {
      if (!running || !sink) return refuse(503)
      try {
        if (method !== 'POST') return refuse(405)
        if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_WEBHOOK_BYTES) return refuse(413)
        const key = await getSecret(KEY_SECRET)
        const first = (v) => (Array.isArray(v) ? v[0] : v)
        const t = now()
        if (
          typeof key !== 'string' ||
          !ENCRYPT_KEY.test(key) ||
          !verifySignature(body, { timestamp: first(headers['x-lark-request-timestamp']), nonce: first(headers['x-lark-request-nonce']), signature: first(headers['x-lark-signature']) }, key, t)
        ) {
          lastError = 'a callback with a bad signature was refused'
          return refuse(403)
        }
        // Signed, so Feishu sent it. From here on nothing is an error for Feishu: answer 200 and move on.
        let payload
        try {
          const outer = JSON.parse(body)
          payload = typeof outer?.encrypt === 'string' ? JSON.parse(decrypt(outer.encrypt, key)) : null
        } catch {
          return refuse(200)
        }
        if (!payload) return refuse(200)
        const token = await getSecret(TOKEN_SECRET)
        if (typeof token !== 'string' || !VERIFICATION_TOKEN.test(token)) return refuse(403)
        if (payload.type === 'url_verification') {
          if (!equal(payload.token ?? '', token) || typeof payload.challenge !== 'string' || !CHALLENGE.test(payload.challenge)) return refuse(403)
          return reply(200, JSON.stringify({ challenge: payload.challenge }), 'application/json')
        }
        if (!equal(payload.header?.token ?? '', token)) {
          lastError = 'a callback with a wrong verification token was refused'
          return refuse(403)
        }
        const appId = await getSecret(APP_ID_SECRET)
        const eventId = payload.header?.event_id
        if (typeof eventId !== 'string' || !EVENT_ID.test(eventId) || !remember(`e:${eventId}`)) return refuse(200) // a replay
        const raw = normaliseEvent(payload, { appId: typeof appId === 'string' ? appId : undefined, now: t })
        if (!raw || !remember(`m:${raw.providerMessageId}`)) return refuse(200)
        lastInboundAt = t
        lastError = undefined
        // Feishu retries a slow callback; a chat turn can take longer, so do not hold the request.
        Promise.resolve(sink(raw)).catch((err) => log?.error?.('[jarvis] feishu: message not handled:', redact(err?.message ?? err)))
        return refuse(200)
      } catch (err) {
        lastError = redact(err?.message ?? String(err))
        log?.warn?.('[jarvis] feishu callback:', lastError)
        return refuse(500)
      }
    },

    /** Send one reply to a one-to-one chat, split at the limit. `out.threadId` is the chat id. */
    async send(out) {
      if (!running) throw new Error('feishu: stopped')
      const chat = String(out?.threadId ?? '')
      if (!CHAT_ID.test(chat)) throw new Error('feishu: replies go to a one-to-one chat only')
      const parts = splitReply(out.text, { max: MAX_MESSAGE_CHARS, parts: MAX_PARTS })
      queued += 1
      try {
        await takeFromCap(parts.length)
        const ids = []
        for (const part of parts) {
          if (!running) throw new Error('feishu: stopped')
          const r = await authed('POST', 'im/v1/messages?receive_id_type=chat_id', {
            receive_id: chat,
            msg_type: 'text',
            content: JSON.stringify({ text: escapeText(part) }),
          })
          ids.push(String(r?.data?.message_id ?? ''))
        }
        return { ok: true, parts: parts.length, providerMessageIds: ids }
      } finally {
        queued -= 1
      }
    },

    async sendApproval() {
      throw new Error('feishu: approvals are not offered over Feishu')
    },

    async ackCallback() {},

    /** The Settings "test" button: app id and secret good, bot enabled. Names only. */
    async check() {
      const r = await authed('GET', 'bot/v3/info')
      return { ok: true, username: typeof r?.bot?.app_name === 'string' ? r.bot.app_name.slice(0, 64) : undefined }
    },

    health() {
      const today = new Date(now()).toISOString().slice(0, 10) === sentDay
      return { ok: running && !lastError, running, connected: running, lastPollAt: lastInboundAt, lastError, queued, sentToday: today ? sentCount : 0 }
    },
  }
}
