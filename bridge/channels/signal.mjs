/**
 * The Signal channel adapter, over a signal-cli REST API the owner runs on
 * their own machine (task C54; plan 20, spec §3). It translates and nothing
 * else: authorisation, limits, freeze, the reply filter and audit live in
 * `index.mjs`.
 *
 * - Inbound is polling: an outbound `GET /v1/receive/{number}` to the REST API,
 *   so the bridge has no public endpoint. The REST API must run in `normal` or
 *   `native` mode (in `json-rpc` mode that endpoint is a WebSocket instead and
 *   the poll fails with a plain message in `health()`).
 * - JARVIS never registers, links or verifies a number: the owner does that in
 *   signal-cli. This adapter only reads and sends through an account that is
 *   already there, and refuses to start for a number the API does not list.
 * - The API address must be this computer or a private network address (a
 *   container name, `localhost`, a `.local` name or a private IP). The REST
 *   API has no login of its own, so a public address is refused, and no
 *   redirect is followed.
 * - Only a one-to-one text message from a sender whose number is shown is
 *   handled. Groups, the account's own sync messages, receipts, typing
 *   notices, stories and messages older than 15 minutes are dropped; replays
 *   are dropped by sender and timestamp. Attachments are described, never
 *   fetched. Voice notes are recognised, not transcribed.
 * - Outbound is `POST /v2/send` to the one number the pipeline replies to,
 *   plain text, with a daily cap (a Settings value, default 100).
 * - The number and the API address are read through `getSecret` for each use,
 *   never kept on the object, and are redacted from every error, log line and
 *   `health()` field, along with other phone numbers.
 * - Signal is end-to-end encrypted, but the REST API container holds the
 *   decrypted messages on this machine. The sender is identified by their
 *   Signal number, which cannot be faked the way SMS or email can. Approvals
 *   and private answers are still not offered in this first slice.
 *
 * Facts used (signal-cli-rest-api by bbernhard; the Swagger reference was not
 * reachable from the build environment, so these are *verify* in the live
 * check C55):
 *   - `GET /v1/receive/{number}?timeout=N&max_messages=N&ignore_attachments=true&ignore_stories=true`
 *     → a JSON array of `{ envelope: { source, sourceNumber, sourceUuid,
 *     timestamp, dataMessage?: { message, timestamp, groupInfo?, attachments? } },
 *     account }`.
 *   - `POST /v2/send` with `{ message, number, recipients: [number], text_mode }`
 *     → 201 `{ timestamp }`.
 *   - `GET /v1/accounts` → a JSON array of registered numbers.
 */
import { splitReply } from './telegram.mjs'

export const NUMBER_SECRET = 'SIGNAL_NUMBER'
export const URL_SECRET = 'SIGNAL_API_URL'
export const CAP_SETTING = 'JARVIS_SIGNAL_DAILY_CAP'
export const DEFAULT_DAILY_CAP = 100
export const MAX_MESSAGE_CHARS = 1500
export const MAX_PARTS = 3
export const MAX_INBOUND_CHARS = 16_000
/** Messages older than this (queued while we were off) are not answered. */
export const MAX_AGE_MS = 15 * 60 * 1000
export const POLL_TIMEOUT_SECONDS = 5
export const POLL_GAP_MS = 1000
export const MAX_BACKOFF_MS = 60_000
const SEEN_LIMIT = 500
const MAX_ENVELOPES = 50
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

/** International format: a plus, then 7 to 15 digits. */
export const E164 = /^\+[1-9]\d{6,14}$/
const NUMBER_ANYWHERE = /\+?\d{7,15}/g
const LONG_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g

const abortError = () => Object.assign(new Error('stopped'), { name: 'AbortError' })

