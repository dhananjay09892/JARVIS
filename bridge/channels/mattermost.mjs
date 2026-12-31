/**
 * The Mattermost channel adapter, for a bot account on the owner's own server
 * (task C62; plan 20, spec §3). It translates and nothing else: authorisation,
 * limits, freeze, the reply filter and audit live in `index.mjs`.
 *
 * - Inbound is the server's WebSocket, opened from here, so the bridge has no
 *   public endpoint. Messages sent while the socket is down are not fetched
 *   later.
 * - Only a direct message (`channel_type` "D": the bot and one other person) is
 *   handled. Channels and group messages, system posts, posts from bots,
 *   webhooks, plugins, apps or remote servers (a webhook posts under its
 *   creator's user id), edits, the bot's own posts and posts older than 15
 *   minutes are dropped; replays are dropped by post id. Files are described,
 *   never downloaded.
 * - The token must belong to a bot account, never a person's own, so the
 *   socket carries only what is addressed to the bot.
 * - Outbound is `POST /api/v4/posts`, only to a direct channel this adapter has
 *   heard from, with a daily cap (a Settings value, default 100). Mattermost
 *   renders Markdown and previews links, so image, link, address and mention
 *   syntax is broken with a zero-width space: a reply can make neither the
 *   server nor a client fetch anything.
 * - The server address and the token are read through `getSecret` for each
 *   use, never kept on the object, and are redacted from every error, log line
 *   and `health()` field. The token goes only to that address (an
 *   `Authorization` header, and the socket's authentication message); no
 *   redirect is followed. The address must be https (plain http only on this
 *   computer or a private network).
 *
 * Facts used (read in the server source, github.com/mattermost/mattermost
 * `server/`, 2026-12-23; the docs sites were not reachable from the build
 * environment, so behaviour on a real server is checked in the live check):
 *   - `GET /api/v4/users/me` → `{ id, username, is_bot }`.
 *   - `wss://…/api/v4/websocket`; send `{ seq, action:
 *     'authentication_challenge', data: { token } }`. A bad token closes the
 *     socket; a good one is followed by a `hello` event. `{ action: 'ping' }`
 *     is answered.
 *   - `posted` events: `{ event, data: { channel_type: 'O'|'P'|'D'|'G',
 *     sender_name, post: <JSON string> }, seq }`; a post has `id`, `user_id`,
 *     `channel_id`, `root_id`, `message`, `type` ('' for a person's message),
 *     `create_at` (ms), `file_ids`, `props`, `remote_id`.
 *   - `POST /api/v4/posts` with `{ channel_id, message, root_id?,
 *     pending_post_id }` → the post; a repeated `pending_post_id` is not
 *     posted twice. A rate limit is 429 with `Retry-After` in seconds.
 */
import { randomUUID } from 'node:crypto'
import { splitReply } from './telegram.mjs'
import { isPrivateHost } from './signal.mjs'

export const URL_SECRET = 'MATTERMOST_URL'
export const TOKEN_SECRET = 'MATTERMOST_TOKEN'
export const CAP_SETTING = 'JARVIS_MATTERMOST_DAILY_CAP'
export const DEFAULT_DAILY_CAP = 100
/** The oldest server limit is 4,000 characters; leave room for the splitter's marker. */
export const MAX_MESSAGE_CHARS = 3800
export const MAX_PARTS = 3
export const MAX_INBOUND_CHARS = 16_000
/** Posts older than this are not answered. */
export const MAX_AGE_MS = 15 * 60 * 1000
export const HELLO_TIMEOUT_MS = 20_000
export const PING_INTERVAL_MS = 30_000
export const MAX_BACKOFF_MS = 60_000
const SEEN_LIMIT = 1000
const DM_LIMIT = 200
const MAX_FRAME_CHARS = 512 * 1024
const MAX_RESPONSE_BYTES = 1024 * 1024

/** Every Mattermost id is 26 lowercase letters and digits. */
export const ID = /^[a-z0-9]{26}$/
const IDS_ANYWHERE = /\b[a-z0-9]{26}\b/g
const LONG_TOKEN = /\b[A-Za-z0-9_.-]{32,}\b/g
const INTEGRATION_PROPS = ['from_bot', 'from_webhook', 'from_plugin', 'from_oauth_app']

const abortError = () => Object.assign(new Error('stopped'), { name: 'AbortError' })

