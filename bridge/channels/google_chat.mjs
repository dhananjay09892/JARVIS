/**
 * The Google Chat channel adapter (task C59; plan 20, spec §3). It translates
 * and nothing else: authorisation, limits, freeze, the reply filter and audit
 * live in `index.mjs`.
 *
 * - Inbound is a Chat app with an HTTP endpoint. The bridge has no public
 *   address, so the owner points the app's endpoint at a relay or tunnel they
 *   chose; whatever receives the request hands it to `receive()` (service.mjs →
 *   `/inbound/google_chat`). Nothing is listened on here.
 * - Every POST must carry `Authorization: Bearer <JWT>` that Google signed
 *   (RS256, key looked up by `kid` in Chat's published certificates), issued by
 *   `chat@system.gserviceaccount.com`, for audience = the owner's Cloud project
 *   number, and not expired. That is checked before the JSON is parsed. A bad
 *   request is refused and says nothing about why.
 * - Only direct messages from a real person (`sender.type: HUMAN`) with a
 *   plain `MESSAGE` event are answered. Spaces, rooms, bots, "added to space"
 *   and other events are dropped; attachments are described, never fetched
 *   (spec D3, F3). Replays are dropped by message name.
 * - The endpoint always answers `{}` to an accepted event: the reply is sent
 *   later through the REST API, so a slow turn never holds the request.
 * - Outbound is `spaces/{space}/messages` with an app access token (the
 *   service-account key signs a JWT-bearer grant for the `chat.bot` scope; the
 *   token is cached until just before it expires), plain text only, to a
 *   direct-message space. `<` is replaced so reply text cannot become a
 *   mention or a link (spec I6). A daily send cap bounds cost.
 * - The key is read through `getSecret` for each use, never kept on the
 *   object, and is redacted from every error, log line and `health()` field.
 *   It talks only to oauth2.googleapis.com, chat.googleapis.com and
 *   www.googleapis.com, and follows no redirect. The key file's own
 *   `token_uri` is ignored.
 * - Google Chat text is medium assurance and never carries private answers
 *   (Google holds the messages). No approvals over chat.
 *
 * Facts used, *verify* in the live check (developers.google.com was not
 * reachable from the build environment; these are from memory):
 *   - inbound token: `Authorization: Bearer` JWT, `iss` =
 *     chat@system.gserviceaccount.com, `aud` = project number, certificates at
 *     https://www.googleapis.com/service_accounts/v1/metadata/x509/chat@system.gserviceaccount.com
 *     (a JSON map of kid → PEM certificate). This is the classic "Chat app"
 *     format; an app set up as a Workspace add-on posts a different shape
 *     and is not handled here.
 *   - classic event: `{ type: 'MESSAGE', eventTime, message: { name, sender:
 *     { name: 'users/…', type: 'HUMAN' }, text, argumentText, createTime,
 *     space: { name: 'spaces/…', type: 'DM', singleUserBotDm } }, space, user }`.
 *   - token: POST https://oauth2.googleapis.com/token, form
 *     `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=<JWT>`
 *     with the JWT `{ iss: client_email, scope: https://www.googleapis.com/auth/chat.bot,
 *     aud: https://oauth2.googleapis.com/token, iat, exp }` → `{ access_token, expires_in }`.
 *   - send: POST https://chat.googleapis.com/v1/spaces/{space}/messages,
 *     Bearer token, `{ text }` → `{ name }`. HTTP 429 and 5xx are retried.
 */
import { X509Certificate, createPublicKey, createSign, createVerify, timingSafeEqual } from 'node:crypto'
import { splitReply } from './telegram.mjs'

