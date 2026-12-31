import { BRIDGE_HTTP_URL } from '../config'
import { probeCapabilities } from './capabilities'

export type PublicSettings = {
  ELEVENLABS_API_KEY_set: boolean
  BRAVE_SEARCH_API_KEY_set: boolean
  HOME_ASSISTANT_TOKEN_set: boolean
  /** Whether a Claude API key is saved (ADR 001, Q42). The key itself never reaches the page. */
  ANTHROPIC_API_KEY_set: boolean
  /** 'subscription' | 'apikey' — how Claude is paid for. '' means the default (subscription). */
  JARVIS_CLAUDE_AUTH: string
  /** 'claude' | 'openai' — which brain answers (plan 25, Q54). '' means the default (claude). */
  JARVIS_BRAIN: string
  /** Whether an OpenAI API key is saved. The key itself never reaches the page. */
  OPENAI_API_KEY_set: boolean
  /** 'apikey' | 'chatgpt' — how the OpenAI brain is paid for (plan 22, Q55). '' means the default (apikey). */
  JARVIS_OPENAI_AUTH: string
  /** The OpenAI model used when JARVIS_BRAIN is 'openai'. '' means the default. */
  JARVIS_OPENAI_MODEL: string
  JARVIS_MODEL: string
  JARVIS_EFFORT: string
  JARVIS_VOICE_ID: string
  JARVIS_ALLOW_WRITES: string
  JARVIS_TRACES: string
  JARVIS_AUDIT: string
  /** 'offline' | 'cloud' — plan 02. '' means the default (offline). */
  JARVIS_WAKE_WORD: string
  /** 'low' | 'medium' | 'high' — plan 02. '' means the default (medium). */
  JARVIS_WAKE_SENSITIVITY: string
  /** '1' | '0' — speak the first phrase early and warm the voice connection (plan 05). '' means on. */
  JARVIS_QUICK_START: string
  /** '1' | '0' — quick commands answered without the AI (plan 06, Q25). '' means on. */
  JARVIS_REFLEXES: string
  /** '1' | '0' — fast/deep routing (plan 06 phase 2, Q26). '' means on. */
  JARVIS_ROUTING: string
  /** The Claude model for the fast path. '' means the default. */
  JARVIS_FAST_MODEL: string
  /** 'en' | 'gu' | 'hi' — the owner's main language (plan 28, Q30). '' means the default (en). */
  JARVIS_LANG_PRIMARY: string
  /** 'none' | 'en' | 'gu' | 'hi' — a second language. '' means the default (none). */
  JARVIS_LANG_SECONDARY: string
  /** 'primary' | 'mirror' | 'en' | 'gu' | 'hi' — which language replies are in. '' means the default (primary). */
  JARVIS_REPLY_LANGUAGE: string
  /** 'native' | 'roman' — how Gujarati and Hindi replies are written. '' means the default (native). */
  JARVIS_TEXT_SCRIPT: string
  /** '1' | '0' — opt-in setup drop-off metric (plan 29, Q77). '' means the default (off). */
  JARVIS_SETUP_METRICS: string
  /** '1' | '0' — recognise who is speaking (plan 01, Q28). '' means the default (off). */
  JARVIS_SPEAKER_ID: string
  /** '1' | '0' — JARVIS may bring things up on his own (plan 12, Q33). '' means the default (on). */
  JARVIS_ALERTS: string
  /** 'HH:MM-HH:MM' local time, or 'off' (plan 12, Q33). '' means the default (22:00-07:00). */
  JARVIS_QUIET_HOURS: string
  /** '1' | '0' — the context broker's master switch (plan 14, Q39). '' means the default (off). */
  JARVIS_CONTEXT: string
  /** '1' | '0' — add the local date and time (plan 14, Q39). '' means the default (on, once context is on). */
  JARVIS_CONTEXT_TIME: string
  /** '1' | '0' — add the computer's state when asked about it (plan 14, Q39). '' means the default (off). */
  JARVIS_CONTEXT_SYSTEM: string
  /** Most context tokens per turn, as digits (plan 14, Q39). '' means the default (200). */
  JARVIS_CONTEXT_TOKENS: string
  /** '1'–'8' — agents and background tasks at once. '' means the default (3). */
  JARVIS_AGENTS_MAX_CONCURRENT: string
  /** '1' | '2' — delegation depth; only the Coordinator may delegate. '' means the default (1). */
  JARVIS_AGENTS_MAX_DEPTH: string
  /** 'N calls, N min, $N.NN' — the budget for an agent that sets none. '' means the default (40 calls, 20 min, $1.00). */
  JARVIS_AGENTS_BUDGET: string
  /** 'N calls, N min, $N.NN' — the default limits of a mission (background task). '' means the default (40 calls, 30 min, $2.00). */
  JARVIS_MISSIONS_BUDGET: string
  /** Most tokens one mission may use, as digits. '' means the default (500000). */
  JARVIS_MISSIONS_TOKENS: string
  /** 'ask' | 'stop' — what a mission does at a limit. '' means the default (ask). */
  JARVIS_MISSIONS_OVERSPEND: string
  /** 'risky' | 'always' | 'never' — which missions show their plan for approval first. '' means the default (risky). */
  JARVIS_MISSIONS_PLAN_APPROVAL: string
  /** '1' | '0' — read a mission's result against its goal before it is done. '' means the default (on). */
  JARVIS_MISSIONS_VERIFY: string
  /** 'milestones' | 'done' | 'off' — what a mission says on its own. '' means the default (milestones). */
  JARVIS_MISSIONS_NARRATE: string
  /** '1' | '0' — reviewer pass for agents that do not say otherwise. '' means the default (off). */
  JARVIS_AGENTS_REVIEWER: string
  JARVIS_AGENTS_PROPOSALS: string
  /** '1' | '0' — pause all agents and background tasks. '' means the default (off). */
  JARVIS_AGENTS_PAUSED: string
  /** 'id=on|off,…' or 'none' — per-agent switches. '' means the default (none). */
  JARVIS_AGENT_SWITCHES: string
  JARVIS_SKILLS_PAUSED: string
  JARVIS_SKILL_SWITCHES: string
  /** '1' | '0' — the knowledge base answers from the folders below (plan 33, Q96). '' means the default (off). */
  JARVIS_KNOWLEDGE: string
  /** Folders to index, "path;path|cloud" or 'none'. '' means the default (none). */
  JARVIS_KNOWLEDGE_FOLDERS: string
  /** '1' | '0' — the work desk: research, writing in your style, study cards (Q140). '' means the default (off). */
  JARVIS_ADMIN_VAULT: string
  JARVIS_ADMIN_VAULT_BRAIN: string
  JARVIS_WORK: string
  /** '1' | '0' — Home Assistant, read and (with writes on) switch allowed devices (Q102). '' means the default (off). */
  JARVIS_HOME_ASSISTANT: string
  JARVIS_HOME_ASSISTANT_URL: string
  /** Allowed entity ids, "light.a,switch.b" or 'none'. */
  JARVIS_HOME_ASSISTANT_ENTITIES: string
  /** '1' | '0' — meeting capture and minutes (plan 33, Q97). '' means the default (off). */
  JARVIS_MEETINGS: string
  /** Days to keep saved minutes, 1 to 365. '' means the default (30). */
  JARVIS_MEETINGS_KEEP_DAYS: string
  JARVIS_MEETINGS_SUMMARY: string
  /** 'cloud' | 'local' — where a meeting's sound becomes words. '' means the default (cloud). */
  JARVIS_MEETINGS_STT: string
  /** Watch rules for the Watcher agent, or 'none'. '' means the default (none). */
  JARVIS_WATCHES: string
  /** '1' | '0' — the morning briefing answers "brief me" (plan 12, Q34). '' means the default (on). */
  JARVIS_BRIEFING: string
  /** '1' | '0' — the briefing names who new mail is from (plan 12, Q34). '' means the default (off). */
  JARVIS_BRIEFING_MAIL: string
  /** 'HH:MM' local time, or 'off': offer the briefing at the first wake from then on (plan 12, Q78). '' means the default (off). */
  JARVIS_BRIEFING_TIME: string
  /** '1' | '0' — messaging channels master switch (plan 20, Q79). '' means the default (off). */
  JARVIS_CHANNELS: string
  /** '1' | '0' — the Telegram bot channel. '' means the default (off). */
  JARVIS_TELEGRAM: string
  /** Whether a Telegram bot token is saved. The token itself never reaches the page. */
  TELEGRAM_BOT_TOKEN_set: boolean
  /** '1' | '0' — private answers to the owner on Telegram. '' means the default (on). */
  JARVIS_CHANNEL_PRIVATE_TELEGRAM: string
  /** '1' | '0' — the Slack direct-message channel. '' means the default (off). */
  JARVIS_SLACK: string
  /** Whether a Slack bot token is saved. The token itself never reaches the page. */
  SLACK_BOT_TOKEN_set: boolean
  /** Whether a Slack app-level token is saved. The token itself never reaches the page. */
  SLACK_APP_TOKEN_set: boolean
  /** '1' | '0' — private answers to the owner on Slack. '' means the default (off). */
  JARVIS_CHANNEL_PRIVATE_SLACK: string
  /** '1' | '0' — the Discord direct-message channel. '' means the default (off). */
  JARVIS_DISCORD: string
  /** Whether a Discord bot token is saved. The token itself never reaches the page. */
  DISCORD_BOT_TOKEN_set: boolean
  /** '1' | '0' — the SMS channel over Twilio. '' means the default (off). */
  JARVIS_SMS: string
  /** Whether a Twilio account SID is saved. The SID itself never reaches the page. */
  TWILIO_ACCOUNT_SID_set: boolean
  /** Whether a Twilio auth token is saved. The token itself never reaches the page. */
  TWILIO_AUTH_TOKEN_set: boolean
  /** Whether the Twilio number is saved. The number itself never reaches the page. */
  TWILIO_PHONE_NUMBER_set: boolean
  /** Whether the public webhook address is saved. The address itself never reaches the page. */
  TWILIO_WEBHOOK_URL_set: boolean
  /** The most SMS messages JARVIS sends in a month. '' means the default (50). */
  JARVIS_SMS_MONTHLY_CAP: string
  /** '1' | '0' — the email channel. '' means the default (off). */
  JARVIS_EMAIL: string
  /** Whether the mailbox address is saved. The address itself never reaches the page. */
  EMAIL_USERNAME_set: boolean
  /** Whether the mailbox app password is saved. The password itself never reaches the page. */
  EMAIL_PASSWORD_set: boolean
  /** Whether the incoming mail server is saved. */
  EMAIL_IMAP_SERVER_set: boolean
  /** Whether the outgoing mail server is saved. */
  EMAIL_SMTP_SERVER_set: boolean
  /** The most emails JARVIS sends in a day. '' means the default (50). */
  JARVIS_EMAIL_DAILY_CAP: string
  /** How often the mailbox is checked, in seconds. '' means the default (60). */
  JARVIS_EMAIL_POLL_SECONDS: string
  /** '1' | '0' — the WhatsApp channel over Meta's Cloud API. '' means the default (off). */
  JARVIS_WHATSAPP: string
  /** Whether a WhatsApp access token is saved. The token itself never reaches the page. */
  WHATSAPP_ACCESS_TOKEN_set: boolean
  /** Whether the WhatsApp phone number id is saved. The id itself never reaches the page. */
  WHATSAPP_PHONE_NUMBER_ID_set: boolean
  /** Whether the Meta app secret is saved. The secret itself never reaches the page. */
  WHATSAPP_APP_SECRET_set: boolean
  /** Whether the webhook verify token is saved. The token itself never reaches the page. */
  WHATSAPP_VERIFY_TOKEN_set: boolean
  /** The most WhatsApp messages JARVIS sends in a day. '' means the default (100). */
  JARVIS_WHATSAPP_DAILY_CAP: string
  /** '1' | '0' — the Signal channel over your own signal-cli REST API. '' means the default (off). */
  JARVIS_SIGNAL: string
  /** Whether the Signal number is saved. The number itself never reaches the page. */
  SIGNAL_NUMBER_set: boolean
  /** Whether the Signal API address is saved. The address itself never reaches the page. */
  SIGNAL_API_URL_set: boolean
  /** The most Signal messages JARVIS sends in a day. '' means the default (100). */
  JARVIS_SIGNAL_DAILY_CAP: string
  /** '1' | '0' — iMessage through a BlueBubbles server you run. '' means the default (off). */
  JARVIS_BLUEBUBBLES: string
  /** Whether the BlueBubbles server address is saved. The address itself never reaches the page. */
  BLUEBUBBLES_URL_set: boolean
  /** Whether the BlueBubbles password is saved. The password itself never reaches the page. */
  BLUEBUBBLES_PASSWORD_set: boolean
  /** The most iMessages JARVIS sends in a day. '' means the default (100). */
  JARVIS_BLUEBUBBLES_DAILY_CAP: string
  /** '1' | '0' — a Gmail mailbox made for JARVIS, signed in with Google. '' means the default (off). */
  JARVIS_GMAIL: string
  /** The most emails JARVIS sends from Gmail in a day. '' means the default (50). */
  JARVIS_GMAIL_DAILY_CAP: string
  /** How often the Gmail mailbox is checked, in seconds. '' means the default (60). */
  JARVIS_GMAIL_POLL_SECONDS: string
  /** '1' | '0' — Feishu / Lark. '' means the default (off). */
  JARVIS_FEISHU: string
  /** Whether the Feishu app id is saved. The id itself never reaches the page. */
  FEISHU_APP_ID_set: boolean
  FEISHU_APP_SECRET_set: boolean
  FEISHU_VERIFICATION_TOKEN_set: boolean
  FEISHU_ENCRYPT_KEY_set: boolean
  /** 'feishu' | 'lark'. '' means the default (feishu). */
  FEISHU_REGION: string
  /** The most Feishu messages JARVIS sends in a day. '' means the default (100). */
  JARVIS_FEISHU_DAILY_CAP: string
  /** '1' | '0' — Google Chat. '' means the default (off). */
  JARVIS_GOOGLE_CHAT: string
  /** Whether the Google Chat service-account key is saved. The key itself never reaches the page. */
  GOOGLE_CHAT_SERVICE_ACCOUNT_set: boolean
  GOOGLE_CHAT_PROJECT_NUMBER_set: boolean
  /** The most Google Chat messages JARVIS sends in a day. '' means the default (100). */
  JARVIS_GOOGLE_CHAT_DAILY_CAP: string
  /** '1' | '0' — LINE. '' means the default (off). */
  JARVIS_LINE: string
  /** Whether the LINE channel secret and access token are saved. The values never reach the page. */
  LINE_CHANNEL_SECRET_set: boolean
  LINE_CHANNEL_ACCESS_TOKEN_set: boolean
  /** The most LINE messages JARVIS sends in a day. '' means the default (50). */
  JARVIS_LINE_DAILY_CAP: string
  /** '1' | '0' — Matrix, with a bot account on your own homeserver. '' means the default (off). */
  JARVIS_MATRIX: string
  /** Whether the Matrix homeserver address and the bot access token are saved. Neither reaches the page. */
  MATRIX_HOMESERVER_set: boolean
  MATRIX_ACCESS_TOKEN_set: boolean
  /** The most Matrix messages JARVIS sends in a day. '' means the default (100). */
  JARVIS_MATRIX_DAILY_CAP: string
  /** '1' | '0' — Facebook Messenger, through your own Meta app and Page. '' means the default (off). */
  JARVIS_MESSENGER: string
  /** Whether the app secret, Page token and verify token are saved. The values never reach the page. */
  MESSENGER_APP_SECRET_set: boolean
  MESSENGER_PAGE_ACCESS_TOKEN_set: boolean
  MESSENGER_VERIFY_TOKEN_set: boolean
  /** The most Messenger messages JARVIS sends in a day. '' means the default (100). */
  JARVIS_MESSENGER_DAILY_CAP: string
  /** 'N/min,M/day' per paired person. '' means the default (20/min,300/day). */
  JARVIS_CHANNEL_LIMITS: string
  setupDone: string
  storage: string
  /** Restart-only settings saved but not yet in force (plan 39 phase 4). Older bridges omit it. */
  restartPending?: string[]
  /** Whether the bridge can restart itself (it was started by the launcher or `npm start`). */
  canRestart?: boolean
  /** Where API keys are kept, e.g. "Windows protected storage (DPAPI)" — plan 39 phase 3. */
  secretStorage?: string
  /** False when this computer has no secure store: keys can then only come from the environment. */
  secretStorageAvailable?: boolean
}