/** Remove secrets, secret-shaped strings and Mattermost ids from text. */
export function redact(value, ...secrets) {
  let s = String(value ?? '')
  for (const t of secrets) if (t) s = s.split(t).join('[redacted]')
  return s.replace(IDS_ANYWHERE, '[id]').replace(LONG_TOKEN, '[redacted]')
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

/**
 * The server's base address (it may sit under a path), or null: https anywhere,
 * plain http only on this computer or a private network.
 */
export function parseServerUrl(value) {
  if (typeof value !== 'string' || value.length > 300) return null
  let u
  try {
    u = new URL(value.trim())
  } catch {
    return null
  }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return null
  if (u.protocol === 'http:' && !isPrivateHost(u.hostname)) return null
  return `${u.origin}${u.pathname.replace(/\/+$/, '')}`
}

/**
 * Plain-text safety for what we send: a zero-width space inside everything
 * Mattermost would turn into an image, a link (and so a preview) or a mention.
 */
export function escapeText(s) {
  return String(s ?? '')
    .replace(/!\[/g, '!\u200b[')
    .replace(/\]\(/g, ']\u200b(')
    .replace(/\]:/g, ']\u200b:')
    .replace(/:\/\//g, ':\u200b//')
    .replace(/\b(www)\./gi, '$1\u200b.')
    .replace(/@(?=\w)/g, '@\u200b')
}

/**
 * One `posted` event as a RawInbound (with the thread root, if any), or null
 * when it is not something to answer.
 * @returns {{ raw: object, rootId?: string } | null}
 */
export function normalisePosted(data, { self, now = Date.now() } = {}) {
  if (!data || typeof data !== 'object' || data.channel_type !== 'D' || typeof data.post !== 'string') return null
  let p
  try {
    p = JSON.parse(data.post)
  } catch {
    return null
  }
  if (!p || typeof p !== 'object') return null
  if (!ID.test(p.id ?? '') || !ID.test(p.user_id ?? '') || !ID.test(p.channel_id ?? '') || p.user_id === self) return null
  if ((p.type ?? '') !== '' || p.remote_id || p.delete_at || p.edit_at) return null
  if (INTEGRATION_PROPS.some((k) => p.props?.[k] !== undefined && String(p.props[k]) !== 'false')) return null
  const ts = Number(p.create_at)
  if (!Number.isFinite(ts) || ts <= 0 || now - ts > MAX_AGE_MS || ts - now > MAX_AGE_MS) return null
  const raw = { channel: 'mattermost', senderId: p.user_id, threadId: p.channel_id, providerMessageId: p.id, receivedAt: ts }
  const label = typeof data.sender_name === 'string' ? data.sender_name.replace(/^@/, '').slice(0, 64) : ''
  if (label) raw.senderLabel = label
  const text = clip(p.message)
  if (text) raw.text = text
  const files = Array.isArray(p.file_ids) ? p.file_ids.slice(0, 10) : []
  if (files.length) raw.attachments = files.map(() => ({ kind: 'file', bytes: null, refused: 'not-downloaded' }))
  if (!raw.text && !raw.attachments) return null
  return { raw, rootId: ID.test(p.root_id ?? '') ? p.root_id : undefined }
}

/**
 * @param {object} deps
 * @param {(name: string) => Promise<string|undefined>|string|undefined} deps.getSecret  vault / settings read
 * @param {typeof fetch} [deps.fetch]
 * @param {typeof WebSocket} [deps.WebSocket]
 * @param {() => number} [deps.now]
 * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [deps.sleep]
 * @param {number} [deps.pingMs]
 * @param {Console} [deps.log]
 */
export function createAdapter({
  getSecret,
  fetch: doFetch = globalThis.fetch,
  WebSocket: WS = globalThis.WebSocket,
  now = () => Date.now(),
  sleep = wait,
  pingMs = PING_INTERVAL_MS,
  log = console,
} = {}) {
  if (typeof getSecret !== 'function') throw new Error('mattermost: getSecret is required')

  let running = false
  let controller = null
  let loop = null
  let socket = null
  let connectedAt
  let lastError
  let queued = 0
  let sentDay = new Date(now()).toISOString().slice(0, 10)
  let sentCount = 0
  const seen = new Set()
  /** Direct channels heard from: the only places a reply may go. */
  const direct = new Set()
  /** post id → thread root, so a reply to a threaded message stays in its thread. */
  const roots = new Map()

  const remember = (key) => {
    if (seen.has(key)) return false
    seen.add(key)
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value)
    return true
  }

  async function settings() {
    const base = parseServerUrl(await getSecret(URL_SECRET))
    const token = await getSecret(TOKEN_SECRET)
    if (!base) throw new Error('Mattermost server must be an https address (http only on this computer or your home network)')
    if (typeof token !== 'string' || token.length < 8) throw new Error('Mattermost bot token is not set')
    return { base, token }
  }

  /** One REST call. Errors are redacted (token, address, ids) before they leave this function. */
  async function call(method, path, json) {
    let cfg
    try {
      cfg = await settings()
      const timeout = AbortSignal.timeout(20_000)
      const res = await doFetch(`${cfg.base}/api/v4${path}`, {
        method,
        headers: { accept: 'application/json', authorization: `Bearer ${cfg.token}`, ...(json ? { 'content-type': 'application/json' } : {}) },
        body: json ? JSON.stringify(json) : undefined,
        redirect: 'error',
        signal: controller ? AbortSignal.any([controller.signal, timeout]) : timeout,
      })
      if (res.url && new URL(res.url).origin !== new URL(cfg.base).origin) throw new Error('mattermost: answer came from another address')
      const text = await res.text()
      if (text.length > MAX_RESPONSE_BYTES) throw new Error('mattermost: answer too large')
      let body = null
      try {
        body = text ? JSON.parse(text) : null
      } catch {
        body = null
      }
      if (!res.ok) {
        const err = new Error(`mattermost ${method} failed: ${res.status}${typeof body?.id === 'string' ? ` ${body.id.slice(0, 80)}` : ''}`)
        err.status = res.status
        const ra = Number(res.headers?.get?.('retry-after') ?? res.headers?.get?.('x-ratelimit-reset'))
        err.retryAfterMs = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, MAX_BACKOFF_MS) : undefined
        throw err
      }
      return body ?? {}
    } catch (err) {
      if (err?.name === 'AbortError' && controller?.signal.aborted) throw abortError()
      const safe = new Error(redact(err?.message ?? String(err), cfg?.token, cfg?.base))
      safe.status = err?.status
      safe.retryAfterMs = err?.retryAfterMs
      throw safe
    }
  }

  /** Who the token belongs to. A person's own account is refused. */
  async function whoami() {
    const r = await call('GET', '/users/me')
    if (!ID.test(r.id ?? '') || typeof r.username !== 'string') throw new Error('mattermost: the server did not say who this token belongs to')
    if (r.is_bot !== true) throw new Error('mattermost: this token belongs to a person, not a bot account; make a bot account for JARVIS')
    return { id: r.id, username: r.username }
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
      throw new Error('mattermost: daily message cap reached')
    }
    sentCount += parts
  }

  function received(data, self, sink) {
    const n = normalisePosted(data, { self, now: now() })
    if (!n || !running) return
    if (!remember(n.raw.providerMessageId)) return // a replay
    direct.add(n.raw.threadId)
    if (direct.size > DM_LIMIT) direct.delete(direct.values().next().value)
    if (n.rootId) {
      roots.set(n.raw.providerMessageId, n.rootId)
      if (roots.size > DM_LIMIT) roots.delete(roots.keys().next().value)
    }
    // A chat turn can take a while; do not hold the socket.
    Promise.resolve(sink(n.raw)).catch((err) => log?.error?.('[jarvis] mattermost: message not handled:', redact(err?.message ?? err)))
  }

  /** Open one socket; resolves when it has closed, saying whether it ever authenticated. */
  async function session(sink) {
    const me = await whoami()
    const { base, token } = await settings()
    if (!running) return { ready: false }
    if (typeof WS !== 'function') throw new Error('mattermost: this Node has no WebSocket')
    const ws = new WS(`${base.replace(/^http/, 'ws')}/api/v4/websocket`)
    socket = ws
    return await new Promise((resolve) => {
      let ready = false
      let heard = true
      let pinger = null
      let seq = 1
      let finished = false
      /** `stop()` must not wait for a server that never completes the close. */
      const abort = () => drop()
      const sendJson = (obj) => {
        try {
          ws.send(JSON.stringify({ seq: seq++, ...obj }))
        } catch {}
      }
      const done = () => {
        if (finished) return
        finished = true
        controller?.signal.removeEventListener('abort', abort)
        clearTimeout(helloTimer)
        clearInterval(pinger)
        if (socket === ws) socket = null
        connectedAt = undefined
        resolve({ ready })
      }
      /** Give up on this socket without waiting for the other end to agree. */
      const drop = (why) => {
        if (why) lastError = why
        try {
          ws.close()
        } catch {}
        done()
      }
      const helloTimer = setTimeout(() => drop('Mattermost did not accept the connection (check the address and the bot token)'), HELLO_TIMEOUT_MS)
      ws.addEventListener('close', done)
      ws.addEventListener('error', (ev) => {
        lastError = redact(ev?.message || 'socket error', token, base)
      })
      ws.addEventListener('open', () => sendJson({ action: 'authentication_challenge', data: { token } }))
      ws.addEventListener('message', (ev) => {
        if (finished) return
        heard = true
        const text = typeof ev.data === 'string' ? ev.data : String(ev.data)
        if (text.length > MAX_FRAME_CHARS) return
        let msg
        try {
          msg = JSON.parse(text)
        } catch {
          return
        }
        if (msg?.event === 'hello' && !ready) {
          ready = true
          clearTimeout(helloTimer)
          connectedAt = now()
          lastError = undefined
          pinger = setInterval(() => {
            // Nothing at all since the last ping: a dead link.
            if (!heard) return drop('Mattermost stopped answering')
            heard = false
            sendJson({ action: 'ping' })
          }, pingMs)
          pinger.unref?.()
          return
        }
        // Nothing is read before the server has accepted the token.
        if (ready && msg?.event === 'posted') received(msg.data, me.id, sink)
      })
      controller?.signal.addEventListener('abort', abort, { once: true })
    })
  }

  async function run(sink) {
    let failures = 0
    while (running) {
      let retryAfterMs = 0
      try {
        const { ready } = await session(sink)
        if (!running) return
        failures = ready ? 0 : failures + 1
        if (!ready) lastError ??= 'Mattermost closed the connection before accepting the token'
      } catch (err) {
        if (!running || err?.name === 'AbortError') return
        failures += 1
        retryAfterMs = err?.retryAfterMs ?? 0
        lastError =
          err?.status === 401 ? 'the server refused the bot token (make a new one for the bot account)' : redact(err?.message ?? String(err))
        log?.warn?.('[jarvis] mattermost:', lastError)
      }
      try {
        await sleep(Math.max(retryAfterMs, Math.min(MAX_BACKOFF_MS, 1000 * 2 ** Math.min(failures, 6))), controller?.signal)
      } catch {
        return
      }
    }
  }

  async function post(json) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await call('POST', '/posts', json)
      } catch (err) {
        if (err?.status !== 429 || attempt >= 2) throw err
        await sleep(err.retryAfterMs ?? 1000, controller?.signal)
      }
    }
  }

  return {
    id: 'mattermost',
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
        assurance: 'low', // first slice: no approvals or chat freeze over Mattermost
        endToEnd: false, // the server and its admins can read direct messages
        noPrivate: true,
        inbound: 'socket',
      }
    },

    /** Open the socket; `sink(raw)` is called once per message. */
    async start(sink) {
      if (running) return
      if (typeof sink !== 'function') throw new Error('mattermost: start needs a sink')
      running = true
      controller = new AbortController()
      loop = run(sink)
    },

    /** Close the socket and stop sending. Resolves within a second (freeze). */
    async stop() {
      running = false
      controller?.abort()
      try {
        socket?.close(1000)
      } catch {}
      await Promise.race([loop, wait(1000)]).catch(() => {})
      loop = null
      socket = null
    },

    /** Send one reply, split at the limit. `out.threadId` is a direct channel this adapter has heard from; nothing else is a valid recipient. */
    async send(out) {
      if (!running) throw new Error('mattermost: stopped')
      const channel = String(out?.threadId ?? '')
      if (!direct.has(channel)) throw new Error('mattermost: replies go to a direct message only')
      const parts = splitReply(escapeText(out.text), { max: MAX_MESSAGE_CHARS, parts: MAX_PARTS })
      const rootId = roots.get(String(out.inReplyTo ?? ''))
      queued += 1
      try {
        await takeFromCap(parts.length)
        const ids = []
        for (const part of parts) {
          if (!running) throw new Error('mattermost: stopped')
          const r = await post({ channel_id: channel, message: part, pending_post_id: `jarvis-${randomUUID()}`, ...(rootId ? { root_id: rootId } : {}) })
          ids.push(String(r?.id ?? ''))
        }
        return { ok: true, parts: parts.length, providerMessageIds: ids }
      } finally {
        queued -= 1
      }
    },

    /** Approval cards over Mattermost are refused in this slice (spec §5.4). */
    async sendApproval() {
      throw new Error('mattermost: approvals are not offered over Mattermost')
    },

    async ackCallback() {},

    /** The Settings "test" button: the server accepts the token and says whose it is. Changes nothing. */
    async check() {
      const { username } = await whoami()
      return { ok: true, username: `@${username.slice(0, 40)}` }
    },

    health() {
      const today = new Date(now()).toISOString().slice(0, 10) === sentDay
      const connected = running && connectedAt !== undefined
      return { ok: connected && !lastError, running, connected, connectedAt, lastError, queued, sentToday: today ? sentCount : 0 }
    },
  }
}
