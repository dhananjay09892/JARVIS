/**
 * The Matrix channel adapter, over the Matrix client-server API with a bot
 * account the owner made on their own homeserver (task C61; plan 20, spec §3).
 * It translates and nothing else: authorisation, limits, freeze, the reply
 * filter and audit live in `index.mjs`.
 *
 * - Inbound is a sync loop: an outbound long-poll `GET /_matrix/client/v3/sync`,
 *   so the bridge has no public endpoint.
 * - Only a one-to-one room (the bot and one other person, both joined) is
 *   handled. Larger rooms, `m.notice` and `m.emote` messages (other bots),
 *   message edits, the bot's own messages and events older than 15 minutes are
 *   dropped; replays are dropped by event id. Media is described, never
 *   fetched. Voice notes are recognised, not transcribed.
 * - Invites: an invite to a direct room is accepted (at most 10 a day); any
 *   other invite is declined. Joining gives a stranger nothing: the
 *   allow-list in `index.mjs` still decides whether anyone gets an answer.
 * - End-to-end encrypted rooms are NOT supported (no key handling). An
 *   encrypted event is dropped and `health().notice` says so; the owner makes
 *   an unencrypted room for the bot.
 * - Outbound is `PUT /rooms/{room}/send/m.room.message/{txn}` with plain text,
 *   only to a room this adapter has seen as a one-to-one room, with a daily
 *   cap (a Settings value, default 100).
 * - The homeserver address and the access token are read through `getSecret`
 *   for each use, never kept on the object, and are redacted from every error,
 *   log line and `health()` field. The token is only ever sent in an
 *   `Authorization` header to that address; no redirect is followed. The
 *   address must be https (plain http only on this computer or a private
 *   network).
 *
 * Facts used (Matrix client-server API v1.x; spec.matrix.org was not
 * reachable from the build environment, so these are *verify* in the live
 * check):
 *   - `GET /_matrix/client/v3/account/whoami` → `{ user_id, device_id? }`.
 *   - `GET /_matrix/client/v3/sync?since&timeout&filter` → `{ next_batch,
 *     rooms: { join: { [roomId]: { summary: { 'm.joined_member_count',
 *     'm.invited_member_count' }, timeline: { events } } }, invite: { [roomId]:
 *     { invite_state: { events } } } } }`.
 *   - `PUT /_matrix/client/v3/rooms/{roomId}/send/m.room.message/{txnId}`
 *     with `{ msgtype: 'm.text', body }` → `{ event_id }`.
 *   - `POST /_matrix/client/v3/join/{roomId}` and `POST …/rooms/{roomId}/leave`.
 *   - Errors are `{ errcode, error, retry_after_ms? }`; a bad token is 401
 *     `M_UNKNOWN_TOKEN`, a rate limit 429 `M_LIMIT_EXCEEDED`.
 */
import { randomUUID } from 'node:crypto'
import { splitReply } from './telegram.mjs'
import { isPrivateHost } from './signal.mjs'

export const HOMESERVER_SECRET = 'MATRIX_HOMESERVER'
export const TOKEN_SECRET = 'MATRIX_ACCESS_TOKEN'
export const CAP_SETTING = 'JARVIS_MATRIX_DAILY_CAP'
export const DEFAULT_DAILY_CAP = 100
export const MAX_MESSAGE_CHARS = 3000
export const MAX_PARTS = 3
export const MAX_INBOUND_CHARS = 16_000
/** Messages older than this (queued while we were off) are not answered. */
export const MAX_AGE_MS = 15 * 60 * 1000
export const SYNC_TIMEOUT_MS = 20_000
export const SYNC_GAP_MS = 250
export const MAX_BACKOFF_MS = 60_000
export const MAX_JOINS_PER_DAY = 10
const SEEN_LIMIT = 1000
const MAX_EVENTS = 100
const MAX_DECLINES_PER_SYNC = 10
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024

/** `@localpart:server`, the server may carry a port. */
export const USER_ID = /^@[^\s:@]{1,255}:[^\s]{1,255}$/
/** `!opaque` (room version 12 has no server part) or `!opaque:server`. */
export const ROOM_ID = /^![^\s]{1,254}$/
const IDS_ANYWHERE = /[!@][^\s:@!]{1,255}:[^\s,;)"']{1,255}/g
const LONG_TOKEN = /\b[A-Za-z0-9_.-]{32,}\b/g

const abortError = () => Object.assign(new Error('stopped'), { name: 'AbortError' })

/** Remove secrets, secret-shaped strings, Matrix ids and the homeserver address from text. */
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

