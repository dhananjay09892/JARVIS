// Settings → Channels (C101): the per-channel card data matches the bridge's
// settings registry and channel service, and the Slack card's pairing round
// trip works against the real service with a fake adapter. No network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CHANNEL_CARDS,
  channelCard,
  clearPatch,
  privateAnswers,
  privatePatch,
  runningNote,
  switchPatch,
  numberPatch,
  tokenPatch,
  usageNote,
  mailHealthNote,
  signInNote,
} from './channelsView.ts'
// @ts-expect-error plain JS bridge modules, no type declarations
import { CHANNEL_SWITCHES } from '../../bridge/channels/service.mjs'
// @ts-expect-error plain JS bridge modules, no type declarations
import { REGISTRY } from '../../bridge/settings-registry.mjs'

const registryIds = new Set(
  (Array.isArray(REGISTRY) ? REGISTRY : Object.values(REGISTRY ?? {})).map((s: { id: string }) => s.id),
)
const slack = channelCard('slack')!
const telegram = channelCard('telegram')!
const sms = channelCard('sms')!
const discord = channelCard('discord')!
const email = channelCard('email')!

test('every card names a channel the bridge knows and settings it registers', () => {
  assert.deepEqual(CHANNEL_CARDS.map((c) => c.id).sort(), Object.keys(CHANNEL_SWITCHES).sort())
  for (const c of CHANNEL_CARDS) {
    assert.equal(c.switchSetting, CHANNEL_SWITCHES[c.id])
    for (const id of [c.switchSetting, c.privateSetting, ...(c.numbers ?? []).map((n) => n.setting), ...c.secrets.map((s) => s.setting)].filter(Boolean) as string[]) {
      assert.ok(registryIds.has(id), `${id} is in the settings registry`)
    }
  }
})

test('Slack needs two tokens and clearing removes both', () => {
  assert.deepEqual(slack.secrets.map((s) => s.setting), ['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN'])
  assert.deepEqual(clearPatch(slack), { SLACK_BOT_TOKEN: '', SLACK_APP_TOKEN: '' })
  assert.deepEqual(clearPatch(telegram), { TELEGRAM_BOT_TOKEN: '' })
})

test('a token is saved trimmed, and a blank field saves nothing', () => {
  assert.deepEqual(tokenPatch(slack.secrets[0], '  xoxb-1  '), { SLACK_BOT_TOKEN: 'xoxb-1' })
  assert.equal(tokenPatch(slack.secrets[1], '   '), null)
})

test('switch patches are 1 or 0', () => {
  assert.deepEqual(switchPatch(slack, true), { JARVIS_SLACK: '1' })
  assert.deepEqual(privatePatch(slack, false), { JARVIS_CHANNEL_PRIVATE_SLACK: '0' })
})

test('private answers default: Telegram on, Slack off, and the status wins', () => {
  assert.equal(privateAnswers(telegram, {}), true)
  assert.equal(privateAnswers(slack, {}), false)
  assert.equal(privateAnswers(slack, { privateSlack: true }), true)
  assert.equal(privateAnswers(telegram, { privateTelegram: false }), false)
})

test('the pairing text is the /pair command with the code, per app', () => {
  assert.match(slack.pairInstruction('ABC123'), /\/pair ABC123/)
  assert.match(slack.pairInstruction('ABC123'), /Slack/)
  assert.match(telegram.pairInstruction('ABC123'), /Telegram/)
})

test('the state note says what is missing and the last problem', () => {
  assert.equal(runningNote(true, { on: true, tokenSet: false, running: false }, slack), 'Needs both tokens.')
  assert.equal(runningNote(true, { on: true, tokenSet: false, running: false }, telegram), 'Needs a token.')
  assert.equal(runningNote(false, { on: true, tokenSet: false }, slack), '')
  assert.equal(runningNote(true, { running: true, health: { lastError: 'invalid_auth' } }, slack), 'Running. Last problem: invalid_auth')
  assert.equal(runningNote(true, undefined, slack), '')
})

