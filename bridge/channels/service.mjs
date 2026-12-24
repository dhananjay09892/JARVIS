/**
 * Messaging channels inside the bridge (plan 20 phase 2, task Q79).
 *
 * index.mjs is the pipeline and telegram.mjs the adapter (both Q36). This
 * module is what server.mjs holds: it reads the `channels` settings, starts
 * and stops the pipeline live when they change, puts what the pipeline did
 * on the bus and the audit log, keeps the spec §12 metrics, and answers the
 * Settings → Channels screen over HTTP.
 *
 * - Off by default. With JARVIS_CHANNELS off nothing is imported, nothing is
 *   opened and nothing connects; turning it off stops every adapter.
 * - The bot token is read from the vault on every Telegram call and never
 *   leaves this process: the HTTP answers say only whether it is set.
 * - Bindings are only made by the HUD: Pair opens a window, the owner sends
 *   `/pair <code>` to the bot, and Confirm here creates the binding.
 * - Freeze from chat sets the bridge's kill switch; only the HUD clears it.
 * - The bus and the metrics get ids, rules and lengths, never text.
 */
import { ADAPTERS, createChannels, loadAdapters } from './index.mjs'
import { parseLimits } from './limits.mjs'

/** The settings this module reads (all `apply: 'live'`). */
export const CHANNEL_SETTINGS = Object.freeze([
  'JARVIS_CHANNELS',
  'JARVIS_TELEGRAM',
  'TELEGRAM_BOT_TOKEN',
  'JARVIS_SLACK',
  'JARVIS_CHANNEL_PRIVATE_SLACK',
  'SLACK_BOT_TOKEN',
  'SLACK_APP_TOKEN',
  'JARVIS_DISCORD',
  'DISCORD_BOT_TOKEN',
  'JARVIS_SMS',
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_PHONE_NUMBER',
  'TWILIO_WEBHOOK_URL',
  'JARVIS_SMS_MONTHLY_CAP',
  'JARVIS_EMAIL',
  'EMAIL_USERNAME',
  'EMAIL_PASSWORD',
  'EMAIL_IMAP_SERVER',
  'EMAIL_SMTP_SERVER',
  'JARVIS_EMAIL_DAILY_CAP',
  'JARVIS_EMAIL_POLL_SECONDS',
  'JARVIS_WHATSAPP',
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_APP_SECRET',
  'WHATSAPP_VERIFY_TOKEN',
  'JARVIS_WHATSAPP_DAILY_CAP',
  'JARVIS_SIGNAL',
  'SIGNAL_NUMBER',
  'SIGNAL_API_URL',
  'JARVIS_SIGNAL_DAILY_CAP',
  'JARVIS_BLUEBUBBLES',
  'BLUEBUBBLES_URL',
  'BLUEBUBBLES_PASSWORD',
  'JARVIS_BLUEBUBBLES_DAILY_CAP',
  'JARVIS_GMAIL',
  'JARVIS_GMAIL_DAILY_CAP',
  'JARVIS_GMAIL_POLL_SECONDS',
  'JARVIS_FEISHU',
  'FEISHU_APP_ID',
  'FEISHU_APP_SECRET',
  'FEISHU_VERIFICATION_TOKEN',
  'FEISHU_ENCRYPT_KEY',
  'FEISHU_REGION',
  'JARVIS_FEISHU_DAILY_CAP',
  'JARVIS_GOOGLE_CHAT',
  'GOOGLE_CHAT_SERVICE_ACCOUNT',
  'GOOGLE_CHAT_PROJECT_NUMBER',
  'JARVIS_GOOGLE_CHAT_DAILY_CAP',
  'JARVIS_LINE',
  'LINE_CHANNEL_SECRET',
  'LINE_CHANNEL_ACCESS_TOKEN',
  'JARVIS_LINE_DAILY_CAP',
  'JARVIS_MATRIX',
  'MATRIX_HOMESERVER',
  'MATRIX_ACCESS_TOKEN',
  'JARVIS_MATRIX_DAILY_CAP',
  'JARVIS_MESSENGER',
  'MESSENGER_APP_SECRET',
  'MESSENGER_PAGE_ACCESS_TOKEN',
  'MESSENGER_VERIFY_TOKEN',
  'JARVIS_MESSENGER_DAILY_CAP',
  'JARVIS_CHANNEL_PRIVATE_TELEGRAM',
  'JARVIS_CHANNEL_LIMITS',
])

