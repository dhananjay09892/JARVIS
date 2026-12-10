/**
 * The iMessage channel adapter, over a BlueBubbles server the owner runs on
 * their own Mac (task C56; plan 20, spec §3). It translates and nothing else:
 * authorisation, limits, freeze, the reply filter and audit live in
 * `index.mjs`.
 *
 * - Inbound is polling: an outbound `POST /api/v1/message/query` to the
 *   BlueBubbles server, so the bridge has no public endpoint. Each poll asks
 *   for messages newer than a cursor (with a one-minute overlap, de-duplicated
 *   by message id). Messages that already existed when JARVIS started are
 *   never answered.
 * - JARVIS does not run on the Mac and never touches Messages itself; it only
 *   uses the server's REST API with the server password.
 * - The server address must be this computer or a private network address
 *   (http or https), or any https address (many people reach the Mac through a
 *   tunnel). No login, query or fragment in the address; no redirect is
 *   followed. The password is sent as the `password` query parameter (the way
 *   BlueBubbles takes it), so it is redacted from every error and log line.
 * - Only a one-to-one iMessage text from a sender whose phone number or email
 *   is shown is handled. Group chats, plain SMS (the sender can be faked), our
 *   own messages, tapbacks, app stickers, system items and messages older than
 *   15 minutes are dropped. Attachments are described, never fetched; voice
 *   messages are recognised, not transcribed.
 * - Outbound is `POST /api/v1/message/text` with the AppleScript method (no
 *   Private API needed) to the one chat the pipeline replies to, plain text,
 *   with a daily cap (a Settings value, default 100).
 * - The address and password are read through `getSecret` for each use, never
 *   kept on the object.
 * - The sender is identified by an Apple ID handle, which is better than SMS
 *   but the server and Mac hold the decrypted messages, and iMessage has no
 *   buttons: approvals and private answers are not offered in this first slice.
 *
 * Facts used (BlueBubbles REST API; the docs site was not reachable from the
 * build environment, so these are *verify* in the live check):
 *   - `GET  /api/v1/ping?password=…` → `{ status: 200, message, data: 'pong' }`.
 *   - `POST /api/v1/message/query?password=…` with `{ limit, sort: 'ASC',
 *     after: <ms>, with: ['chat', 'handle'] }` → `{ status: 200, data: [message] }`,
 *     message = `{ guid, text, isFromMe, dateCreated (ms), handle: { address,
 *     service }, chats: [{ guid, style }], attachments, associatedMessageType,
 *     balloonBundleId, isAudioMessage }`. A one-to-one chat guid looks like
 *     `iMessage;-;+15550001111`, a group `iMessage;+;chat123…`.
 *   - `POST /api/v1/message/text?password=…` with `{ chatGuid, tempGuid, message,
 *     method: 'apple-script' }` → `{ status: 200, data: { guid, … } }`.
 */
import { randomUUID } from 'node:crypto'
import { splitReply } from './telegram.mjs'
import { isPrivateHost } from './signal.mjs'

export const URL_SECRET = 'BLUEBUBBLES_URL'
export const PASSWORD_SECRET = 'BLUEBUBBLES_PASSWORD'
export const CAP_SETTING = 'JARVIS_BLUEBUBBLES_DAILY_CAP'
export const DEFAULT_DAILY_CAP = 100
export const MAX_MESSAGE_CHARS = 1500
export const MAX_PARTS = 3
export const MAX_INBOUND_CHARS = 16_000
/** Messages older than this (queued while we were off) are not answered. */
export const MAX_AGE_MS = 15 * 60 * 1000
export const POLL_GAP_MS = 3000
export const OVERLAP_MS = 60 * 1000
export const MAX_BACKOFF_MS = 60_000
const SEEN_LIMIT = 500
const MAX_MESSAGES = 50
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

/** International phone number, or a plain email address. */
export const PHONE = /^\+[1-9]\d{6,14}$/
export const EMAIL = /^[^\s@/;]{1,64}@[^\s@/;]{1,190}\.[^\s@/;]{2,24}$/
/** A one-to-one iMessage chat: `iMessage;-;<address>`. */
export const DIRECT_CHAT = /^iMessage;-;(\+[1-9]\d{6,14}|[^\s@/;]{1,64}@[^\s@/;]{1,190}\.[^\s@/;]{2,24})$/
const OBJECT_REPLACEMENT = /[￼�]/g
const LONG_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g
const ADDRESS_ANYWHERE = /\+?\d{7,15}|[^\s@/;]{1,64}@[^\s@/;]{1,190}\.[A-Za-z]{2,24}/g

const abortError = () => Object.assign(new Error('stopped'), { name: 'AbortError' })

