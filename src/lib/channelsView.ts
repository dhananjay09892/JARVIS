/**
 * Settings → Channels (C101): what differs from one chat app to the next, as
 * data, so the card is one component for every channel. The setting ids must
 * match bridge/settings-registry.mjs; channelsView.test.ts checks they do.
 */

export type ChannelSecret = {
  /** Setting id the token is saved under (sent once, never read back). */
  setting: string
  label: string
  placeholder: string
  /** Shown as plain text instead of dots (a phone number, a web address). Still never read back. */
  plain?: boolean
}

/** An ordinary (non-secret) setting shown in the card, such as a spending cap. */
export type ChannelNumber = {
  setting: string
  label: string
  /** Value the bridge uses when the setting is unset. */
  fallback: string
  pattern: RegExp
  hint: string
  /** The period the limit counts over; the card's usage line follows it. */
  per: 'day' | 'month'
}

export type ChannelCardSpec = {
  id: 'telegram' | 'slack' | 'discord' | 'sms' | 'email' | 'whatsapp' | 'signal' | 'bluebubbles' | 'feishu' | 'gmail' | 'google_chat' | 'line' | 'matrix' | 'messenger'
  title: string
  /** Per-channel on/off switch. */
  switchSetting: string
  switchLabel: string
  secrets: ChannelSecret[]
  intro: string
  /** Switch for answers that draw on mail, calendar and files; absent = the channel never gives them. */
  privateSetting?: string
  privateLabel?: string
  /** Default of the private-answers switch when the setting is unset. */
  privateDefault?: boolean
  /** Shown instead of the private-answers switch when there is none. */
  noPrivateNote?: string
  /** Limits the owner can change, such as a monthly message cap. */
  numbers?: ChannelNumber[]
  /** "@name" for chat apps, a plain name for the SMS account. */
  testName?: (username?: string) => string
  /** What the owner sends from their own account, given the code. */
  pairInstruction: (code: string) => string
  accountNoun: string
  /** A Google sign-in replaces the token fields (Gmail). */
  signIn?: boolean
}