/** Remove secrets, secret-shaped strings, phone numbers and the API address from text. */
export function redact(value, ...secrets) {
  let s = String(value ?? '')
  for (const t of secrets) if (t) s = s.split(t).join('[redacted]')
  return s.replace(LONG_TOKEN, '[redacted]').replace(NUMBER_ANYWHERE, '[number]')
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

/** `localhost`, loopback, a private-range IP, a `.local`/`.internal` name, or a single-label name (a container). */
export function isPrivateHost(hostname) {
  const h = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  if (!h) return false
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h === 'host.docker.internal') return true
  if (h === '::1' || /^f[cd][0-9a-f]{2}:/.test(h) || /^fe80:/.test(h)) return true
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])]
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  }
  // A single-label name resolves only on the local network (a docker-compose service name).
  return !h.includes('.') && !h.includes(':')
}

/** The API base address, or null when it is not an http(s) address on this computer or a private network. */
export function parseApiUrl(value) {
  if (typeof value !== 'string' || value.length > 300) return null
  let u
  try {
    u = new URL(value.trim())
  } catch {
    return null
  }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return null
  if (!isPrivateHost(u.hostname)) return null
  return u.origin
}

/**
 * Every one-to-one text (or attachment-only) message in one receive answer, as
 * RawInbound objects. Everything else is skipped.
 */