export const CHAT_ISSUER = 'chat@system.gserviceaccount.com'
export const CERTS_URL = `https://www.googleapis.com/service_accounts/v1/metadata/x509/${CHAT_ISSUER}`
export const TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const API_BASE = 'https://chat.googleapis.com/v1/'
export const SCOPE = 'https://www.googleapis.com/auth/chat.bot'
export const HOSTS = Object.freeze(['oauth2.googleapis.com', 'chat.googleapis.com', 'www.googleapis.com'])
export const KEY_SECRET = 'GOOGLE_CHAT_SERVICE_ACCOUNT'
export const PROJECT_SECRET = 'GOOGLE_CHAT_PROJECT_NUMBER'
export const CAP_SETTING = 'JARVIS_GOOGLE_CHAT_DAILY_CAP'
export const DEFAULT_DAILY_CAP = 100
export const MAX_MESSAGE_CHARS = 3000
export const MAX_PARTS = 3
export const MAX_INBOUND_CHARS = 16_000
export const MAX_WEBHOOK_BYTES = 256 * 1024
/** Clock slack allowed on a token's `exp` / `iat`, and how old a message may be. */
export const LEEWAY_MS = 60 * 1000
export const MAX_AGE_MS = 5 * 60 * 1000
const CERT_TTL_MS = 60 * 60 * 1000
const SEEN_LIMIT = 500

export const PROJECT_NUMBER = /^\d{4,20}$/
const CLIENT_EMAIL = /^[a-z0-9][a-z0-9-]{4,60}@[a-z0-9-]{4,40}\.iam\.gserviceaccount\.com$/
const SPACE_NAME = /^spaces\/[A-Za-z0-9_-]{4,80}$/
const USER_NAME = /^users\/\d{4,30}$/
const MESSAGE_NAME = /^spaces\/[A-Za-z0-9_-]{4,80}\/messages\/[A-Za-z0-9._-]{4,120}$/
const KID = /^[A-Za-z0-9_-]{4,80}$/
const SECRET_ANYWHERE = /(?:ya29\.[A-Za-z0-9._-]{10,}|-----BEGIN [A-Z ]+-----[\s\S]*?(?:-----END [A-Z ]+-----|$)|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*|\busers\/\d{4,30}\b|[A-Za-z0-9_-]{40,})/g

const reply = (status, body = '', contentType = 'text/plain; charset=utf-8') => ({ status, contentType, body })
const refuse = (status) => reply(status)
const ack = () => reply(200, '{}', 'application/json')
const abortError = () => Object.assign(new Error('stopped'), { name: 'AbortError' })
const b64url = (buf) => Buffer.from(buf).toString('base64url')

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

/** Escape text for a Chat message so it cannot make a mention or a link. */
export const escapeText = (s) => String(s ?? '').replace(/</g, '＜')

/** Parse the service-account key JSON. Returns `{ clientEmail, privateKey }` or null. */
export function parseServiceAccount(text) {
  if (typeof text !== 'string' || text.length > 20_000) return null
  let k
  try {
    k = JSON.parse(text)
  } catch {
    return null
  }
  if (k?.type !== 'service_account' || typeof k.client_email !== 'string' || !CLIENT_EMAIL.test(k.client_email)) return null
  if (typeof k.private_key !== 'string' || !/^-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(k.private_key.trim())) return null
  return { clientEmail: k.client_email, privateKey: k.private_key }
}

/** An RS256 JWT. */
export function signJwt(claims, privateKey, kid) {
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(kid ? { kid } : {}) }))
  const body = b64url(JSON.stringify(claims))
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(privateKey)
  return `${head}.${body}.${b64url(sig)}`
}

/** The public key out of a certificate or key PEM. Null when it is neither. */
function publicKeyOf(pem) {
  try {
    return createPublicKey(typeof pem === 'string' && pem.includes('BEGIN CERTIFICATE') ? new X509Certificate(pem).publicKey : pem)
  } catch {
    return null
  }
}

/**
 * Check a token Google Chat sent. `certs` is the kid → PEM map. Returns true
 * only for a well-formed RS256 token signed by one of those keys, with the
 * right issuer and audience, and in date.
 */