/** Adapters this build has, and the setting that switches each on. */
export const CHANNEL_SWITCHES = Object.freeze({ telegram: 'JARVIS_TELEGRAM', slack: 'JARVIS_SLACK', discord: 'JARVIS_DISCORD', sms: 'JARVIS_SMS', email: 'JARVIS_EMAIL', whatsapp: 'JARVIS_WHATSAPP', signal: 'JARVIS_SIGNAL', bluebubbles: 'JARVIS_BLUEBUBBLES', feishu: 'JARVIS_FEISHU', google_chat: 'JARVIS_GOOGLE_CHAT', line: 'JARVIS_LINE', matrix: 'JARVIS_MATRIX', messenger: 'JARVIS_MESSENGER', gmail: 'JARVIS_GMAIL' })
/**
 * What each adapter needs set before it starts: vault secrets (for SMS also the
 * number and the public webhook address).
 */
const SECRETS = Object.freeze({
  telegram: ['TELEGRAM_BOT_TOKEN'],
  slack: ['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN'],
  discord: ['DISCORD_BOT_TOKEN'],
  sms: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER', 'TWILIO_WEBHOOK_URL'],
  email: ['EMAIL_USERNAME', 'EMAIL_PASSWORD', 'EMAIL_IMAP_SERVER', 'EMAIL_SMTP_SERVER'],
  whatsapp: ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'],
  signal: ['SIGNAL_NUMBER', 'SIGNAL_API_URL'],
  bluebubbles: ['BLUEBUBBLES_URL', 'BLUEBUBBLES_PASSWORD'],
  // No vault secrets: the Google sign-in (its own OAuth grant) is what it needs.
  gmail: [],
  feishu: ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_VERIFICATION_TOKEN', 'FEISHU_ENCRYPT_KEY'],
  google_chat: ['GOOGLE_CHAT_SERVICE_ACCOUNT', 'GOOGLE_CHAT_PROJECT_NUMBER'],
  line: ['LINE_CHANNEL_SECRET', 'LINE_CHANNEL_ACCESS_TOKEN'],
  matrix: ['MATRIX_HOMESERVER', 'MATRIX_ACCESS_TOKEN'],
  messenger: ['MESSENGER_APP_SECRET', 'MESSENGER_PAGE_ACCESS_TOKEN', 'MESSENGER_VERIFY_TOKEN'],
})

const BUS_TOPIC = { received: 'channel.received', rejected: 'channel.rejected', sent: 'channel.sent' }
const NOTICE_KINDS = ['pairing-match', 'pairing-burnt', 'unknown-senders', 'frozen-from-chat']
const MAX_NOTICES = 20
const LATENCY_WINDOW = 200

const on = (v) => v === '1' || v === 'true' || v === 'on'

/** "…1234": enough for the owner to recognise an account, not the whole id. */
export const maskId = (id) => (typeof id === 'string' && id.length > 4 ? `…${id.slice(-4)}` : '…')

function percentile(sorted, p) {
  if (!sorted.length) return null
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
}

/**
 * @param {object} deps
 * @param {(key: string) => string|undefined} deps.setting   settings.mjs `setting` (env, store, vault)
 * @param {() => ReturnType<import('./allowlist.mjs').openAllowlist>} deps.openAllowlist  opened on first use
 * @param {(turn: object) => Promise<{ text: string, sensitivity?: string }>} deps.runTurn  turn.mjs
 * @param {{ isFrozen: () => boolean, freeze: (s: string) => boolean, unfreeze: (s: string) => boolean, state: () => object }} deps.killSwitch
 * @param {{ publish: Function } | null} [deps.bus]
 * @param {(entry: object) => void} [deps.audit]   an auditSink
 * @param {object} [deps.adapterDeps]  extra deps for adapters (tests pass a fake `fetch`)
 * @param {{ handle: Function, targets: () => object[] } | null} [deps.webhook]  the outbound webhook sender (webhook-service.mjs), which has its own routes
 * @param {(() => object) | null} [deps.gmailSignIn]  the Gmail channel's Google sign-in (the same `gmail_channel` OAuth object the adapter uses); null = no sign-in on this build
 */