export const CHANNEL_CARDS: readonly ChannelCardSpec[] = [
  {
    id: 'telegram',
    title: 'Telegram',
    switchSetting: 'JARVIS_TELEGRAM',
    switchLabel: 'Use my Telegram bot',
    secrets: [{ setting: 'TELEGRAM_BOT_TOKEN', label: 'Bot token', placeholder: '123456789:AA…' }],
    intro: 'Create a bot with @BotFather in Telegram and paste its token here. Bot chats are not end-to-end encrypted.',
    privateSetting: 'JARVIS_CHANNEL_PRIVATE_TELEGRAM',
    privateLabel: 'Answer me on Telegram with things from my mail, calendar and files',
    privateDefault: true,
    pairInstruction: (code) => `Send /pair ${code} to your bot from your own Telegram account within 10 minutes.`,
    accountNoun: 'Telegram account',
  },
  {
    id: 'slack',
    title: 'Slack',
    switchSetting: 'JARVIS_SLACK',
    switchLabel: 'Use my Slack app',
    secrets: [
      { setting: 'SLACK_BOT_TOKEN', label: 'Bot token', placeholder: 'xoxb-…' },
      { setting: 'SLACK_APP_TOKEN', label: 'App-level token', placeholder: 'xapp-…' },
    ],
    intro:
      'Create a Slack app in your own workspace, turn on Socket Mode, and paste its bot token and app-level token here. No public address is needed. Slack and your workspace admins can read these messages.',
    privateSetting: 'JARVIS_CHANNEL_PRIVATE_SLACK',
    privateLabel: 'Answer me on Slack with things from my mail, calendar and files',
    privateDefault: false,
    pairInstruction: (code) => `Send /pair ${code} to the app in a direct message from your own Slack account within 10 minutes.`,
    accountNoun: 'Slack account',
  },
  {
    id: 'discord',
    title: 'Discord',
    switchSetting: 'JARVIS_DISCORD',
    switchLabel: 'Use my Discord bot',
    secrets: [{ setting: 'DISCORD_BOT_TOKEN', label: 'Bot token', placeholder: 'Bot token from the Bot page' }],
    intro:
      'Create an application and bot at discord.com/developers, copy the bot token from its Bot page, and paste it here. No public address is needed and no privileged intent is required: JARVIS only listens to direct messages. Discord can read these messages.',
    noPrivateNote: 'Over Discord JARVIS never sends answers from your mail, calendar or files, and never asks for approvals. Look in the app for those.',
    pairInstruction: (code) => `Send /pair ${code} to your bot in a direct message from your own Discord account within 10 minutes.`,
    accountNoun: 'Discord account',
  },
  {
    id: 'sms',
    title: 'SMS',
    switchSetting: 'JARVIS_SMS',
    switchLabel: 'Use my Twilio number',
    secrets: [
      { setting: 'TWILIO_ACCOUNT_SID', label: 'Account SID', placeholder: 'AC…' },
      { setting: 'TWILIO_AUTH_TOKEN', label: 'Auth token', placeholder: '32 characters' },
      { setting: 'TWILIO_PHONE_NUMBER', label: 'Twilio number', placeholder: '+15551234567', plain: true },
      { setting: 'TWILIO_WEBHOOK_URL', label: 'Webhook address', placeholder: 'https://…/inbound/sms', plain: true },
    ],
    intro:
      'Text JARVIS from your own phone through your own Twilio number. Point the number\'s incoming-message webhook at the web address below, which must end in /inbound/sms and reach this computer through a relay or tunnel you set up. SMS is not encrypted, the sender can be faked, and Twilio charges for every message.',
    noPrivateNote: 'Over SMS JARVIS never sends answers from your mail, calendar or files, and never asks for approvals. Look in the app for those.',
    numbers: [
      {
        setting: 'JARVIS_SMS_MONTHLY_CAP',
        label: 'Messages JARVIS may send per month',
        fallback: '50',
        pattern: /^[1-9]\d{0,4}$/,
        hint: 'A whole number from 1 to 99999.',
        per: 'month',
      },
    ],
    testName: (u) => (u ? `Twilio account "${u}"` : 'your Twilio account'),
    pairInstruction: (code) => `Send /pair ${code} as a text message to your Twilio number from your own phone within 10 minutes.`,
    accountNoun: 'phone number',
  },
  {
    id: 'email',
    title: 'Email',
    switchSetting: 'JARVIS_EMAIL',
    switchLabel: 'Use a mailbox for JARVIS',
    secrets: [
      { setting: 'EMAIL_USERNAME', label: 'Email address', placeholder: 'jarvis@example.com', plain: true },
      { setting: 'EMAIL_PASSWORD', label: 'App password', placeholder: 'An app password, not your main one' },
      { setting: 'EMAIL_IMAP_SERVER', label: 'Incoming server (IMAP)', placeholder: 'imap.example.com', plain: true },
      { setting: 'EMAIL_SMTP_SERVER', label: 'Outgoing server (SMTP)', placeholder: 'smtp.example.com:587', plain: true },
    ],
    intro:
      'Email JARVIS from your own address. Use a mailbox made just for JARVIS (not your main one) with an app password you can revoke. JARVIS reads only new mail and never changes or deletes any. Email can be faked and is slow, so JARVIS ignores mail that fails its sender checks, answers only the address you pair, and only ever sends short answers.',
    noPrivateNote: 'Over email JARVIS never sends answers from your mail, calendar or files, and never asks for approvals. Look in the app for those.',
    numbers: [
      {
        setting: 'JARVIS_EMAIL_DAILY_CAP',
        label: 'Emails JARVIS may send per day',
        fallback: '50',
        pattern: /^[1-9]\d{0,2}$/,
        hint: 'A whole number from 1 to 999.',
        per: 'day',
      },
    ],
    testName: (u) => (u ? `mailbox ${u}` : 'your mailbox'),
    pairInstruction: (code) => `Email /pair ${code} to the JARVIS mailbox from your own address within 10 minutes.`,
    accountNoun: 'email address',
  },
  {
    id: 'whatsapp',
    title: 'WhatsApp',
    switchSetting: 'JARVIS_WHATSAPP',
    switchLabel: 'Use my WhatsApp business number',
    secrets: [
      { setting: 'WHATSAPP_ACCESS_TOKEN', label: 'Access token', placeholder: 'Permanent token from your Meta app' },
      { setting: 'WHATSAPP_PHONE_NUMBER_ID', label: 'Phone number id', placeholder: 'Digits, not the phone number', plain: true },
      { setting: 'WHATSAPP_APP_SECRET', label: 'App secret', placeholder: '32 characters' },
      { setting: 'WHATSAPP_VERIFY_TOKEN', label: 'Verify token', placeholder: 'A word you make up, 8 or more' },
    ],
    intro:
      'Message JARVIS on WhatsApp through your own Meta app and business number, which cannot also be in the normal WhatsApp app. In Meta, point the webhook at a public web address ending in /inbound/whatsapp that reaches this computer through a relay or tunnel you set up, and enter the same verify token there. Meta can read these messages and may charge for them. JARVIS only replies within 24 hours of your last message.',
    noPrivateNote: 'Over WhatsApp JARVIS never sends answers from your mail, calendar or files, and never asks for approvals. Look in the app for those.',
    numbers: [
      {
        setting: 'JARVIS_WHATSAPP_DAILY_CAP',
        label: 'Messages JARVIS may send per day',
        fallback: '100',
        pattern: /^[1-9]\d{0,4}$/,
        hint: 'A whole number from 1 to 99999.',
        per: 'day',
      },
    ],
    testName: (u) => (u ? `WhatsApp business "${u}"` : 'your WhatsApp number'),
    pairInstruction: (code) => `Send /pair ${code} to your business number from your own WhatsApp within 10 minutes.`,
    accountNoun: 'WhatsApp number',
  },
  {
    id: 'signal',
    title: 'Signal',
    switchSetting: 'JARVIS_SIGNAL',
    switchLabel: 'Use my Signal number',
    secrets: [
      { setting: 'SIGNAL_NUMBER', label: 'Signal number', placeholder: '+15551234567', plain: true },
      { setting: 'SIGNAL_API_URL', label: 'Signal API address', placeholder: 'http://localhost:8080', plain: true },
    ],
    intro:
      'Message JARVIS on Signal through a signal-cli REST API that you run yourself, with a Signal number you control (a second number is best). JARVIS never registers or links a number: you do that in signal-cli. The API address must be on this computer or your home network, and the API must run in normal or native mode, not json-rpc. Signal is end-to-end encrypted, but the API on this computer holds the messages.',
    noPrivateNote: 'Over Signal JARVIS never sends answers from your mail, calendar or files, and never asks for approvals. Look in the app for those.',
    numbers: [
      {
        setting: 'JARVIS_SIGNAL_DAILY_CAP',
        label: 'Messages JARVIS may send per day',
        fallback: '100',
        pattern: /^[1-9]\d{0,4}$/,
        hint: 'A whole number from 1 to 99999.',
        per: 'day',
      },
    ],
    testName: (u) => (u ? `Signal number ${u}` : 'your Signal number'),
    pairInstruction: (code) => `Send /pair ${code} to the JARVIS Signal number from your own Signal account within 10 minutes.`,
    accountNoun: 'Signal number',
  },
  {
    id: 'bluebubbles',
    title: 'iMessage',
    switchSetting: 'JARVIS_BLUEBUBBLES',
    switchLabel: 'Use my iMessage (BlueBubbles) server',
    secrets: [
      { setting: 'BLUEBUBBLES_URL', label: 'BlueBubbles server address', placeholder: 'http://192.168.1.20:1234', plain: true },
      { setting: 'BLUEBUBBLES_PASSWORD', label: 'BlueBubbles server password', placeholder: 'The password set in the BlueBubbles server' },
    ],
    intro:
      'Message JARVIS on iMessage through a BlueBubbles server that you run yourself on a Mac signed in to iMessage. The Mac must stay on and awake, and the server address must be on this computer or your home network unless it uses https. JARVIS never touches Messages directly. Only one-to-one iMessages from people you pair are answered; groups and plain SMS are ignored. Apple, the Mac and the server hold these messages.',
    noPrivateNote: 'Over iMessage JARVIS never sends answers from your mail, calendar or files, and never asks for approvals. Look in the app for those.',
    numbers: [
      {
        setting: 'JARVIS_BLUEBUBBLES_DAILY_CAP',
        label: 'Messages JARVIS may send per day',
        fallback: '100',
        pattern: /^[1-9]\d{0,4}$/,
        hint: 'A whole number from 1 to 99999.',
        per: 'day',
      },
    ],
    testName: (u) => (u ? `iMessage through ${u}` : 'your iMessage server'),
    pairInstruction: (code) => `Send /pair ${code} by iMessage to the Apple ID or number the BlueBubbles server uses, from your own iMessage account, within 10 minutes.`,
    accountNoun: 'iMessage account',
  },
  {
    id: 'feishu',
    title: 'Feishu / Lark',
    switchSetting: 'JARVIS_FEISHU',
    switchLabel: 'Use my Feishu / Lark app',
    secrets: [
      { setting: 'FEISHU_APP_ID', label: 'App ID', placeholder: 'cli_… from your app\'s credentials page' },
      { setting: 'FEISHU_APP_SECRET', label: 'App secret', placeholder: 'The app secret from the same page' },
      { setting: 'FEISHU_VERIFICATION_TOKEN', label: 'Verification token', placeholder: 'From the app\'s event subscriptions page' },
      { setting: 'FEISHU_ENCRYPT_KEY', label: 'Encrypt key', placeholder: 'From the same page' },
    ],
    intro:
      'Message JARVIS from Feishu or Lark through your own app. Only one-to-one chats with people you pair are answered; groups are ignored. Point the app\'s event request address at a public web address ending in /inbound/feishu (a relay or tunnel you set up). Feishu keeps these messages.',
    noPrivateNote: 'Over Feishu JARVIS never sends answers from your mail, calendar or files, and never asks for approvals. Look in the app for those.',
    numbers: [
      {
        setting: 'JARVIS_FEISHU_DAILY_CAP',
        label: 'Messages JARVIS may send per day',
        fallback: '100',
        pattern: /^[1-9]\d{0,4}$/,
        hint: 'A whole number from 1 to 99999.',
        per: 'day',
      },
    ],
    testName: () => 'your Feishu / Lark app',
    pairInstruction: (code) => `Send /pair ${code} to your JARVIS app in a one-to-one Feishu or Lark chat, from your own account, within 10 minutes.`,
    accountNoun: 'Feishu / Lark account',
  },
  {
    id: 'gmail',
    title: 'Gmail',
    switchSetting: 'JARVIS_GMAIL',
    switchLabel: 'Use a Gmail mailbox for JARVIS',
    secrets: [],
    signIn: true,
    intro:
      'Email JARVIS at a Gmail mailbox made just for it, not your main one, signed in with Google instead of an app password. JARVIS may read new mail and send replies from it, never change or delete any, and answers only addresses you pair. Email can be faked, so JARVIS never sends private answers or asks for approvals this way. Needs the Google OAuth client from Settings → Connectors first.',
    noPrivateNote: 'Over email JARVIS never sends answers from your mail, calendar or files, and never asks for approvals. Look in the app for those.',
    numbers: [
      {
        setting: 'JARVIS_GMAIL_DAILY_CAP',
        label: 'Emails JARVIS may send per day',
        fallback: '50',
        pattern: /^[1-9]\d{0,2}$/,
        hint: 'A whole number from 1 to 999.',
        per: 'day',
      },
    ],
    testName: (u) => (u ? `Gmail mailbox ${u}` : 'your Gmail mailbox'),
    pairInstruction: (code) => `Email /pair ${code} to the Gmail address you signed in with, from your own address, within 10 minutes. Use the code as the whole message.`,
    accountNoun: 'email address',
  },
  {
    id: 'google_chat',
    title: 'Google Chat',
    switchSetting: 'JARVIS_GOOGLE_CHAT',
    switchLabel: 'Use my Google Chat app',
    secrets: [
      { setting: 'GOOGLE_CHAT_SERVICE_ACCOUNT', label: 'Service-account key', placeholder: 'Paste the whole JSON key file of your Chat app\'s service account' },
      { setting: 'GOOGLE_CHAT_PROJECT_NUMBER', label: 'Project number', placeholder: 'The digits of your Google Cloud project number', plain: true },
    ],
    intro:
      'Message JARVIS from Google Chat through your own Chat app. Only direct messages from people you pair are answered; spaces are ignored. Point the app\'s HTTP endpoint at a public web address ending in /inbound/google_chat (a relay or tunnel you set up). Google keeps these messages.',
    noPrivateNote: 'Over Google Chat JARVIS never sends answers from your mail, calendar or files, and never asks for approvals. Look in the app for those.',
    numbers: [
      {
        setting: 'JARVIS_GOOGLE_CHAT_DAILY_CAP',
        label: 'Messages JARVIS may send per day',
        fallback: '100',
        pattern: /^[1-9]\d{0,4}$/,
        hint: 'A whole number from 1 to 99999.',
        per: 'day',
      },
    ],
    testName: () => 'your Google Chat app',
    pairInstruction: (code) => `Send /pair ${code} to your JARVIS app in a direct message on Google Chat, from your own account, within 10 minutes.`,
    accountNoun: 'Google Chat account',
  },
  {
    id: 'line',
    title: 'LINE',
    switchSetting: 'JARVIS_LINE',
    switchLabel: 'Use my LINE channel',
    secrets: [
      { setting: 'LINE_CHANNEL_SECRET', label: 'Channel secret', placeholder: 'The channel secret from the LINE Developers console (Basic settings)' },
      { setting: 'LINE_CHANNEL_ACCESS_TOKEN', label: 'Channel access token', placeholder: 'The long-lived channel access token (Messaging API tab)' },
    ],
    intro:
      'Message JARVIS from LINE through your own Messaging API channel. Only one-to-one chats with people you pair are answered; groups are ignored. Point the channel\'s webhook URL at a public web address ending in /inbound/line (a relay or tunnel you set up). LINE keeps these messages, and its free plan limits how many messages a bot may push each month.',
    noPrivateNote: 'Over LINE JARVIS never sends answers from your mail, calendar or files, and never asks for approvals. Look in the app for those.',
    numbers: [
      {
        setting: 'JARVIS_LINE_DAILY_CAP',
        label: 'Messages JARVIS may send per day',
        fallback: '50',
        pattern: /^[1-9]\d{0,4}$/,
        hint: 'A whole number from 1 to 99999.',
        per: 'day',
      },
    ],
    testName: () => 'your LINE channel',
    pairInstruction: (code) => `Send /pair ${code} to your JARVIS channel in a one-to-one LINE chat, from your own account, within 10 minutes.`,
    accountNoun: 'LINE account',
  },
  {
    id: 'matrix',
    title: 'Matrix',
    switchSetting: 'JARVIS_MATRIX',
    switchLabel: 'Use my Matrix bot account',
    secrets: [
      { setting: 'MATRIX_HOMESERVER', label: 'Homeserver address', placeholder: 'https://matrix.example.org', plain: true },
      { setting: 'MATRIX_ACCESS_TOKEN', label: 'Bot access token', placeholder: 'Paste the bot account\'s access token' },
    ],
    intro:
      'Message JARVIS on Matrix with a bot account you made on your own homeserver (a separate account, never your own). Only one-to-one rooms with people you pair are answered; group rooms are ignored. Invite the bot to a direct message and it joins. End-to-end encrypted rooms are not supported, so turn encryption off for that room. Your homeserver sees these messages.',
    noPrivateNote: 'Over Matrix JARVIS never sends answers from your mail, calendar or files, and never asks for approvals. Look in the app for those.',
    numbers: [
      {
        setting: 'JARVIS_MATRIX_DAILY_CAP',
        label: 'Messages JARVIS may send per day',
        fallback: '100',
        pattern: /^[1-9]\d{0,4}$/,
        hint: 'A whole number from 1 to 99999.',
        per: 'day',
      },
    ],
    testName: (u) => (u ? `Matrix account ${u}` : 'your Matrix bot account'),
    pairInstruction: (code) => `Send /pair ${code} to the JARVIS bot in a direct message on Matrix, from your own account, within 10 minutes.`,
    accountNoun: 'Matrix account',
  },
  {
    id: 'messenger',
    title: 'Messenger',
    switchSetting: 'JARVIS_MESSENGER',
    switchLabel: 'Use my Facebook Page on Messenger',
    secrets: [
      { setting: 'MESSENGER_APP_SECRET', label: 'App secret', placeholder: 'The app secret from your Meta app (App settings, Basic)' },
      { setting: 'MESSENGER_PAGE_ACCESS_TOKEN', label: 'Page access token', placeholder: 'The access token for your Facebook Page' },
      { setting: 'MESSENGER_VERIFY_TOKEN', label: 'Verify token', placeholder: 'A word you make up and also type in the Meta webhook settings' },
    ],
    intro:
      'Message JARVIS from Messenger through your own Meta app and Facebook Page. Only people you pair are answered. Point the app\'s webhook at a public web address ending in /inbound/messenger (a relay or tunnel you set up). Meta keeps these messages, JARVIS can only reply within 24 hours of your last message, and live use needs Meta\'s app review.',
    noPrivateNote: 'Over Messenger JARVIS never sends answers from your mail, calendar or files, and never asks for approvals. Look in the app for those.',
    numbers: [
      {
        setting: 'JARVIS_MESSENGER_DAILY_CAP',
        label: 'Messages JARVIS may send per day',
        fallback: '100',
        pattern: /^[1-9]\d{0,4}$/,
        hint: 'A whole number from 1 to 99999.',
        per: 'day',
      },
    ],
    testName: (u) => (u ? `the Page ${u}` : 'your Facebook Page'),
    pairInstruction: (code) => `Send /pair ${code} to your Page on Messenger, from your own account, within 10 minutes.`,
    accountNoun: 'Messenger account',
  },
]