/** One entry of the bridge's settings registry (plan 39), as GET /settings/schema serves it. */
export type SettingDef = {
  id: string
  section: string
  label: string
  help: string
  type: 'string' | 'enum' | 'boolean' | 'secret'
  options?: string[]
  pattern?: string
  default: string
  scope: 'global' | 'person' | 'device'
  risk: 'normal' | 'sensitive' | 'dangerous'
  apply: 'live' | 'restart' | 'reconnect'
  visibleIn: 'simple' | 'advanced'
  secret: boolean
}

export type SettingsSchema = {
  v: 1
  sections: { id: string; label: string }[]
  settings: SettingDef[]
}

/**
 * What a save returns: the new settings, plus when each change takes effect —
 * now (`appliedLive`), from the next conversation (`nextConversation`), or
 * after a restart (`needsRestart`).
 */
export type SaveResult = PublicSettings & {
  appliedLive: string[]
  nextConversation: string[]
  needsRestart: string[]
  overridden: string[]
}

export type SetupStatus = {
  claudeInstalled: boolean
  claudeVersion: string
  claudeLoggedIn: boolean
  /** 'subscription' | 'apikey'. Older bridges omit it (subscription). */
  claudeAuthMode?: string
  /** Whether the chosen way in is ready: signed in, or a key saved. */
  claudeAuthenticated?: boolean
}