test('SMS card: four fields, cleared together, no private-answers switch', () => {
  assert.deepEqual(sms.secrets.map((s) => s.setting), ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER', 'TWILIO_WEBHOOK_URL'])
  assert.deepEqual(clearPatch(sms), { TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '', TWILIO_PHONE_NUMBER: '', TWILIO_WEBHOOK_URL: '' })
  assert.deepEqual(switchPatch(sms, true), { JARVIS_SMS: '1' })
  assert.equal(sms.privateSetting, undefined)
  assert.deepEqual(privatePatch(sms, true), {}, 'nothing can turn private answers on for SMS')
  assert.equal(privateAnswers(sms, { privateTelegram: true, privateSlack: true }), false)
  assert.equal(tokenPatch(sms.secrets[0], '  '), null)
  assert.deepEqual(tokenPatch(sms.secrets[2], ' +15551234567 '), { TWILIO_PHONE_NUMBER: '+15551234567' })
  assert.match(sms.pairInstruction('ABCD2345'), /\/pair ABCD2345/)
})

test('SMS card: the cap is saved only when it is a valid whole number, and matches the registry', () => {
  const cap = sms.numbers![0]
  assert.equal(numberPatch(cap, '0'), null)
  assert.equal(numberPatch(cap, '-3'), null)
  assert.equal(numberPatch(cap, '12.5'), null)
  assert.equal(numberPatch(cap, '100000'), null)
  assert.equal(numberPatch(cap, ''), null)
  assert.deepEqual(numberPatch(cap, ' 80 '), { JARVIS_SMS_MONTHLY_CAP: '80' })
  const reg = (Array.isArray(REGISTRY) ? REGISTRY : Object.values(REGISTRY)).find((r: { id: string }) => r.id === cap.setting) as { pattern: RegExp; default: string }
  assert.equal(reg.pattern.source, cap.pattern.source)
  assert.equal(reg.default, cap.fallback)
})

test('SMS card shows the count against the cap, or just the cap when it is not running', () => {
  assert.equal(usageNote({ cap: 50, sentThisMonth: 12 }), '12 of 50 messages sent this month.')
  assert.equal(usageNote({ cap: 50, sentThisMonth: null }), 'Limit: 50 messages a month.')
  assert.equal(usageNote(undefined), '')
  assert.match(runningNote(true, { on: true, tokenSet: false }, sms), /every field/)
})

test('Discord has one token, no private-answers switch and a plain pairing line', () => {
  assert.deepEqual(clearPatch(discord), { DISCORD_BOT_TOKEN: '' })
  assert.equal(discord.privateSetting, undefined)
  assert.ok(discord.noPrivateNote)
  assert.match(discord.pairInstruction('ABC123'), /\/pair ABC123/)
  assert.equal(privateAnswers(discord, {}), false)
})

test('Email card: four fields cleared together, no private answers, daily cap matches the registry', () => {
  assert.deepEqual(email.secrets.map((s) => s.setting), ['EMAIL_USERNAME', 'EMAIL_PASSWORD', 'EMAIL_IMAP_SERVER', 'EMAIL_SMTP_SERVER'])
  assert.deepEqual(clearPatch(email), { EMAIL_USERNAME: '', EMAIL_PASSWORD: '', EMAIL_IMAP_SERVER: '', EMAIL_SMTP_SERVER: '' })
  assert.deepEqual(switchPatch(email, true), { JARVIS_EMAIL: '1' })
  assert.equal(email.privateSetting, undefined)
  assert.deepEqual(privatePatch(email, true), {}, 'nothing can turn private answers on for email')
  assert.equal(privateAnswers(email, { privateTelegram: true, privateSlack: true }), false)
  assert.match(email.noPrivateNote ?? '', /never sends answers from your mail/)
  assert.match(email.intro, /can be faked/)
  // only the password is hidden; nothing is ever read back
  assert.deepEqual(email.secrets.filter((s) => !s.plain).map((s) => s.setting), ['EMAIL_PASSWORD'])
  assert.deepEqual(tokenPatch(email.secrets[1], ' app-password-1 '), { EMAIL_PASSWORD: 'app-password-1' })
  assert.equal(tokenPatch(email.secrets[0], '   '), null)
  assert.match(email.pairInstruction('ABCD2345'), /\/pair ABCD2345/)
  assert.equal(email.testName!('…@example.com'), 'mailbox …@example.com')
  assert.equal(email.testName!(undefined), 'your mailbox')

  const cap = email.numbers![0]
  assert.equal(cap.per, 'day')
  for (const bad of ['0', '-1', '1.5', '1000', '', 'abc']) assert.equal(numberPatch(cap, bad), null, bad)
  assert.deepEqual(numberPatch(cap, ' 25 '), { JARVIS_EMAIL_DAILY_CAP: '25' })
  const reg = (Array.isArray(REGISTRY) ? REGISTRY : Object.values(REGISTRY)).find((r: { id: string }) => r.id === cap.setting) as { pattern: RegExp; default: string }
  assert.equal(reg.pattern.source, cap.pattern.source)
  assert.equal(reg.default, cap.fallback)
})

test('Email card shows sent today against the daily cap, and what was set aside', () => {
  assert.equal(usageNote({ cap: 50, sentToday: 3 }, 'day'), '3 of 50 messages sent today.')
  assert.equal(usageNote({ cap: 50, sentToday: null }, 'day'), 'Limit: 50 messages a day.')
  assert.equal(usageNote({ cap: 50, sentThisMonth: 3 }, 'day'), 'Limit: 50 messages a day.', 'a monthly count is not shown as a daily one')
  assert.equal(mailHealthNote(null), '')
  assert.equal(mailHealthNote({}), '')
  assert.equal(
    mailHealthNote({ dropped: 1, authFailed: 1, lastAuth: { verdict: 'fail' } }),
    'Last sender check: fail. 1 message ignored so far (1 failed the sender check).',
  )
  assert.equal(mailHealthNote({ dropped: 5, authFailed: 0, automated: 2 }), '5 messages ignored so far, 2 automated ones skipped.')
  assert.match(runningNote(true, { on: true, tokenSet: false }, email), /every field/)
  assert.match(runningNote(true, { on: true, tokenSet: true, running: true, health: { lastError: 'login failed' } }, email), /Last problem: login failed/)
})

test('WhatsApp card: four fields cleared together, no private answers, daily cap matches the registry', () => {
  const whatsapp = channelCard('whatsapp')!
  const fields = ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN']
  assert.deepEqual(whatsapp.secrets.map((s) => s.setting), fields)
  assert.deepEqual(clearPatch(whatsapp), Object.fromEntries(fields.map((f) => [f, ''])))
  // only the id is shown while typing; nothing is ever read back
  assert.deepEqual(whatsapp.secrets.filter((s) => s.plain).map((s) => s.setting), ['WHATSAPP_PHONE_NUMBER_ID'])
  assert.deepEqual(switchPatch(whatsapp, true), { JARVIS_WHATSAPP: '1' })
  assert.deepEqual(privatePatch(whatsapp, true), {}, 'nothing can turn private answers on for WhatsApp')
  assert.match(whatsapp.noPrivateNote ?? '', /never sends answers from your mail/)
  assert.match(whatsapp.intro, /\/inbound\/whatsapp/)
  assert.match(whatsapp.pairInstruction('ABCD2345'), /\/pair ABCD2345/)
  assert.equal(whatsapp.testName!('Home'), 'WhatsApp business "Home"')
  assert.equal(whatsapp.testName!(undefined), 'your WhatsApp number')

  const cap = whatsapp.numbers![0]
  assert.equal(cap.per, 'day')
  assert.deepEqual(numberPatch(cap, ' 25 '), { JARVIS_WHATSAPP_DAILY_CAP: '25' })
  const reg = (Array.isArray(REGISTRY) ? REGISTRY : Object.values(REGISTRY)).find((r: { id: string }) => r.id === cap.setting) as { pattern: RegExp; default: string }
  assert.equal(reg.pattern.source, cap.pattern.source)
  assert.equal(reg.default, cap.fallback)
})

test('Signal card: number and API address cleared together, no private answers, daily cap matches the registry', () => {
  const signal = channelCard('signal')!
  const fields = ['SIGNAL_NUMBER', 'SIGNAL_API_URL']
  assert.deepEqual(signal.secrets.map((s) => s.setting), fields)
  assert.deepEqual(clearPatch(signal), Object.fromEntries(fields.map((f) => [f, ''])))
  assert.deepEqual(switchPatch(signal, true), { JARVIS_SIGNAL: '1' })
  assert.deepEqual(privatePatch(signal, true), {}, 'nothing can turn private answers on for Signal')
  assert.match(signal.noPrivateNote ?? '', /never sends answers from your mail/)
  assert.match(signal.intro, /normal or native mode/)
  assert.match(signal.pairInstruction('ABCD2345'), /\/pair ABCD2345/)
  assert.equal(signal.testName!('+15551234567'), 'Signal number +15551234567')
  assert.equal(signal.testName!(undefined), 'your Signal number')
  assert.equal(tokenPatch(signal.secrets[1], ' http://localhost:8080 ')?.SIGNAL_API_URL, 'http://localhost:8080')
  assert.equal(runningNote(true, { on: true, tokenSet: false }, signal), 'Needs both tokens.')

  const cap = signal.numbers![0]
  assert.equal(cap.per, 'day')
  assert.deepEqual(numberPatch(cap, ' 25 '), { JARVIS_SIGNAL_DAILY_CAP: '25' })
  assert.equal(numberPatch(cap, '0'), null)
  assert.equal(usageNote({ cap: 100, sentToday: 3 }, cap.per), '3 of 100 messages sent today.')
  const reg = (Array.isArray(REGISTRY) ? REGISTRY : Object.values(REGISTRY)).find((r: { id: string }) => r.id === cap.setting) as { pattern: RegExp; default: string }
  assert.equal(reg.pattern.source, cap.pattern.source)
  assert.equal(reg.default, cap.fallback)
})

test('iMessage card: address and password cleared together, no private answers, daily cap matches the registry', () => {
  const card = channelCard('bluebubbles')!
  const fields = ['BLUEBUBBLES_URL', 'BLUEBUBBLES_PASSWORD']
  assert.deepEqual(card.secrets.map((s) => s.setting), fields)
  assert.deepEqual(card.secrets.filter((s) => s.plain).map((s) => s.setting), ['BLUEBUBBLES_URL'], 'the password is shown as dots')
  assert.deepEqual(clearPatch(card), Object.fromEntries(fields.map((f) => [f, ''])))
  assert.deepEqual(switchPatch(card, true), { JARVIS_BLUEBUBBLES: '1' })
  assert.deepEqual(privatePatch(card, true), {}, 'nothing can turn private answers on for iMessage')
  assert.match(card.noPrivateNote ?? '', /never sends answers from your mail/)
  assert.match(card.intro, /Mac must stay on/)
  assert.match(card.pairInstruction('ABCD2345'), /\/pair ABCD2345/)
  assert.equal(card.testName!('BlueBubbles server'), 'iMessage through BlueBubbles server')
  assert.equal(card.testName!(undefined), 'your iMessage server')
  assert.equal(tokenPatch(card.secrets[0], ' http://192.168.1.20:1234 ')?.BLUEBUBBLES_URL, 'http://192.168.1.20:1234')
  assert.equal(tokenPatch(card.secrets[1], '   '), null)
  assert.equal(runningNote(true, { on: true, tokenSet: false }, card), 'Needs both tokens.')

  const cap = card.numbers![0]
  assert.equal(cap.per, 'day')
  assert.deepEqual(numberPatch(cap, ' 25 '), { JARVIS_BLUEBUBBLES_DAILY_CAP: '25' })
  assert.equal(numberPatch(cap, '0'), null)
  assert.equal(usageNote({ cap: 100, sentToday: 3 }, cap.per), '3 of 100 messages sent today.')
  const reg = (Array.isArray(REGISTRY) ? REGISTRY : Object.values(REGISTRY)).find((r: { id: string }) => r.id === cap.setting) as { pattern: RegExp; default: string }
  assert.equal(reg.pattern.source, cap.pattern.source)
  assert.equal(reg.default, cap.fallback)
  for (const id of [card.switchSetting, ...fields]) assert.ok((Array.isArray(REGISTRY) ? REGISTRY : Object.values(REGISTRY)).some((r: { id: string }) => r.id === id), `${id} is in the registry`)
})

test('Gmail card: signs in with Google instead of tokens, nothing to clear, and the notes follow the status', () => {
  const gmail = channelCard('gmail')!
  assert.equal(gmail.signIn, true)
  assert.deepEqual(gmail.secrets, [])
  assert.deepEqual(clearPatch(gmail), {})
  assert.deepEqual(switchPatch(gmail, true), { JARVIS_GMAIL: '1' })
  assert.deepEqual(numberPatch(gmail.numbers![0], ' 30 '), { JARVIS_GMAIL_DAILY_CAP: '30' })
  assert.equal(numberPatch(gmail.numbers![0], '1000'), null)
  assert.match(gmail.pairInstruction('ABCD2345'), /\/pair ABCD2345/)
  assert.equal(runningNote(true, { on: true, tokenSet: false, running: false }, gmail), 'Needs a Google sign-in.')
  assert.equal(signInNote({ tokenSet: false, signIn: { available: true } }), 'Not signed in.')
  assert.match(signInNote({ tokenSet: false, signIn: { available: true, signingIn: true } }), /Waiting/)
  assert.equal(signInNote({ tokenSet: true, signIn: { available: true }, health: { mailbox: '…@example.com' } }), 'Signed in as …@example.com.')
  assert.equal(signInNote({ tokenSet: false, signIn: { available: true, state: 'attention', detail: 'You did not give every permission.' } }), 'You did not give every permission.')
  assert.match(signInNote(undefined), /not available/)
})

test('Matrix card: address and token cleared together, no private answers, daily cap matches the registry', () => {
  const matrix = channelCard('matrix')!
  const fields = ['MATRIX_HOMESERVER', 'MATRIX_ACCESS_TOKEN']
  assert.deepEqual(matrix.secrets.map((s) => s.setting), fields)
  assert.deepEqual(clearPatch(matrix), Object.fromEntries(fields.map((f) => [f, ''])))
  assert.deepEqual(switchPatch(matrix, true), { JARVIS_MATRIX: '1' })
  assert.deepEqual(privatePatch(matrix, true), {}, 'nothing can turn private answers on for Matrix')
  assert.match(matrix.noPrivateNote ?? '', /never sends answers from your mail/)
  assert.match(matrix.intro, /not supported/)
  assert.match(matrix.pairInstruction('ABCD2345'), /\/pair ABCD2345/)
  assert.equal(matrix.testName!('@jarvis'), 'Matrix account @jarvis')
  assert.equal(matrix.testName!(undefined), 'your Matrix bot account')
  assert.equal(tokenPatch(matrix.secrets[0], ' https://matrix.example.org ')?.MATRIX_HOMESERVER, 'https://matrix.example.org')

  const cap = matrix.numbers![0]
  assert.deepEqual(numberPatch(cap, ' 25 '), { JARVIS_MATRIX_DAILY_CAP: '25' })
  const reg = (Array.isArray(REGISTRY) ? REGISTRY : Object.values(REGISTRY)).find((r: { id: string }) => r.id === cap.setting) as { pattern: RegExp; default: string }
  assert.equal(reg.pattern.source, cap.pattern.source)
  assert.equal(reg.default, cap.fallback)
})

test('Messenger card: three secrets cleared together, no private answers, daily cap matches the registry', () => {
  const messenger = channelCard('messenger')!
  const fields = ['MESSENGER_APP_SECRET', 'MESSENGER_PAGE_ACCESS_TOKEN', 'MESSENGER_VERIFY_TOKEN']
  assert.deepEqual(messenger.secrets.map((s) => s.setting), fields)
  assert.deepEqual(clearPatch(messenger), Object.fromEntries(fields.map((f) => [f, ''])))
  assert.deepEqual(switchPatch(messenger, true), { JARVIS_MESSENGER: '1' })
  assert.deepEqual(privatePatch(messenger, true), {}, 'nothing can turn private answers on for Messenger')
  assert.match(messenger.noPrivateNote ?? '', /never sends answers from your mail/)
  assert.match(messenger.pairInstruction('ABCD2345'), /\/pair ABCD2345/)
  assert.equal(messenger.testName!('My Page'), 'the Page My Page')
  assert.equal(messenger.testName!(undefined), 'your Facebook Page')

  const cap = messenger.numbers![0]
  assert.deepEqual(numberPatch(cap, ' 25 '), { JARVIS_MESSENGER_DAILY_CAP: '25' })
  const reg = (Array.isArray(REGISTRY) ? REGISTRY : Object.values(REGISTRY)).find((r: { id: string }) => r.id === cap.setting) as { pattern: RegExp; default: string }
  assert.equal(reg.pattern.source, cap.pattern.source)
  assert.equal(reg.default, cap.fallback)
  for (const id of [messenger.switchSetting, ...fields]) assert.ok((Array.isArray(REGISTRY) ? REGISTRY : Object.values(REGISTRY)).some((r: { id: string }) => r.id === id), `${id} is in the registry`)
})