export function verifyChatToken(token, { certs, projectNumber, nowMs = Date.now() }) {
  if (typeof token !== 'string' || token.length > 4000 || !certs || !PROJECT_NUMBER.test(String(projectNumber ?? ''))) return false
  const parts = token.split('.')
  if (parts.length !== 3) return false
  let head
  let claims
  try {
    head = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    return false
  }
  if (head?.alg !== 'RS256' || typeof head.kid !== 'string' || !KID.test(head.kid)) return false
  const pem = Object.hasOwn(certs, head.kid) ? certs[head.kid] : undefined
  const key = publicKeyOf(pem)
  if (!key) return false
  let good = false
  try {
    good = createVerify('RSA-SHA256').update(`${parts[0]}.${parts[1]}`).verify(key, Buffer.from(parts[2], 'base64url'))
  } catch {
    return false
  }
  if (!good) return false
  if (claims?.iss !== CHAT_ISSUER || !equal(String(claims.aud ?? ''), String(projectNumber))) return false
  const exp = Number(claims.exp) * 1000
  const iat = Number(claims.iat) * 1000
  if (!Number.isFinite(exp) || exp + LEEWAY_MS < nowMs) return false
  if (Number.isFinite(iat) && iat - LEEWAY_MS > nowMs) return false
  return true
}

/**
 * Turn one Chat event into a RawInbound, or null when it is not something
 * JARVIS listens to. Raw Chat objects never leave here.
 */