export async function getSettings(): Promise<PublicSettings> {
  const res = await fetch(`${BRIDGE_HTTP_URL}/settings`, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error('Could not read settings.')
  return res.json()
}

export async function getSettingsSchema(): Promise<SettingsSchema> {
  const res = await fetch(`${BRIDGE_HTTP_URL}/settings/schema`, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error('Could not read the settings list.')
  return res.json()
}

/**
 * Save a validated, all-or-nothing patch. Re-probes speech so a new voice key
 * works without a reload. Older bridges without the PATCH route answer 404 or
 * 405, so fall back to POST and assume every change needs a restart.
 */
export async function saveSettings(patch: Record<string, string>): Promise<SaveResult> {
  const send = (method: 'PATCH' | 'POST') =>
    fetch(`${BRIDGE_HTTP_URL}/settings`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(patch),
    })
  let res = await send('PATCH').catch(() => null)
  if (!res || res.status === 404 || res.status === 405) res = await send('POST')
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.ok === false) throw new Error(data.reason ?? 'Could not save settings.')
  if ('ELEVENLABS_API_KEY' in patch) await probeCapabilities()
  return {
    appliedLive: [],
    nextConversation: [],
    overridden: [],
    ...data,
    needsRestart: Array.isArray(data.needsRestart) ? data.needsRestart : Object.keys(patch),
  }
}