export const channelCard = (id: string) => CHANNEL_CARDS.find((c) => c.id === id)

/** The private-answers switch as the status reports it. */
export function privateAnswers(spec: ChannelCardSpec, st: { privateTelegram?: boolean; privateSlack?: boolean }): boolean {
  if (!spec.privateSetting) return false
  const v = spec.id === 'slack' ? st.privateSlack : st.privateTelegram
  return typeof v === 'boolean' ? v : (spec.privateDefault ?? false)
}

/** A typed number is saved only when it is valid; null otherwise. */
export function numberPatch(n: ChannelNumber, typed: string): Record<string, string> | null {
  const v = typed.trim()
  return n.pattern.test(v) ? { [n.setting]: v } : null
}

/** "12 of 50 sent this month" (or today), or just the limit when the count is not known. */
export function usageNote(
  ch: { cap?: number; sentThisMonth?: number | null; sentToday?: number | null } | undefined,
  per: 'day' | 'month' = 'month',
): string {
  if (!ch || typeof ch.cap !== 'number') return ''
  const sent = per === 'day' ? ch.sentToday : ch.sentThisMonth
  const when = per === 'day' ? 'today' : 'this month'
  return typeof sent === 'number'
    ? `${sent} of ${ch.cap} messages sent ${when}.`
    : `Limit: ${ch.cap} messages a ${per}.`
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * Email only: what the mailbox check has been doing, from the channel health.
 * Counts are of mail that was set aside, never of anything that was acted on.
 */
export function mailHealthNote(h: ChannelHealthMail | null | undefined): string {
  if (!h || typeof h.dropped !== 'number') return ''
  const parts: string[] = []
  if (h.lastAuth?.verdict) parts.push(`Last sender check: ${h.lastAuth.verdict}.`)
  parts.push(`${plural(h.dropped, 'message', 'messages')} ignored so far`
    + (h.authFailed ? ` (${h.authFailed} failed the sender check)` : '')
    + (h.automated ? `, ${plural(h.automated, 'automated one', 'automated ones')} skipped` : '') + '.')
  return parts.join(' ')
}

export type ChannelHealthMail = {
  dropped?: number
  authFailed?: number
  automated?: number
  lastAuth?: { verdict?: string; at?: number }
}

/** A token field the owner has typed into is saved only when it is not blank. */
export function tokenPatch(secret: ChannelSecret, typed: string): Record<string, string> | null {
  const v = typed.trim()
  return v ? { [secret.setting]: v } : null
}

/** Removing a channel's credentials clears every one of its tokens. */
export function clearPatch(spec: ChannelCardSpec): Record<string, string> {
  return Object.fromEntries(spec.secrets.map((s) => [s.setting, '']))
}

export const privatePatch = (spec: ChannelCardSpec, on: boolean): Record<string, string> =>
  spec.privateSetting ? { [spec.privateSetting]: on ? '1' : '0' } : {}

export const switchPatch = (spec: ChannelCardSpec, on: boolean) => ({ [spec.switchSetting]: on ? '1' : '0' })

/** The one-line state under the intro. */
export function runningNote(
  masterOn: boolean,
  ch: { on?: boolean; tokenSet?: boolean; running?: boolean; health?: { lastError?: string } | null } | undefined,
  spec: ChannelCardSpec,
): string {
  const parts: string[] = []
  if (ch?.running) parts.push('Running.')
  else if (masterOn && ch?.on && !ch.tokenSet && spec.signIn) parts.push('Needs a Google sign-in.')
  else if (masterOn && ch?.on && !ch.tokenSet) parts.push(spec.secrets.length > 2 ? 'Needs every field below.' : spec.secrets.length > 1 ? 'Needs both tokens.' : 'Needs a token.')
  if (ch?.health?.lastError) parts.push(`Last problem: ${ch.health.lastError}`)
  return parts.join(' ')
}

/** What the Gmail card's sign-in line says, from the status the bridge sends. */
export function signInNote(
  ch: { tokenSet?: boolean; signIn?: { available?: boolean; signingIn?: boolean; state?: string; detail?: string }; health?: { mailbox?: string } | null } | undefined,
): string {
  const g = ch?.signIn
  if (!g || g.available === false) return 'Gmail sign-in is not available in this version.'
  if (g.signingIn) return 'Waiting for you to finish signing in on Google\'s page.'
  if (ch?.tokenSet) return `Signed in${ch.health?.mailbox ? ` as ${ch.health.mailbox}` : ''}.`
  if (g.state === 'attention' && g.detail) return g.detail
  return 'Not signed in.'
}