export function normaliseEvent(event, { now = Date.now() } = {}) {
  if (event?.type !== 'MESSAGE') return null
  const m = event.message
  if (!m || typeof m !== 'object') return null
  if (m.sender?.type !== 'HUMAN') return null // F3: never bots
  const space = m.space ?? event.space
  if (!(space?.type === 'DM' || space?.spaceType === 'DIRECT_MESSAGE' || space?.singleUserBotDm === true)) return null // D3: direct messages only
  if (space.type === 'ROOM' || space.spaceType === 'SPACE' || space.spaceType === 'GROUP_CHAT') return null
  const senderId = m.sender.name
  if (typeof senderId !== 'string' || !USER_NAME.test(senderId)) return null
  if (typeof space.name !== 'string' || !SPACE_NAME.test(space.name)) return null
  if (typeof m.name !== 'string' || !MESSAGE_NAME.test(m.name) || !m.name.startsWith(`${space.name}/`)) return null
  const ts = Date.parse(m.createTime ?? event.eventTime ?? '')
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_AGE_MS) return null
  const raw = { channel: 'google_chat', senderId, threadId: space.name, providerMessageId: m.name, receivedAt: ts }
  const body = clip(typeof m.argumentText === 'string' && m.argumentText.trim() ? m.argumentText.trim() : m.text?.trim())
  if (body) raw.text = body
  const files = Array.isArray(m.attachment) ? m.attachment : Array.isArray(m.attachments) ? m.attachments : []
  if (files.length) {
    raw.attachments = files.slice(0, 5).map((a) => ({
      kind: /^image\//.test(a?.contentType ?? '') ? 'image' : /^audio\//.test(a?.contentType ?? '') ? 'audio' : 'file',
      bytes: null,
      refused: 'not-downloaded',
    }))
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
  if (typeof getSecret !== 'function') throw new Error('google_chat: getSecret is required')

  let running = false
  let sink = null
  let controller = null
  let lastError
  let lastInboundAt
  let queued = 0
  let sentDay = new Date(now()).toISOString().slice(0, 10)
  let sentCount = 0
  let cached = null // { token, until }
  let certCache = null // { certs, until }
  const seen = new Set()

  const remember = (key) => {
    if (seen.has(key)) return false
    seen.add(key)
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value)
    return true
  }

  /** One HTTPS call to a fixed Google host. Errors are redacted before they leave. */
  async function call(method, url, { token, form, json, timeoutMs = 15_000, secrets = [] } = {}) {
    const u = new URL(url)
    if (u.protocol !== 'https:' || !HOSTS.includes(u.host)) throw new Error('google_chat: refused to call an unexpected host')
    try {
      const timeout = AbortSignal.timeout(timeoutMs)
      const res = await doFetch(url, {
        method,
        headers: {
          accept: 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(json ? { 'content-type': 'application/json; charset=utf-8' } : {}),
          ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        },
        body: json ? JSON.stringify(json) : form ? new URLSearchParams(form).toString() : undefined,
        redirect: 'error',
        signal: controller ? AbortSignal.any([controller.signal, timeout]) : timeout,
      })
      if (res.url && new URL(res.url).host !== u.host) throw new Error('google_chat: answer came from another host')
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        const err = new Error(`google_chat ${method} failed: ${res.status} ${body?.error?.status ?? (typeof body?.error === 'string' ? body.error : '')}`.trim())
        err.status = res.status
        const ra = Number(res.headers?.get?.('retry-after'))
        err.retryAfter = Number.isFinite(ra) && ra > 0 ? ra : undefined
        throw err
      }
      return { body: body ?? {}, headers: res.headers }
    } catch (err) {
      if (err?.name === 'AbortError' && controller?.signal.aborted) throw abortError()
      const safe = new Error(redact(err?.message ?? String(err), token, ...secrets))
      safe.status = err?.status
      safe.retryAfter = err?.retryAfter
      throw safe
    }
  }

  async function serviceAccount() {
    const key = parseServiceAccount(await getSecret(KEY_SECRET))
    if (!key) throw new Error('Google Chat service-account key is not set')
    return key
  }

  async function appToken(force = false) {
    if (!force && cached && cached.until > now()) return cached.token
    const key = await serviceAccount()
    const iat = Math.floor(now() / 1000)
    let assertion
    try {
      assertion = signJwt({ iss: key.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 }, key.privateKey)
    } catch {
      throw new Error('google_chat: the service-account key could not sign')
    }
    const { body } = await call('POST', TOKEN_URL, { form: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }, secrets: [assertion, key.privateKey] })
    if (typeof body.access_token !== 'string' || !body.access_token) throw new Error('google_chat: no access token in the answer')
    const ttl = Number.isFinite(body.expires_in) && body.expires_in > 120 ? body.expires_in : 600
    cached = { token: body.access_token, until: now() + (ttl - 60) * 1000 }
    return cached.token
  }

  /** An authenticated call that refreshes an expired token once and retries rate limits. */
  async function authed(method, url, json) {
    let token = await appToken()
    for (let attempt = 0; ; attempt++) {
      try {
        return (await call(method, url, { token, json })).body
      } catch (err) {
        if (err?.status === 401 && attempt === 0) {
          token = await appToken(true)
          continue
        }
        const retryable = err?.status === 429 || (err?.status >= 500 && err?.status < 600)
        if (!retryable || attempt >= 2) throw err
        await sleep(err.retryAfter ? err.retryAfter * 1000 : 500 * 2 ** attempt, controller?.signal)
      }
    }
  }

  /** Google's signing certificates, cached for an hour (and refetched once for an unknown kid). */
  async function certs(wantKid) {
    const t = now()
    const fresh = certCache && certCache.until > t
    if (fresh && (!wantKid || Object.hasOwn(certCache.certs, wantKid))) return certCache.certs
    // A key rotation: at most one refetch a minute, so a flood of junk tokens cannot make us hammer Google.
    if (certCache && certCache.fetchedAt + 60_000 > t) return certCache.certs
    const { body } = await call('GET', CERTS_URL)
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('google_chat: no certificates in the answer')
    const map = {}
    for (const [k, v] of Object.entries(body)) if (KID.test(k) && typeof v === 'string') map[k] = v
    certCache = { certs: map, until: t + CERT_TTL_MS, fetchedAt: t }
    return map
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
      throw new Error('google_chat: daily message cap reached')
    }
    sentCount += parts
  }

  return {
    id: 'google_chat',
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
        assurance: 'low', // first slice: no approvals or chat freeze over Google Chat
        endToEnd: false,
        noPrivate: true,
        inbound: 'webhook',
      }
    },

    async start(handler) {
      if (running) return
      if (typeof handler !== 'function') throw new Error('google_chat: start needs a sink')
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
     * One inbound request: `{ method, headers, body }` with the raw body.
     * Resolves to `{ status, contentType, body }`. Nothing about why a request
     * was refused goes back.
     */
    async receive({ method = 'POST', headers = {}, body = '' } = {}) {
      if (!running || !sink) return refuse(503)
      try {
        if (method !== 'POST') return refuse(405)
        if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_WEBHOOK_BYTES) return refuse(413)
        const project = await getSecret(PROJECT_SECRET)
        const auth = Array.isArray(headers.authorization) ? headers.authorization[0] : headers.authorization
        const token = typeof auth === 'string' && /^Bearer\s+\S+$/i.test(auth) ? auth.replace(/^Bearer\s+/i, '') : ''
        let kid
        try {
          kid = JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString('utf8'))?.kid
        } catch {
          kid = undefined
        }
        const t = now()
        let ok = false
        if (token && typeof project === 'string' && PROJECT_NUMBER.test(project)) {
          try {
            ok = verifyChatToken(token, { certs: await certs(kid), projectNumber: project, nowMs: t })
          } catch (err) {
            // The certificates could not be fetched: refuse, and say so in health (not to the caller).
            lastError = redact(err?.message ?? String(err))
            return refuse(403)
          }
        }
        if (!ok) {
          lastError = 'a request with a bad token was refused'
          return refuse(403)
        }
        // Signed by Google for our project. From here on nothing is an error for Google: acknowledge and move on.
        let event
        try {
          event = JSON.parse(body)
        } catch {
          return ack()
        }
        const raw = normaliseEvent(event, { now: t })
        if (!raw || !remember(raw.providerMessageId)) return ack() // not for us, or a replay
        lastInboundAt = t
        lastError = undefined
        // A chat turn can take longer than Google waits, so do not hold the request.
        Promise.resolve(sink(raw)).catch((err) => log?.error?.('[jarvis] google_chat: message not handled:', redact(err?.message ?? err)))
        return ack()
      } catch (err) {
        lastError = redact(err?.message ?? String(err))
        log?.warn?.('[jarvis] google_chat callback:', lastError)
        return refuse(500)
      }
    },

    /** Send one reply to a direct-message space, split at the limit. `out.threadId` is the space name. */
    async send(out) {
      if (!running) throw new Error('google_chat: stopped')
      const space = String(out?.threadId ?? '')
      if (!SPACE_NAME.test(space)) throw new Error('google_chat: replies go to a direct-message space only')
      const parts = splitReply(out.text, { max: MAX_MESSAGE_CHARS, parts: MAX_PARTS })
      queued += 1
      try {
        await takeFromCap(parts.length)
        const ids = []
        for (const part of parts) {
          if (!running) throw new Error('google_chat: stopped')
          const r = await authed('POST', `${API_BASE}${space}/messages`, { text: escapeText(part) })
          ids.push(String(r?.name ?? ''))
        }
        return { ok: true, parts: parts.length, providerMessageIds: ids }
      } finally {
        queued -= 1
      }
    },

    async sendApproval() {
      throw new Error('google_chat: approvals are not offered over Google Chat')
    },

    async ackCallback() {},

    /** The Settings "test" button: the key signs and Google accepts it. Names only. */
    async check() {
      const key = await serviceAccount()
      const project = await getSecret(PROJECT_SECRET)
      if (typeof project !== 'string' || !PROJECT_NUMBER.test(project)) throw new Error('Google Chat project number is not set')
      await appToken(true)
      return { ok: true, username: key.clientEmail.split('@')[0].slice(0, 64) }
    },

    health() {
      const today = new Date(now()).toISOString().slice(0, 10) === sentDay
      return { ok: running && !lastError, running, connected: running, lastPollAt: lastInboundAt, lastError, queued, sentToday: today ? sentCount : 0 }
    },
  }
}