/**
 * Ask the bridge to restart so restart-only settings take effect. It answers
 * first, then exits; the launcher starts it again and the page reconnects.
 */
export async function restartBridge(): Promise<void> {
  const res = await fetch(`${BRIDGE_HTTP_URL}/settings/restart`, { method: 'POST' })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.ok === false) throw new Error(data.reason ?? 'Could not restart JARVIS.')
}

export async function getSetupStatus(): Promise<SetupStatus> {
  const res = await fetch(`${BRIDGE_HTTP_URL}/setup/status`, { signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw new Error('Could not check your Claude sign-in.')
  return res.json()
}

export async function testElevenLabs(): Promise<{ ok: boolean; reason?: string }> {
  const res = await fetch(`${BRIDGE_HTTP_URL}/setup/test-elevenlabs`, { method: 'POST' })
  return res.json()
}

export async function startClaudeLogin(): Promise<void> {
  const res = await fetch(`${BRIDGE_HTTP_URL}/setup/claude-login`, { method: 'POST' })
  if (!res.ok) throw new Error('Could not open the Claude sign-in page.')
}

// ---- Settings → Brains: Sign in with ChatGPT (plan 22, Q55) ------------
// The bridge keeps the sign-in in the OS keychain; the page only ever sees
// whether it is signed in, the account's email and the consent answer.

/** The sign-in state, as bridge/brains/siwc.mjs `status()` reports it. Never a token. */
export type SiwcStatus = {
  signedIn: boolean
  signingIn: boolean
  planUsage: boolean
  backgroundConsent: boolean
  account: string | null
  manageUsageUrl: string
  error?: { code: string; message: string }
}

export type OpenAIAuthState = {
  ok: boolean
  /** 'apikey' | 'chatgpt' */
  mode: string
  /** False when this computer has no secure storage, so no sign-in can be kept. */
  available: boolean
  siwc: SiwcStatus | null
  privacyNotice: string[]
  manageUsageUrl: string
}

/** A refused request: `code` for the page's logic, `reason` in plain words. */
export class BrainAuthError extends Error {
  code: string
  constructor(code: string, reason: string) {
    super(reason)
    this.code = code
  }
}

async function brainCall<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 20000): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${BRIDGE_HTTP_URL}/brains/openai/${path}`, {
      method,
      ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new BrainAuthError('network', 'Cannot reach the JARVIS bridge. Is it running?')
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data.ok === false) throw new BrainAuthError(data.code ?? 'error', data.reason ?? 'That did not work.')
  return data as T
}

export const getOpenAIAuth = () => brainCall<OpenAIAuthState>('GET', 'auth')

/** Start a sign-in. The bridge opens the system browser; `url` is the fallback link. */
export const startChatGPTSignIn = () =>
  brainCall<OpenAIAuthState & { opened: boolean; url: string }>('POST', 'siwc/start', { acceptedNotice: true })

/** Wait (up to the bridge's five minutes) for the browser half to finish. */
export const finishChatGPTSignIn = () =>
  brainCall<OpenAIAuthState & { signedIn: boolean; error?: { code: string; reason: string } }>('POST', 'siwc/finish', {}, 6 * 60_000)

export const cancelChatGPTSignIn = () => brainCall<OpenAIAuthState>('POST', 'siwc/cancel', {})

export const signOutChatGPT = () =>
  brainCall<OpenAIAuthState & { revokedRemotely: boolean; detail?: string }>('POST', 'siwc/sign-out', {})

export const setChatGPTBackgroundConsent = (allow: boolean) =>
  brainCall<OpenAIAuthState>('POST', 'siwc/background', { allow })

/** The models the chosen key or plan can use (`GET /v1/models` through the bridge). */
export const getOpenAIModels = () => brainCall<{ ok: boolean; models: string[]; usingPlan: boolean }>('GET', 'models')