/** The homeserver origin, or null: https anywhere, plain http only on this computer or a private network. */
export function parseHomeserver(value) {
  if (typeof value !== 'string' || value.length > 300) return null
  let u
  try {
    u = new URL(value.trim())
  } catch {
    return null
  }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return null
  if (u.protocol === 'http:' && !isPrivateHost(u.hostname)) return null
  return u.origin
}

/** Reply fallbacks ("> <@a:b> quoted") that older clients put before the real text. */
function splitFallback(body) {
  const lines = body.split('\n')
  let i = 0
  while (i < lines.length && lines[i].startsWith('>')) i += 1
  if (i === 0 || i >= lines.length || lines[i].trim() !== '') return { text: body }
  const quoted = lines
    .slice(0, i)
    .map((l) => l.replace(/^>\s?/, ''))
    .join('\n')
  return { text: lines.slice(i + 1).join('\n'), quoted }
}

/**
 * One timeline event from a one-to-one room as a RawInbound, or null when it
 * is not something to answer.
 * @returns {{ raw?: object, encrypted?: boolean } | null}
 */
export function normaliseEvent(event, roomId, { self, now = Date.now() } = {}) {
  if (!event || typeof event !== 'object') return null
  if (event.type === 'm.room.encrypted') return { encrypted: true }
  if (event.type !== 'm.room.message') return null
  const sender = event.sender
  if (typeof sender !== 'string' || !USER_ID.test(sender) || sender === self) return null
  if (typeof event.event_id !== 'string' || !event.event_id || event.event_id.length > 300) return null
  const ts = Number(event.origin_server_ts)
  if (!Number.isFinite(ts) || ts <= 0 || now - ts > MAX_AGE_MS || ts - now > MAX_AGE_MS) return null
  const c = event.content
  if (!c || typeof c !== 'object') return null // a redacted event has no content
  const rel = c['m.relates_to']
  if (rel?.rel_type === 'm.replace' || c['m.new_content']) return null // an edit
  const raw = { channel: 'matrix', senderId: sender, threadId: roomId, providerMessageId: event.event_id, receivedAt: ts }
  if (c.msgtype === 'm.text') {
    let body = typeof c.body === 'string' ? c.body : ''
    if (rel?.['m.in_reply_to']) {
      const { text, quoted } = splitFallback(body)
      body = text
      const q = clip(quoted, 4000)
      if (q) raw.quoted = { text: q }
    }
    const text = clip(body)
    if (!text) return null
    raw.text = text
    return { raw }
  }
  if (['m.image', 'm.audio', 'm.video', 'm.file'].includes(c.msgtype)) {
    // The body of a media message is its file name: never passed on as text.
    const mime = typeof c.info?.mimetype === 'string' ? c.info.mimetype.slice(0, 100) : undefined
    const kind = c.msgtype === 'm.audio' ? 'audio' : c.msgtype === 'm.image' ? 'image' : 'file'
    raw.attachments = [{ kind, bytes: null, mime, refused: 'not-downloaded' }]
    return { raw }
  }
  return null // m.notice, m.emote, location, verification requests…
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
  if (typeof getSecret !== 'function') throw new Error('matrix: getSecret is required')

  let running = false
  let controller = null
  let loop = null
  let lastError
  let notice
  let lastPollAt
  let queued = 0
  let userId
  let since
  let sentDay = new Date(now()).toISOString().slice(0, 10)
  let sentCount = 0
  let joinDay = sentDay
  let joinCount = 0
  const seen = new Set()
  /** roomId → true while the room is a one-to-one room (two joined, nobody invited). */
  const direct = new Map()
  const counts = new Map()

  const remember = (key) => {
    if (seen.has(key)) return false
    seen.add(key)
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value)
    return true
  }

  async function settings() {
    const base = parseHomeserver(await getSecret(HOMESERVER_SECRET))
    const token = await getSecret(TOKEN_SECRET)
    if (!base) throw new Error('Matrix homeserver must be an https address (http only on this computer or your home network)')
    if (typeof token !== 'string' || token.length < 8) throw new Error('Matrix access token is not set')
    return { base, token }
  }

  /** One API call. Errors are redacted (token, address, ids) before they leave this function. */
  async function call(method, path, json, { timeoutMs = 20_000 } = {}) {
    let cfg
    try {
      cfg = await settings()
      const timeout = AbortSignal.timeout(timeoutMs)
      const res = await doFetch(`${cfg.base}/_matrix/client/v3${path}`, {
        method,
        headers: { accept: 'application/json', authorization: `Bearer ${cfg.token}`, ...(json ? { 'content-type': 'application/json' } : {}) },
        body: json ? JSON.stringify(json) : undefined,
        redirect: 'error',
        signal: controller ? AbortSignal.any([controller.signal, timeout]) : timeout,
      })
      if (res.url && new URL(res.url).origin !== cfg.base) throw new Error('matrix: answer came from another address')
      const text = await res.text()
      if (text.length > MAX_RESPONSE_BYTES) throw new Error('matrix: answer too large')
      let body = null
      try {
        body = text ? JSON.parse(text) : null
      } catch {
        body = null
      }
      if (!res.ok) {
        const err = new Error(`matrix ${method} failed: ${res.status}${typeof body?.errcode === 'string' ? ` ${body.errcode.slice(0, 40)}` : ''}`)
        err.status = res.status
        err.errcode = typeof body?.errcode === 'string' ? body.errcode : undefined
        err.retryAfterMs = Number.isFinite(body?.retry_after_ms) ? Math.min(body.retry_after_ms, MAX_BACKOFF_MS) : undefined
        throw err
      }
      return body ?? {}
    } catch (err) {
      if (err?.name === 'AbortError' && controller?.signal.aborted) throw abortError()
      const safe = new Error(redact(err?.message ?? String(err), cfg?.token, cfg?.base))
      safe.status = err?.status
      safe.errcode = err?.errcode
      safe.retryAfterMs = err?.retryAfterMs
      throw safe
    }
  }

  async function whoami() {
    const r = await call('GET', '/account/whoami')
    if (typeof r.user_id !== 'string' || !USER_ID.test(r.user_id)) throw new Error('matrix: the server did not say who this token belongs to')
    return r.user_id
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
      throw new Error('matrix: daily message cap reached')
    }
    sentCount += parts
  }

  function updateRoom(roomId, room) {
    const s = room?.summary
    if (s) {
      const prev = counts.get(roomId) ?? {}
      const next = { joined: Number.isInteger(s['m.joined_member_count']) ? s['m.joined_member_count'] : prev.joined, invited: Number.isInteger(s['m.invited_member_count']) ? s['m.invited_member_count'] : (prev.invited ?? 0) }
      counts.set(roomId, next)
    }
    const c = counts.get(roomId)
    // Unknown size counts as not one-to-one: nothing is read or sent there.
    direct.set(roomId, c?.joined === 2 && (c.invited ?? 0) === 0)
    if (counts.size > 2000) {
      const old = counts.keys().next().value
      counts.delete(old)
      direct.delete(old)
    }
  }

  /** Accept an invite to a direct room (capped); decline everything else. Never throws. */
  async function answerInvites(invites, state) {
    let declined = 0
    for (const [roomId, room] of Object.entries(invites ?? {})) {
      if (!ROOM_ID.test(roomId)) continue
      const me = (room?.invite_state?.events ?? []).find((e) => e?.type === 'm.room.member' && e?.state_key === userId)
      const wantsDirect = me?.content?.is_direct === true
      const day = new Date(now()).toISOString().slice(0, 10)
      if (day !== joinDay) {
        joinDay = day
        joinCount = 0
      }
      try {
        if (wantsDirect && joinCount < MAX_JOINS_PER_DAY) {
          joinCount += 1
          await call('POST', `/join/${encodeURIComponent(roomId)}`, {})
          state.joined += 1
        } else if (declined < MAX_DECLINES_PER_SYNC) {
          declined += 1
          await call('POST', `/rooms/${encodeURIComponent(roomId)}/leave`, {})
        }
      } catch (err) {
        if (err?.name === 'AbortError') throw err
        log?.warn?.('[jarvis] matrix invite not answered:', redact(err?.message ?? err))
      }
    }
  }

  async function syncOnce(sink) {
    if (!userId) userId = await whoami()
    const filter = {
      presence: { types: [] },
      account_data: { types: [] },
      room: {
        ephemeral: { types: [] },
        account_data: { types: [] },
        state: { types: ['m.room.member'], lazy_load_members: true },
        timeline: { types: ['m.room.message', 'm.room.encrypted'], limit: 20 },
      },
    }
    const q = new URLSearchParams({ timeout: String(SYNC_TIMEOUT_MS), filter: JSON.stringify(filter) })
    if (since) q.set('since', since)
    const r = await call('GET', `/sync?${q}`, undefined, { timeoutMs: SYNC_TIMEOUT_MS + 15_000 })
    if (typeof r.next_batch !== 'string' || !r.next_batch) throw new Error('matrix: the server sent no sync position')
    lastPollAt = now()
    lastError = undefined
    const state = { joined: 0 }
    await answerInvites(r.rooms?.invite, state)
    let budget = MAX_EVENTS
    for (const [roomId, room] of Object.entries(r.rooms?.join ?? {})) {
      if (!ROOM_ID.test(roomId)) continue
      updateRoom(roomId, room)
      for (const event of room?.timeline?.events ?? []) {
        if (budget-- <= 0) break
        const n = normaliseEvent(event, roomId, { self: userId, now: now() })
        if (!n) continue
        if (n.encrypted) {
          notice = 'A message in an end-to-end encrypted room was ignored. JARVIS cannot read encrypted rooms; message it in a room without encryption.'
          continue
        }
        if (!direct.get(roomId)) continue // a group room, or a room of unknown size
        if (!remember(n.raw.providerMessageId)) continue // a replay
        // A chat turn can take a while; do not hold the sync.
        Promise.resolve(sink(n.raw)).catch((err) => log?.error?.('[jarvis] matrix: message not handled:', redact(err?.message ?? err)))
      }
    }
    since = r.next_batch
  }

  async function run(sink) {
    let failures = 0
    while (running) {
      try {
        await syncOnce(sink)
        failures = 0
        await sleep(SYNC_GAP_MS, controller?.signal)
      } catch (err) {
        if (!running || err?.name === 'AbortError') return
        failures += 1
        if (err?.errcode === 'M_UNKNOWN_TOKEN' || err?.status === 401) {
          lastError = 'the homeserver refused the access token (make a new one for the bot account)'
          userId = undefined
        } else {
          lastError = redact(err?.message ?? String(err))
        }
        log?.warn?.('[jarvis] matrix sync:', lastError)
        try {
          await sleep(Math.max(err?.retryAfterMs ?? 0, Math.min(MAX_BACKOFF_MS, 2000 * 2 ** Math.min(failures - 1, 5))), controller?.signal)
        } catch {
          return
        }
      }
    }
  }

  return {
    id: 'matrix',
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
        assurance: 'low', // first slice: no approvals or chat freeze over Matrix
        endToEnd: false, // the homeserver sees the messages; encrypted rooms are not supported
        noPrivate: true,
        inbound: 'poll',
      }
    },

    /** Start syncing; `sink(raw)` is called once per message. */
    async start(handler) {
      if (running) return
      if (typeof handler !== 'function') throw new Error('matrix: start needs a sink')
      running = true
      controller = new AbortController()
      since = undefined
      userId = undefined
      loop = run(handler)
    },

    /** Stop syncing and sending. Resolves within a second (freeze). */
    async stop() {
      running = false
      controller?.abort()
      await Promise.race([loop, wait(1000)]).catch(() => {})
      loop = null
    },

    /** Send one reply, split at the limit. `out.threadId` is a one-to-one room this adapter has seen; nothing else is a valid recipient. */
    async send(out) {
      if (!running) throw new Error('matrix: stopped')
      const room = String(out?.threadId ?? '')
      if (!ROOM_ID.test(room) || direct.get(room) !== true) throw new Error('matrix: replies go to a one-to-one room only')
      const parts = splitReply(out.text, { max: MAX_MESSAGE_CHARS, parts: MAX_PARTS })
      queued += 1
      try {
        await takeFromCap(parts.length)
        const ids = []
        for (const part of parts) {
          if (!running) throw new Error('matrix: stopped')
          const txn = `jarvis-${randomUUID()}`
          const r = await call('PUT', `/rooms/${encodeURIComponent(room)}/send/m.room.message/${txn}`, { msgtype: 'm.text', body: part })
          ids.push(String(r?.event_id ?? ''))
        }
        return { ok: true, parts: parts.length, providerMessageIds: ids }
      } finally {
        queued -= 1
      }
    },

    /** Approval cards over Matrix are refused in this slice (spec §5.4). */
    async sendApproval() {
      throw new Error('matrix: approvals are not offered over Matrix')
    },

    async ackCallback() {},

    /** The Settings "test" button: the server accepts the token and says whose it is. Changes nothing. */
    async check() {
      const id = await whoami()
      const at = id.indexOf(':')
      return { ok: true, username: id.slice(0, Math.min(at > 0 ? at : id.length, 40)) }
    },

    health() {
      const today = new Date(now()).toISOString().slice(0, 10) === sentDay
      return { ok: running && !lastError, running, connected: running && !lastError, lastPollAt, lastError, notice, queued, sentToday: today ? sentCount : 0 }
    },
  }
}