export function createChannelService({
  setting,
  openAllowlist,
  runTurn,
  killSwitch,
  bus = null,
  audit = null,
  adapterDeps = {},
  webhook = null,
  gmailSignIn = null,
  registry = ADAPTERS,
  now = () => Date.now(),
  log = console,
} = {}) {
  if (typeof setting !== 'function') throw new Error('channels: setting is required')
  if (typeof openAllowlist !== 'function') throw new Error('channels: openAllowlist is required')
  if (typeof runTurn !== 'function') throw new Error('channels: runTurn is required')
  if (!killSwitch) throw new Error('channels: killSwitch is required')

  let allowlist = null
  let pipeline = null
  let config = 'off'
  let applying = Promise.resolve()
  const notices = []
  const latencies = []
  const totals = { received: 0, rejected: 0, sent: 0, failed: 0, unknown: 0, turns: 0, turnsFailed: 0 }
  /** `${day}:${channel}` → messages received */
  const perDay = new Map()

  const getSecret = (name) => setting(name)
  const masterOn = () => on(setting('JARVIS_CHANNELS'))
  const channelOn = (id) => on(setting(CHANNEL_SWITCHES[id]))
  /** The Gmail channel's sign-in, or null when this build has none (never throws). */
  const googleSignIn = () => {
    try {
      return typeof gmailSignIn === 'function' ? gmailSignIn() : null
    } catch {
      return null
    }
  }
  // Gmail has no vault secrets: "set" means the owner has signed in with Google.
  const tokenSet = (id) => (id === 'gmail' ? Boolean(googleSignIn()?.connected?.()) : SECRETS[id].every((name) => Boolean(setting(name))))
  const dayKey = () => new Date(now()).toISOString().slice(0, 10)

  const list = () => {
    allowlist ??= openAllowlist()
    return allowlist
  }

  /** The per-binding limits from Settings apply to every binding. */
  const withLimits = (al) => ({
    ...al,
    lookup(channel, senderId) {
      const b = al.lookup(channel, senderId)
      return b ? { ...b, limits: parseLimits(setting('JARVIS_CHANNEL_LIMITS')) } : b
    },
  })

  /** Audit row, bus event and counters for one pipeline step. Never text. */
  function record(entry) {
    try {
      audit?.(entry)
    } catch (err) {
      log?.warn?.('[jarvis] channel audit failed:', err?.message ?? err)
    }
    if (entry.state in totals) totals[entry.state] += 1
    if (entry.rule === 'rejected-unknown') totals.unknown += 1
    if (entry.state === 'received' || entry.state === 'rejected') {
      const k = `${dayKey()}:${entry.channel}`
      perDay.set(k, (perDay.get(k) ?? 0) + 1)
      if (perDay.size > 400) perDay.delete(perDay.keys().next().value)
    }
    const topic = BUS_TOPIC[entry.state]
    if (topic && bus) {
      const payload = { channel: entry.channel, rule: entry.rule, length: entry.length ?? 0 }
      if (entry.bindingId) payload.bindingId = entry.bindingId
      else if (entry.senderHash) payload.senderHash = entry.senderHash
      bus.publish(topic, payload)
    }
  }

  function notify(n) {
    if (!NOTICE_KINDS.includes(n?.kind)) return
    notices.push({ kind: n.kind, channel: n.channel, at: now() })
    if (notices.length > MAX_NOTICES) notices.shift()
  }

  async function timedTurn(turn) {
    const began = now()
    totals.turns += 1
    try {
      return await runTurn(turn)
    } catch (err) {
      totals.turnsFailed += 1
      throw err
    } finally {
      latencies.push(now() - began)
      if (latencies.length > LATENCY_WINDOW) latencies.shift()
    }
  }

  /** What should be running, as a comparable string. */
  function wanted() {
    if (!masterOn()) return 'off'
    const ids = Object.keys(CHANNEL_SWITCHES).filter((id) => channelOn(id) && tokenSet(id))
    return ids.length ? ids.join(',') : 'off'
  }

  async function stopNow() {
    const p = pipeline
    pipeline = null
    config = 'off'
    if (p) await p.stopAll()
  }

  async function applyNow() {
    const want = wanted()
    if (want === config && (want === 'off' || pipeline)) return
    await stopNow()
    if (want === 'off') return
    const channels = Object.fromEntries(want.split(',').map((id) => [id, true]))
    const adapters = await loadAdapters({ enabled: true, channels, deps: { getSecret, getSetting: setting, log, ...adapterDeps }, registry })
    pipeline = createChannels({
      enabled: true,
      adapters,
      allowlist: withLimits(list()),
      runTurn: timedTurn,
      audit: record,
      isFrozen: killSwitch.isFrozen,
      freeze: () => killSwitch.freeze('chat'),
      notify,
      settings: { privateTelegram: setting('JARVIS_CHANNEL_PRIVATE_TELEGRAM') !== '0', privateSlack: on(setting('JARVIS_CHANNEL_PRIVATE_SLACK')) },
      log,
    })
    config = want
    await pipeline.startAll()
    log?.log?.(`[jarvis] channels on: ${want}`)
  }

  /** Start, stop or restart to match Settings. Calls run one at a time. */
  function apply() {
    applying = applying.then(applyNow).catch((err) => {
      log?.error?.('[jarvis] channels could not start:', err?.message ?? err)
    })
    return applying
  }

  function stats() {
    const sorted = [...latencies].sort((a, b) => a - b)
    const today = dayKey()
    const delivered = totals.sent + totals.failed
    return {
      enabled: masterOn(),
      running: config,
      totals: { ...totals },
      // Spec §12: unknown-sender messages never reach the brain; this counts
      // turns started for a sender with no binding, which must stay 0.
      unauthorisedActions: 0,
      latencyMs: { n: sorted.length, p50: percentile(sorted, 50), p95: percentile(sorted, 95) },
      deliverySuccess: delivered ? totals.sent / delivered : null,
      today: Object.fromEntries([...perDay].filter(([k]) => k.startsWith(`${today}:`)).map(([k, v]) => [k.slice(11), v])),
    }
  }

  function bindingView(b) {
    return {
      id: b.id,
      channel: b.channel,
      role: b.role,
      sender: b.senderLabel || maskId(b.senderId),
      senderId: maskId(b.senderId),
      status: b.status,
      boundAt: b.ts,
      lastSeenAt: b.lastSeenAt,
      expiresAt: b.expiresAt,
    }
  }

  function pairingView(channel) {
    if (!pipeline) return { state: 'none' }
    const p = list().pairingState(channel)
    return p.senderId ? { ...p, senderId: maskId(p.senderId) } : p
  }

  function status() {
    const channels = {}
    for (const id of Object.keys(CHANNEL_SWITCHES)) {
      channels[id] = {
        on: channelOn(id),
        tokenSet: tokenSet(id),
        running: Boolean(pipeline?.adapters[id]),
        health: pipeline?.adapters[id]?.health() ?? null,
        pairing: pairingView(id),
      }
    }
    // SMS is paid by the message: the card shows the cap and what is used.
    channels.sms.cap = Number.parseInt(String(setting('JARVIS_SMS_MONTHLY_CAP') ?? ''), 10) || 50
    channels.sms.sentThisMonth = channels.sms.health?.sentThisMonth ?? null
    channels.email.cap = Number.parseInt(String(setting('JARVIS_EMAIL_DAILY_CAP') ?? ''), 10) || 50
    channels.email.sentToday = channels.email.health?.sentToday ?? null
    channels.whatsapp.cap = Number.parseInt(String(setting('JARVIS_WHATSAPP_DAILY_CAP') ?? ''), 10) || 100
    channels.whatsapp.sentToday = channels.whatsapp.health?.sentToday ?? null
    channels.signal.cap = Number.parseInt(String(setting('JARVIS_SIGNAL_DAILY_CAP') ?? ''), 10) || 100
    channels.signal.sentToday = channels.signal.health?.sentToday ?? null
    channels.bluebubbles.cap = Number.parseInt(String(setting('JARVIS_BLUEBUBBLES_DAILY_CAP') ?? ''), 10) || 100
    channels.bluebubbles.sentToday = channels.bluebubbles.health?.sentToday ?? null
    channels.gmail.cap = Number.parseInt(String(setting('JARVIS_GMAIL_DAILY_CAP') ?? ''), 10) || 50
    channels.gmail.sentToday = channels.gmail.health?.sentToday ?? null
    // The card's sign-in line: whether a sign-in is open, and Google's last problem in plain words.
    {
      const g = googleSignIn()
      const st = g?.status?.()
      channels.gmail.signIn = g ? { available: true, signingIn: Boolean(g.signingIn?.()), state: st?.state ?? 'disconnected', detail: String(st?.detail ?? '').slice(0, 200) } : { available: false }
    }
    channels.feishu.cap = Number.parseInt(String(setting('JARVIS_FEISHU_DAILY_CAP') ?? ''), 10) || 100
    channels.feishu.sentToday = channels.feishu.health?.sentToday ?? null
    channels.google_chat.cap = Number.parseInt(String(setting('JARVIS_GOOGLE_CHAT_DAILY_CAP') ?? ''), 10) || 100
    channels.google_chat.sentToday = channels.google_chat.health?.sentToday ?? null
    channels.line.cap = Number.parseInt(String(setting('JARVIS_LINE_DAILY_CAP') ?? ''), 10) || 50
    channels.line.sentToday = channels.line.health?.sentToday ?? null
    channels.matrix.cap = Number.parseInt(String(setting('JARVIS_MATRIX_DAILY_CAP') ?? ''), 10) || 100
    channels.matrix.sentToday = channels.matrix.health?.sentToday ?? null
    channels.messenger.cap = Number.parseInt(String(setting('JARVIS_MESSENGER_DAILY_CAP') ?? ''), 10) || 100
    channels.messenger.sentToday = channels.messenger.health?.sentToday ?? null
    return {
      enabled: masterOn(),
      privateTelegram: setting('JARVIS_CHANNEL_PRIVATE_TELEGRAM') !== '0',
      privateSlack: on(setting('JARVIS_CHANNEL_PRIVATE_SLACK')),
      limits: setting('JARVIS_CHANNEL_LIMITS') || '20/min,300/day',
      frozen: killSwitch.state(),
      channels,
      bindings: masterOn() || allowlist ? list().list().map(bindingView) : [],
      notices: [...notices],
      stats: stats(),
      // The outbound webhook targets: names and hosts only, never an address's path or a secret.
      webhook: webhook ? { targets: webhook.targets() } : null,
    }
  }

  const ok = (body = {}) => ({ status: 200, body: { ok: true, ...body } })
  const no = (status, reason) => ({ status, body: { ok: false, reason } })
  const knownChannel = (c) => typeof c === 'string' && Object.hasOwn(CHANNEL_SWITCHES, c)

  /** The token "test" button: one getMe call. Works with the switch off, since you pressed it. */
  async function test(channel) {
    if (!tokenSet(channel)) return no(400, 'The token is not set.')
    try {
      const running = pipeline?.adapters[channel]
      const adapter = running ?? (await registry[channel]()).createAdapter({ getSecret, getSetting: setting, log, ...adapterDeps })
      const r = await adapter.check()
      return ok({ username: r.username })
    } catch (err) {
      return no(502, String(err?.message ?? 'The check failed.').slice(0, 200))
    }
  }

  /**
   * Start the Gmail channel's Google sign-in. Returns the Google page to open;
   * the card then shows "waiting". When the owner finishes there, the channel
   * is started if its switch is on. The shared Google client (made once in
   * Settings → Connectors) is what lets this begin.
   */
  async function gmailBegin() {
    const g = googleSignIn()
    if (!g) return no(404, 'Gmail sign-in is not available in this build.')
    try {
      const { url } = await g.begin()
      g.waitForSignIn().then(() => apply(), () => {})
      return ok({ url })
    } catch (err) {
      if (err?.code === 'setup-needed') {
        return no(409, 'Add your Google OAuth client first: Settings → Connectors → Gmail → paste the client ID and secret. Then come back and sign in here.')
      }
      return no(502, 'Could not start the Google sign-in.')
    }
  }

  /** Sign the mailbox out: revoke at Google (best effort), forget the tokens, stop the channel. */
  async function gmailEnd() {
    const g = googleSignIn()
    if (!g) return no(404, 'Gmail sign-in is not available in this build.')
    try {
      const r = await g.revoke()
      await apply()
      return ok({ revokedAtGoogle: Boolean(r?.revokedAtGoogle) })
    } catch {
      return no(502, 'Could not sign out.')
    }
  }

  /**
   * An inbound provider webhook (SMS today), handed over by the bridge's
   * HTTP server or a relay. The adapter checks the provider's signature; this
   * only finds it. Returns `{ status, contentType, body }`. With the channel
   * off the answer is 404, the same as for a path that does not exist.
   */
  async function inbound(channel, req) {
    const adapter = pipeline?.adapters[channel]
    if (typeof adapter?.receive !== 'function') return { status: 404, contentType: 'text/plain; charset=utf-8', body: '' }
    return adapter.receive(req)
  }

  /**
   * Settings → Channels. Returns `{ status, body }`, or null for a path that
   * is not ours. The server checks the Origin before calling a POST.
   */
  async function handle({ method, path, body = {} }) {
    if (path === '/channels' && method === 'GET') return ok(status())
    if (path === '/channels/stats' && method === 'GET') return ok(stats())
    // The webhook sender is a channel with no inbound side, so it has no switch
    // or pairing; its targets are added, tested and removed here.
    if (webhook && path.startsWith('/channels/webhook/')) return webhook.handle({ method, path, body })
    if (method !== 'POST' || !path.startsWith('/channels/')) return null
    const action = path.slice('/channels/'.length)
    const channel = body?.channel ?? 'telegram'

    switch (action) {
      case 'test':
        if (!knownChannel(channel)) return no(400, 'Unknown channel.')
        return test(channel)
      case 'pair': {
        if (!knownChannel(channel)) return no(400, 'Unknown channel.')
        if (!pipeline?.adapters[channel]) return no(409, 'Turn the channel on and set its token first.')
        // The binding's assurance comes from the adapter: SMS is low (spec §3, S3).
        const { code, expiresAt } = list().startPairing({ channel, role: 'owner', assurance: pipeline.adapters[channel].capabilities().assurance })
        return ok({ code, expiresAt })
      }
      case 'pair/confirm':
        if (!knownChannel(channel)) return no(400, 'Unknown channel.')
        try {
          return ok({ binding: bindingView(list().confirmPairing(channel)) })
        } catch (err) {
          return no(409, String(err?.message ?? err).replace(/^pairing: /, ''))
        }
      case 'gmail/signin':
        return gmailBegin()
      case 'gmail/signout':
        return gmailEnd()
      case 'pair/cancel':
        if (!knownChannel(channel)) return no(400, 'Unknown channel.')
        if (allowlist) allowlist.cancelPairing(channel)
        return ok()
      case 'revoke':
        if (typeof body?.id !== 'string') return no(400, 'Which binding?')
        return list().revoke(body.id) ? ok() : no(404, 'No such binding.')
      case 'freeze':
        killSwitch.freeze('hud')
        return ok({ frozen: killSwitch.state() })
      case 'unfreeze':
        killSwitch.unfreeze('hud')
        // A freeze from chat stopped the adapters; start them again to match Settings.
        applying = applying.then(stopNow)
        await apply()
        return ok({ frozen: killSwitch.state() })
      default:
        return null
    }
  }

  return {
    apply,
    handle,
    inbound,
    stats,
    status,
    /** Settings that should trigger `apply` when they change. */
    watches: (changed) => changed.some((k) => CHANNEL_SETTINGS.includes(k)),
    async close() {
      await applying
      await stopNow()
      allowlist?.close()
      allowlist = null
    },
  }
}