/** Remove secrets, secret-shaped strings, phone numbers, emails and the server address from text. */
export function redact(value, ...secrets) {
  let s = String(value ?? '')
  for (const t of secrets) if (t) s = s.split(t).join('[redacted]')
  return s.replace(LONG_TOKEN, '[redacted]').replace(ADDRESS_ANYWHERE, '[address]')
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

/** A phone number or email in its canonical form (emails lower-case), or null. */
export function normaliseAddress(value) {
  if (typeof value !== 'string') return null
  const v = value.trim()
  if (PHONE.test(v)) return v
  if (EMAIL.test(v)) return v.toLowerCase()
  return null
}

/** The server base address, or null when it is not an acceptable http(s) address. */
export function parseServerUrl(value) {
  if (typeof value !== 'string' || value.length > 300) return null
  let u
  try {
    u = new URL(value.trim())
  } catch {
    return null
  }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return null
  if (u.protocol === 'http:' && !isPrivateHost(u.hostname)) return null // a password over plain http only on a trusted network
  return u.origin
}

const clip = (s, n = MAX_INBOUND_CHARS) => (typeof s === 'string' && s ? s.slice(0, n) : undefined)

/**
 * Every one-to-one iMessage text (or attachment-only) message in one query
 * answer, as RawInbound objects. Everything else is skipped.
 */
export function normaliseInbound(payload, { now = Date.now() } = {}) {
  const out = []
  const list = Array.isArray(payload?.data) ? payload.data : []
  for (const m of list.slice(0, MAX_MESSAGES)) {
    if (!m || typeof m !== 'object' || typeof m.guid !== 'string' || m.guid.length > 100) continue
    if (m.isFromMe !== false) continue // our own, or unknown
    if (m.associatedMessageType || m.associatedMessageGuid) continue // tapbacks and reactions
    if (m.itemType || m.groupActionType || m.isSystemMessage || m.dateRetracted) continue
    const chat = m.chats?.length === 1 ? m.chats[0] : null
    if (!chat || typeof chat.guid !== 'string') continue
    const direct = DIRECT_CHAT.exec(chat.guid)
    if (!direct) continue // a group, or an SMS chat
    const from = normaliseAddress(m.handle?.address)
    if (!from || from !== normaliseAddress(direct[1])) continue // the sender must be the other party of this chat
    if (m.handle?.service && m.handle.service !== 'iMessage') continue
    const ts = Number(m.dateCreated)
    if (!Number.isFinite(ts) || ts <= 0 || now - ts > MAX_AGE_MS || ts - now > MAX_AGE_MS) continue
    const raw = { channel: 'bluebubbles', senderId: from, threadId: chat.guid, providerMessageId: m.guid, receivedAt: ts }
    const body = clip(typeof m.text === 'string' ? m.text.replace(OBJECT_REPLACEMENT, '').trim() : undefined)
    if (body) raw.text = body
    if (Array.isArray(m.attachments) && m.attachments.length) {
      raw.attachments = m.attachments.slice(0, 5).map((a) => {
        const mime = typeof a?.mimeType === 'string' ? a.mimeType.slice(0, 100) : undefined
        const kind = m.isAudioMessage || mime?.startsWith('audio/') ? 'audio' : mime?.startsWith('image/') ? 'image' : 'file'
        return { kind, bytes: null, mime, refused: 'not-downloaded' }
      })
    }
    if (!raw.text && !raw.attachments) continue // app stickers, link previews with no text
    out.push(raw)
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
  if (typeof getSecret !== 'function') throw new Error('bluebubbles: getSecret is required')

  let running = false
  let controller = null
  let loop = null
  let lastError
  let lastPollAt
  let queued = 0
  let cursor = 0
  let sentDay = new Date(now()).toISOString().slice(0, 10)
  let sentCount = 0
  const seen = new Set()

  const remember = (key) => {
    if (seen.has(key)) return false
    seen.add(key)
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value)
    return true
  }

  async function settings() {
    const base = parseServerUrl(await getSecret(URL_SECRET))
    const password = await getSecret(PASSWORD_SECRET)
    if (!base) throw new Error('BlueBubbles address must be http on your home network, or https')
    if (typeof password !== 'string' || password.length < 1 || password.length > 200) throw new Error('BlueBubbles password is not set')
    return { base, password }
  }

  /** One REST call. Errors are redacted (address and password) before they leave this function. */
  async function call(method, path, json, { timeoutMs = 20_000 } = {}) {
    let cfg
    try {
      cfg = await settings()
      const timeout = AbortSignal.timeout(timeoutMs)
      const res = await doFetch(`${cfg.base}${path}?password=${encodeURIComponent(cfg.password)}`, {
        method,
        headers: { accept: 'application/json', ...(json ? { 'content-type': 'application/json' } : {}) },
        body: json ? JSON.stringify(json) : undefined,
        redirect: 'error',
        signal: controller ? AbortSignal.any([controller.signal, timeout]) : timeout,
      })
      if (res.url && new URL(res.url).origin !== cfg.base) throw new Error('bluebubbles: answer came from another address')
      const text = await res.text()
      if (text.length > MAX_RESPONSE_BYTES) throw new Error('bluebubbles: answer too large')
      let body = null
      try {
        body = text ? JSON.parse(text) : null
      } catch {
        body = null
      }
      if (!res.ok || (body && typeof body.status === 'number' && body.status >= 400)) {
        const err = new Error(`bluebubbles ${method} failed: ${res.ok ? body.status : res.status}`)
        err.status = res.ok ? body.status : res.status
        throw err
      }
      return body ?? {}
    } catch (err) {
      if (err?.name === 'AbortError' && controller?.signal.aborted) throw abortError()
      const safe = new Error(redact(err?.message ?? String(err), cfg?.password, cfg?.base, encodeURIComponent(cfg?.password ?? '')))
      safe.status = err?.status
      throw safe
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
      throw new Error('bluebubbles: daily message cap reached')
    }
    sentCount += parts
  }

  async function pollOnce(sink) {
    const payload = await call('POST', '/api/v1/message/query', { limit: MAX_MESSAGES, sort: 'ASC', after: Math.max(0, cursor - OVERLAP_MS), with: ['chat', 'handle'] }, { timeoutMs: 30_000 })
    lastPollAt = now()
    lastError = undefined
    const list = Array.isArray(payload?.data) ? payload.data : []
    for (const m of list) {
      const t = Number(m?.dateCreated)
      if (Number.isFinite(t) && t > cursor && t - now() < MAX_AGE_MS) cursor = t
    }
    for (const raw of normaliseInbound(payload, { now: now() })) {
      if (!remember(raw.providerMessageId)) continue // a replay
      // A chat turn can take a while; do not hold the poll.
      Promise.resolve(sink(raw)).catch((err) => log?.error?.('[jarvis] bluebubbles: message not handled:', redact(err?.message ?? err)))
    }
  }

  async function run(sink) {
    let failures = 0
    while (running) {
      try {
        await pollOnce(sink)
        failures = 0
        await sleep(POLL_GAP_MS, controller?.signal)
      } catch (err) {
        if (!running || err?.name === 'AbortError') return
        failures += 1
        lastError = err?.status === 401 || err?.status === 403 ? 'the BlueBubbles server refused the password' : redact(err?.message ?? String(err))
        log?.warn?.('[jarvis] bluebubbles poll:', lastError)
        try {
          await sleep(Math.min(MAX_BACKOFF_MS, 2000 * 2 ** Math.min(failures - 1, 5)), controller?.signal)
        } catch {
          return
        }
      }
    }
  }

  return {
    id: 'bluebubbles',
    capabilities() {
      return {
        text: true,
        maxTextChars: MAX_MESSAGE_CHARS,
        markup: 'none',
        voiceIn: false, // recognised, not transcribed yet
        voiceOut: false,
        imagesIn: false,
        imagesOut: false,
        buttons: false,
        threads: false,
        assurance: 'low', // first slice: no approvals or chat freeze over iMessage
        endToEnd: false,
        noPrivate: true,
        inbound: 'poll',
      }
    },

    /** Start polling; `sink(raw)` is called once per message. Nothing older than now is answered. */
    async start(handler) {
      if (running) return
      if (typeof handler !== 'function') throw new Error('bluebubbles: start needs a sink')
      running = true
      cursor = now()
      controller = new AbortController()
      loop = run(handler)
    },

    /** Stop polling and sending. Resolves within a second (freeze). */
    async stop() {
      running = false
      controller?.abort()
      await Promise.race([loop, wait(1000)]).catch(() => {})
      loop = null
    },

    /** Send one reply to the sender's chat, split at the limit. `out.threadId` is their one-to-one chat id; nothing else is valid. */
    async send(out) {
      if (!running) throw new Error('bluebubbles: stopped')
      const chatGuid = String(out?.threadId ?? '')
      if (!DIRECT_CHAT.test(chatGuid)) throw new Error('bluebubbles: replies go to one-to-one iMessage chats only')
      const parts = splitReply(out.text, { max: MAX_MESSAGE_CHARS, parts: MAX_PARTS })
      queued += 1
      try {
        await takeFromCap(parts.length)
        const ids = []
        for (const part of parts) {
          if (!running) throw new Error('bluebubbles: stopped')
          const r = await call('POST', '/api/v1/message/text', { chatGuid, tempGuid: `jarvis-${randomUUID()}`, message: part, method: 'apple-script' })
          ids.push(String(r?.data?.guid ?? ''))
        }
        return { ok: true, parts: parts.length, providerMessageIds: ids }
      } finally {
        queued -= 1
      }
    },

    /** Approval cards over iMessage are refused in this slice (spec §5.4). */
    async sendApproval() {
      throw new Error('bluebubbles: approvals are not offered over iMessage')
    },

    async ackCallback() {},

    /** The Settings "test" button: the server answers the ping with our password. Sends nothing. */
    async check() {
      const r = await call('GET', '/api/v1/ping')
      if (r?.data !== 'pong' && r?.message !== 'Ping received!') throw new Error('that address did not answer like a BlueBubbles server')
      return { ok: true, username: 'BlueBubbles server' }
    },

    health() {
      const today = new Date(now()).toISOString().slice(0, 10) === sentDay
      return { ok: running && !lastError, running, connected: running && !lastError, lastPollAt, lastError, queued, sentToday: today ? sentCount : 0 }
    },
  }
}