export function normaliseInbound(payload, { account, now = Date.now() } = {}) {
  const out = []
  if (!Array.isArray(payload)) return out
  for (const item of payload.slice(0, MAX_ENVELOPES)) {
    const env = item?.envelope
    const data = env?.dataMessage
    if (!env || !data || typeof data !== 'object') continue // receipts, typing, sync, calls
    const from = [env.sourceNumber, env.source].find((v) => typeof v === 'string' && E164.test(v))
    if (!from || from === account) continue
    if (data.groupInfo || data.groupV2) continue
    if (data.remoteDelete || data.reaction || data.storyContext) continue
    const ts = Number(data.timestamp ?? env.timestamp)
    if (!Number.isFinite(ts) || ts <= 0 || now - ts > MAX_AGE_MS || ts - now > MAX_AGE_MS) continue
    const raw = { channel: 'signal', senderId: from, threadId: from, providerMessageId: `${from}:${ts}`, receivedAt: ts }
    const body = clip(data.message)
    if (body) raw.text = body
    if (Array.isArray(data.attachments) && data.attachments.length) {
      raw.attachments = data.attachments.slice(0, 5).map((a) => {
        const mime = typeof a?.contentType === 'string' ? a.contentType.slice(0, 100) : undefined
        const kind = mime?.startsWith('audio/') ? 'audio' : mime?.startsWith('image/') ? 'image' : 'file'
        return { kind, bytes: null, mime, refused: 'not-downloaded' }
      })
    }
    if (!raw.text && !raw.attachments) continue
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
  if (typeof getSecret !== 'function') throw new Error('signal: getSecret is required')

  let running = false
  let controller = null
  let loop = null
  let lastError
  let lastPollAt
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

  async function settings() {
    const number = await getSecret(NUMBER_SECRET)
    const base = parseApiUrl(await getSecret(URL_SECRET))
    if (typeof number !== 'string' || !E164.test(number)) throw new Error('Signal number is not set')
    if (!base) throw new Error('Signal API address must be on this computer or your home network')
    return { number, base }
  }

  /** One REST call. Errors are redacted (number and address) before they leave this function. */
  async function call(method, path, json, { timeoutMs = 20_000 } = {}) {
    let cfg
    try {
      cfg = await settings()
      const timeout = AbortSignal.timeout(timeoutMs)
      const res = await doFetch(`${cfg.base}${path.replace('{number}', encodeURIComponent(cfg.number))}`, {
        method,
        headers: { accept: 'application/json', ...(json ? { 'content-type': 'application/json' } : {}) },
        body: json ? JSON.stringify(json) : undefined,
        redirect: 'error',
        signal: controller ? AbortSignal.any([controller.signal, timeout]) : timeout,
      })
      if (res.url && new URL(res.url).origin !== cfg.base) throw new Error('signal: answer came from another address')
      const text = await res.text()
      if (text.length > MAX_RESPONSE_BYTES) throw new Error('signal: answer too large')
      let body = null
      try {
        body = text ? JSON.parse(text) : null
      } catch {
        body = null
      }
      if (!res.ok) {
        const err = new Error(`signal ${method} failed: ${res.status}`)
        err.status = res.status
        throw err
      }
      return body ?? {}
    } catch (err) {
      if (err?.name === 'AbortError' && controller?.signal.aborted) throw abortError()
      const safe = new Error(redact(err?.message ?? String(err), cfg?.number, cfg?.base))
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
      throw new Error('signal: daily message cap reached')
    }
    sentCount += parts
  }

  async function pollOnce(sink) {
    const { number } = await settings()
    const query = new URLSearchParams({ timeout: String(POLL_TIMEOUT_SECONDS), max_messages: '20', ignore_attachments: 'true', ignore_stories: 'true' })
    const payload = await call('GET', `/v1/receive/{number}?${query}`, undefined, { timeoutMs: (POLL_TIMEOUT_SECONDS + 15) * 1000 })
    lastPollAt = now()
    lastError = undefined
    for (const raw of normaliseInbound(payload, { account: number, now: now() })) {
      if (!remember(raw.providerMessageId)) continue // a replay
      // A chat turn can take a while; do not hold the poll.
      Promise.resolve(sink(raw)).catch((err) => log?.error?.('[jarvis] signal: message not handled:', redact(err?.message ?? err)))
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
        lastError = err?.status === 400 ? 'the Signal API refused the receive call (run it in normal or native mode)' : redact(err?.message ?? String(err))
        log?.warn?.('[jarvis] signal poll:', lastError)
        try {
          await sleep(Math.min(MAX_BACKOFF_MS, 2000 * 2 ** Math.min(failures - 1, 5)), controller?.signal)
        } catch {
          return
        }
      }
    }
  }

  return {
    id: 'signal',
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
        assurance: 'low', // first slice: no approvals or chat freeze over Signal
        endToEnd: true,
        noPrivate: true,
        inbound: 'poll',
      }
    },

    /** Start polling; `sink(raw)` is called once per message. */
    async start(handler) {
      if (running) return
      if (typeof handler !== 'function') throw new Error('signal: start needs a sink')
      running = true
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

    /** Send one reply to the sender, split at the limit. `out.threadId` is their number; nothing else is a valid recipient. */
    async send(out) {
      if (!running) throw new Error('signal: stopped')
      const to = String(out?.threadId ?? '')
      if (!E164.test(to)) throw new Error('signal: replies go to a phone number only')
      const { number } = await settings()
      const parts = splitReply(out.text, { max: MAX_MESSAGE_CHARS, parts: MAX_PARTS })
      queued += 1
      try {
        await takeFromCap(parts.length)
        const timestamps = []
        for (const part of parts) {
          if (!running) throw new Error('signal: stopped')
          const r = await call('POST', '/v2/send', { message: part, number, recipients: [to], text_mode: 'normal' })
          timestamps.push(String(r?.timestamp ?? ''))
        }
        return { ok: true, parts: parts.length, providerMessageIds: timestamps }
      } finally {
        queued -= 1
      }
    },

    /** Approval cards over Signal are refused in this slice (spec §5.4). */
    async sendApproval() {
      throw new Error('signal: approvals are not offered over Signal')
    },

    async ackCallback() {},

    /** The Settings "test" button: the API answers and lists our number. Never registers anything. */
    async check() {
      const { number } = await settings()
      const accounts = await call('GET', '/v1/accounts')
      if (!Array.isArray(accounts) || !accounts.includes(number)) throw new Error('that number is not registered in your Signal API')
      return { ok: true, username: `…${number.slice(-4)}` }
    },

    health() {
      const today = new Date(now()).toISOString().slice(0, 10) === sentDay
      return { ok: running && !lastError, running, connected: running && !lastError, lastPollAt, lastError, queued, sentToday: today ? sentCount : 0 }
    },
  }
}
