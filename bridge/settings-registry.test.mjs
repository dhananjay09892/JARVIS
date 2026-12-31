import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.JARVIS_HOME = mkdtempSync(join(tmpdir(), 'jarvis-registry-'))
const { REGISTRY, SECTIONS, checkRegistry, isValid, settingDef, settingDefault, settingsSchema } =
  await import('./settings-registry.mjs')
const { updateSettings, publicSettings, setting, useSecretVault } = await import('./settings.mjs')
const { createVault, memoryBackend } = await import('./secrets.mjs')
// Secrets go to the OS store; the tests use an in-memory one (Q20).
useSecretVault(createVault(memoryBackend()))

// Plan 39: the tests follow from the registry, so a new entry is tested by
// being declared. Every loop below covers every setting there is.

/** A valid value for a setting that differs from its default. */
function sample(def) {
  if (def.type === 'enum') return def.options.find((o) => o !== def.default)
  if (def.type === 'boolean') return def.default === '1' ? '0' : '1'
  if (def.type === 'secret') {
    const v = ['test-secret-1234567890', 'sk-ant-test-secret-1234567890', '123456789:AAHfakeTokenForTestsOnly_abcdefghijklmn', ['xoxb', '1234567890', 'fakeTokenForTestsOnly'].join('-'), ['xapp', '1', 'A0FAKE', '1234567890', 'fakeTokenForTestsOnly'].join('-'), `AC${'1234abcd'.repeat(4)}`, ['MTIzNDU2Nzg5MDEyMzQ1Njc4OQ', 'GabcDe', 'fakeTokenForTestsOnly_0123456789'].join('.'), JSON.stringify({ type: 'service_account', client_email: 'jarvis@test-project-1.iam.gserviceaccount.com', note: 'x'.repeat(100) }), '0123456789abcdef0123456789abcdef', '+15551234567', 'http://localhost:8080', 'https://example.test/inbound/sms', 'https://matrix.example.test', 'jarvis@example.com', 'EAAGfakeTokenForTestsOnly0123456789', '123456789012345', 'verify_token_1', ['cli', 'a1b2c3d4e5f6'].join('_'), 'fakeLineTokenForTestsOnly0123456789abcdefghij='].find((x) => isValid(def, x))
    assert.ok(v, `no sample for ${def.id}`)
    return v
  }
  // Strings whose shape a suffix would break (a time window).
  if (def.id === 'JARVIS_QUIET_HOURS') return '23:00-06:30'
  if (def.id === 'JARVIS_BRIEFING_TIME') return '07:30'
  if (def.id === 'JARVIS_CHANNEL_LIMITS') return '10/min,100/day'
  if (def.id === 'JARVIS_SMS_MONTHLY_CAP' || def.id === 'JARVIS_WHATSAPP_DAILY_CAP' || def.id === 'JARVIS_SIGNAL_DAILY_CAP' || def.id === 'JARVIS_BLUEBUBBLES_DAILY_CAP' || def.id === 'JARVIS_FEISHU_DAILY_CAP' || def.id === 'JARVIS_GOOGLE_CHAT_DAILY_CAP' || def.id === 'JARVIS_LINE_DAILY_CAP' || def.id === 'JARVIS_MATRIX_DAILY_CAP' || def.id === 'JARVIS_MESSENGER_DAILY_CAP') return '75'
  if (def.id === 'JARVIS_GMAIL_DAILY_CAP') return '20'
  if (def.id === 'JARVIS_EMAIL_DAILY_CAP') return '20'
  if (def.id === 'JARVIS_EMAIL_POLL_SECONDS' || def.id === 'JARVIS_GMAIL_POLL_SECONDS') return '90'
  if (def.id === 'JARVIS_MEETINGS_KEEP_DAYS') return '14'
  if (def.id === 'JARVIS_CONTEXT_TOKENS') return '350'
  if (def.id === 'JARVIS_AGENTS_BUDGET') return '10 calls, 5 min, $0.50'
  if (def.id === 'JARVIS_MISSIONS_BUDGET') return '10 calls, 5 min, $0.50'
  if (def.id === 'JARVIS_MISSIONS_TOKENS') return '20000'
  if (def.id === 'JARVIS_AGENT_SWITCHES') return 'researcher=off'
  if (def.id === 'JARVIS_SKILL_SWITCHES') return 'focus-mode=off'
  if (def.id === 'JARVIS_KNOWLEDGE_FOLDERS') return 'C:\\Notes|cloud'
  if (def.id === 'JARVIS_HOME_ASSISTANT_URL') return 'http://homeassistant.local:8123'
  if (def.id === 'JARVIS_HOME_ASSISTANT_ENTITIES') return 'light.kitchen,switch.fan'
  if (def.id === 'JARVIS_WATCHES') return 'github repo=acme/api; rss words=claude'
  // A string: the default with a suffix still fits the shapes used today.
  const v = `${def.default}-x`.slice(-40)
  assert.ok(isValid(def, v), `no sample for ${def.id}`)
  return v
}

test('the registry passes its own rules', () => {
  assert.deepEqual(checkRegistry(REGISTRY), [])
  assert.ok(Object.isFrozen(REGISTRY) && REGISTRY.every(Object.isFrozen))
})

test('every setting that existed before the registry is declared', () => {
  const ids = REGISTRY.map((d) => d.id).sort()
  assert.deepEqual(ids, [
    'ANTHROPIC_API_KEY', 'ELEVENLABS_API_KEY', 'JARVIS_ALLOW_WRITES', 'JARVIS_AUDIT', 'JARVIS_CLAUDE_AUTH', 'JARVIS_EFFORT',
    'JARVIS_MODEL', 'JARVIS_TRACES', 'JARVIS_VOICE_ID',
    'JARVIS_WAKE_SENSITIVITY', 'JARVIS_WAKE_WORD', 'setupDone',
  ].concat(['JARVIS_BRAIN', 'JARVIS_OPENAI_AUTH', 'JARVIS_OPENAI_MODEL', 'OPENAI_API_KEY'])
    .concat(['JARVIS_QUICK_START', 'JARVIS_REFLEXES'])
    .concat(['JARVIS_ROUTING', 'JARVIS_FAST_MODEL'])
    .concat(['JARVIS_LANG_PRIMARY', 'JARVIS_LANG_SECONDARY', 'JARVIS_REPLY_LANGUAGE', 'JARVIS_TEXT_SCRIPT'])
    .concat(['JARVIS_SETUP_METRICS'])
    .concat(['JARVIS_SPEAKER_ID'])
    .concat(['JARVIS_ALERTS', 'JARVIS_QUIET_HOURS'])
    .concat(['JARVIS_BRIEFING', 'JARVIS_BRIEFING_MAIL'])
    .concat(['JARVIS_BRIEFING_TIME'])
    .concat(['JARVIS_CHANNELS', 'JARVIS_TELEGRAM', 'TELEGRAM_BOT_TOKEN', 'JARVIS_CHANNEL_PRIVATE_TELEGRAM', 'JARVIS_SLACK', 'SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN', 'JARVIS_CHANNEL_PRIVATE_SLACK', 'JARVIS_DISCORD', 'DISCORD_BOT_TOKEN', 'JARVIS_SMS', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER', 'TWILIO_WEBHOOK_URL', 'JARVIS_SMS_MONTHLY_CAP', 'JARVIS_EMAIL', 'EMAIL_USERNAME', 'EMAIL_PASSWORD', 'EMAIL_IMAP_SERVER', 'EMAIL_SMTP_SERVER', 'JARVIS_EMAIL_DAILY_CAP', 'JARVIS_EMAIL_POLL_SECONDS', 'JARVIS_WHATSAPP', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN', 'JARVIS_WHATSAPP_DAILY_CAP', 'JARVIS_SIGNAL', 'SIGNAL_NUMBER', 'SIGNAL_API_URL', 'JARVIS_SIGNAL_DAILY_CAP', 'JARVIS_BLUEBUBBLES', 'BLUEBUBBLES_URL', 'BLUEBUBBLES_PASSWORD', 'JARVIS_BLUEBUBBLES_DAILY_CAP', 'JARVIS_GMAIL', 'JARVIS_GMAIL_DAILY_CAP', 'JARVIS_GMAIL_POLL_SECONDS', 'JARVIS_CHANNEL_LIMITS', 'JARVIS_FEISHU', 'FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_VERIFICATION_TOKEN', 'FEISHU_ENCRYPT_KEY', 'FEISHU_REGION', 'JARVIS_FEISHU_DAILY_CAP', 'JARVIS_GOOGLE_CHAT', 'GOOGLE_CHAT_SERVICE_ACCOUNT', 'GOOGLE_CHAT_PROJECT_NUMBER', 'JARVIS_GOOGLE_CHAT_DAILY_CAP', 'JARVIS_LINE', 'LINE_CHANNEL_SECRET', 'LINE_CHANNEL_ACCESS_TOKEN', 'JARVIS_LINE_DAILY_CAP', 'JARVIS_MATRIX', 'MATRIX_HOMESERVER', 'MATRIX_ACCESS_TOKEN', 'JARVIS_MATRIX_DAILY_CAP', 'JARVIS_MESSENGER', 'MESSENGER_APP_SECRET', 'MESSENGER_PAGE_ACCESS_TOKEN', 'MESSENGER_VERIFY_TOKEN', 'JARVIS_MESSENGER_DAILY_CAP'])
    .concat(['JARVIS_CONTEXT', 'JARVIS_CONTEXT_TIME', 'JARVIS_CONTEXT_SYSTEM', 'JARVIS_CONTEXT_TOKENS'])
    .concat(['JARVIS_AGENTS_MAX_CONCURRENT', 'JARVIS_AGENTS_MAX_DEPTH', 'JARVIS_AGENTS_BUDGET', 'JARVIS_AGENTS_REVIEWER', 'JARVIS_AGENTS_PAUSED', 'JARVIS_AGENTS_PROPOSALS', 'JARVIS_AGENT_SWITCHES'])
    .concat(['JARVIS_MISSIONS_BUDGET', 'JARVIS_MISSIONS_TOKENS', 'JARVIS_MISSIONS_OVERSPEND'])
    .concat(['JARVIS_MISSIONS_PLAN_APPROVAL', 'JARVIS_MISSIONS_VERIFY', 'JARVIS_MISSIONS_NARRATE'])
    .concat(['JARVIS_SKILLS_PAUSED', 'JARVIS_SKILL_SWITCHES'])
    .concat(['JARVIS_KNOWLEDGE', 'JARVIS_KNOWLEDGE_FOLDERS', 'JARVIS_MEETINGS', 'JARVIS_MEETINGS_KEEP_DAYS', 'JARVIS_MEETINGS_SUMMARY', 'JARVIS_MEETINGS_STT', 'JARVIS_WORK', 'JARVIS_ADMIN_VAULT', 'JARVIS_ADMIN_VAULT_BRAIN', 'BRAVE_SEARCH_API_KEY'])
    .concat(['JARVIS_HOME_ASSISTANT', 'JARVIS_HOME_ASSISTANT_URL', 'HOME_ASSISTANT_TOKEN', 'JARVIS_HOME_ASSISTANT_ENTITIES'])
    .concat(['JARVIS_WATCHES']).sort())
})

test('quick start is on by default, live, and can be turned off (plan 05 phase 2, Q24)', () => {
  const q = settingDef('JARVIS_QUICK_START')
  assert.equal(q.section, 'voice')
  assert.equal(q.type, 'boolean')
  assert.equal(q.default, '1')
  assert.equal(q.apply, 'live')
})

test('quick commands are on by default, live, and can be turned off (plan 06 phase 1, Q25)', () => {
  const r = settingDef('JARVIS_REFLEXES')
  assert.equal(r.section, 'voice')
  assert.equal(r.type, 'boolean')
  assert.equal(r.default, '1')
  assert.equal(r.apply, 'live')
})

test('fast/deep routing is on by default, live, and can be turned off (plan 06 phase 2, Q26)', () => {
  const r = settingDef('JARVIS_ROUTING')
  assert.equal(r.section, 'brains')
  assert.equal(r.type, 'boolean')
  assert.equal(r.default, '1')
  assert.equal(r.apply, 'live')
  const m = settingDef('JARVIS_FAST_MODEL')
  assert.equal(m.type, 'string')
  assert.equal(m.apply, 'live')
  assert.match(m.default, /^claude-/)
  assert.ok(m.pattern.test('claude-haiku-5'))
  assert.equal(m.pattern.test('bad model; rm -rf'), false)
})

test('the OpenAI brain is off by default and its key is a keychain secret (plan 25, Q54)', () => {
  const brain = settingDef('JARVIS_BRAIN')
  assert.equal(brain.section, 'brains')
  assert.deepEqual(brain.options, ['claude', 'openai'])
  assert.equal(brain.default, 'claude', 'Claude stays the default brain (standing constraint)')
  assert.equal(brain.apply, 'reconnect')
  const key = settingDef('OPENAI_API_KEY')
  assert.equal(key.secret, true, 'the key goes to the OS keychain, never the settings table')
  assert.equal(key.default, '')
  assert.equal(key.risk, 'sensitive')
  assert.equal(isValid(key, 'sk-proj-' + 'a'.repeat(40)), true)
  for (const bad of ['', 'sk-short', 'not-a-key-at-all-0123456789', 'sk-proj-has space here!!!!!!!']) {
    assert.equal(isValid(key, bad), false, bad)
  }
  assert.equal(settingDef('JARVIS_OPENAI_MODEL').default, 'gpt-5-mini')
})

test('the OpenAI brain uses an API key unless Sign in with ChatGPT is chosen (plan 22, Q55)', () => {
  const auth = settingDef('JARVIS_OPENAI_AUTH')
  assert.equal(auth.section, 'brains')
  assert.equal(auth.type, 'enum')
  assert.deepEqual(auth.options, ['apikey', 'chatgpt'])
  assert.equal(auth.default, 'apikey', 'API key stays the default')
  assert.equal(auth.apply, 'reconnect')
  assert.equal(auth.secret, false, 'the choice is not a secret; the sign-in record lives in the keychain')
  assert.equal(isValid(auth, 'chatgpt'), true)
  assert.equal(isValid(auth, 'codex'), false)
})

test('Claude runs on the subscription by default; an API key is an opt-in secret (ADR 001, Q42)', () => {
  const mode = settingDef('JARVIS_CLAUDE_AUTH')
  assert.equal(mode.section, 'brains')
  assert.equal(mode.type, 'enum')
  assert.deepEqual(mode.options, ['subscription', 'apikey'])
  assert.equal(mode.default, 'subscription')
  const key = settingDef('ANTHROPIC_API_KEY')
  assert.equal(key.secret, true, 'the key goes to the OS keychain, never the settings table')
  assert.equal(key.default, '')
  assert.equal(key.risk, 'sensitive')
  assert.equal(isValid(key, 'sk-ant-api03-' + 'a'.repeat(40)), true)
  for (const bad of ['', 'sk-ant-short', 'not-a-key-at-all-0123456789', 'sk-ant-api03-has space here!!']) {
    assert.equal(isValid(key, bad), false, bad)
  }
})

test('the offline wake word is on by default and can be turned off (plan 02)', () => {
  const wake = settingDef('JARVIS_WAKE_WORD')
  assert.equal(wake.default, 'offline')
  assert.deepEqual([...wake.options], ['offline', 'cloud'])
  assert.equal(wake.section, 'voice')
  const sens = settingDef('JARVIS_WAKE_SENSITIVITY')
  assert.equal(sens.default, 'medium')
  assert.deepEqual([...sens.options], ['low', 'medium', 'high'])
})

test('checkRegistry catches broken entries', () => {
  const good = { ...settingDef('JARVIS_EFFORT') }
  const cases = [
    [{ ...good, section: 'nowhere' }, /unknown section/],
    [{ ...good, help: ' ' }, /missing help/],
    [{ ...good, label: '' }, /missing label/],
    [{ ...good, default: 'max' }, /default does not validate/],
    [{ ...good, options: [] }, /enum needs options/],
    [{ ...good, risk: 'fine' }, /unknown risk/],
    [{ ...good, apply: 'later' }, /unknown apply/],
    [{ ...good, scope: 'room' }, /unknown scope/],
    [{ ...good, visibleIn: 'hidden' }, /unknown visibleIn/],
    [{ ...good, type: 'number' }, /unknown type/],
    [{ ...good, type: 'string', pattern: undefined }, /needs a pattern/],
    [{ ...settingDef('ELEVENLABS_API_KEY'), default: 'abcdefgh1234' }, /a secret has no default/],
    [{ ...good, id: 'bad id' }, /bad id/],
  ]
  for (const [entry, re] of cases) assert.match(checkRegistry([entry]).join('; '), re, JSON.stringify(entry))
  assert.match(checkRegistry([good, good]).join('; '), /duplicate id/)
})

test('safe defaults: real actions are off, and only the writes switch is dangerous', () => {
  assert.equal(settingDefault('JARVIS_ALLOW_WRITES'), '0')
  assert.deepEqual(REGISTRY.filter((d) => d.risk === 'dangerous').map((d) => d.id), ['JARVIS_ALLOW_WRITES'])
  assert.equal(settingDefault('ELEVENLABS_API_KEY'), undefined)
})

for (const def of REGISTRY) {
  test(`${def.id}: saves, reads back, clears, and rejects bad values`, () => {
    const v = sample(def)
    const r = updateSettings({ [def.id]: v })
    assert.deepEqual(r.changed, [def.id])
    const when = { live: r.appliedLive, reconnect: r.nextConversation, restart: r.needsRestart }
    assert.deepEqual(when[def.apply], [def.id])
    assert.deepEqual(r.restartPending, def.apply === 'restart' ? [def.id] : [])
    assert.equal(setting(def.id), v)
    const pub = publicSettings()
    if (def.secret) {
      assert.equal(pub[`${def.id}_set`], true)
      assert.equal(def.id in pub, false)
      assert.equal(JSON.stringify(pub).includes(v), false)
    } else {
      assert.equal(pub[def.id], v)
    }
    assert.throws(() => updateSettings({ [def.id]: 'not valid at all!' }), /invalid value/)
    assert.throws(() => updateSettings({ [def.id]: 7 }), /invalid value/)
    assert.equal(setting(def.id), v, 'a rejected patch must not change the stored value')
    updateSettings({ [def.id]: '' })
    assert.equal(setting(def.id), undefined)
  })
}

test('the schema covers every setting and every section, and carries no values', () => {
  updateSettings({ ELEVENLABS_API_KEY: 'schema-secret-abcdef', JARVIS_MODEL: 'claude-test-9' })
  const schema = settingsSchema()
  const text = JSON.stringify(schema)
  assert.equal(schema.v, 1)
  assert.deepEqual(schema.settings.map((s) => s.id), REGISTRY.map((d) => d.id))
  assert.deepEqual(schema.sections.map((s) => s.id), SECTIONS.map((s) => s.id))
  assert.equal(text.includes('schema-secret-abcdef'), false)
  assert.equal(text.includes('claude-test-9'), false)
  for (const s of schema.settings) {
    for (const k of ['section', 'label', 'help', 'type', 'default', 'scope', 'risk', 'apply', 'visibleIn', 'secret']) {
      assert.ok(k in s, `${s.id} is missing ${k} in the schema`)
    }
    if (s.pattern) assert.doesNotThrow(() => new RegExp(s.pattern))
  }
  // It is plain JSON: what the page gets is what the bridge holds.
  assert.deepEqual(JSON.parse(text), schema)
  updateSettings({ ELEVENLABS_API_KEY: '', JARVIS_MODEL: '' })
})

test('the bridge serves the schema and PATCH, and takes its defaults from the registry', () => {
  const src = readFileSync(new URL('./server.mjs', import.meta.url), 'utf8')
  assert.match(src, /pathname === '\/settings\/schema' && req\.method === 'GET'/)
  assert.match(src, /req\.method === 'PATCH' \|\| req\.method === 'POST'/)
  assert.match(src, /'access-control-allow-methods': 'GET, POST, PATCH'/)
  for (const id of ['JARVIS_MODEL', 'JARVIS_EFFORT', 'JARVIS_VOICE_ID']) {
    assert.match(src, new RegExp(`setting\\('${id}'\\) \\?\\? settingDefault\\('${id}'\\)`))
  }
  // The write path keeps its Origin rule: scripts without one are refused.
  const route = src.slice(src.indexOf("if (requestUrl.pathname === '/settings') {"))
  assert.match(route.slice(0, 600), /if \(!origin\) \{\s*res\.writeHead\(403/)
})

test('the page keeps its own copy of the shapes it reads in step with the registry', () => {
  const ts = readFileSync(new URL('../src/lib/settings.ts', import.meta.url), 'utf8')
  for (const d of REGISTRY) assert.ok(ts.includes(d.secret ? `${d.id}_set` : d.id), `${d.id} missing from PublicSettings`)
})

test('live apply: only settings read once at start wait for a restart (plan 39 phase 4)', () => {
  const by = (apply) => REGISTRY.filter((d) => d.apply === apply).map((d) => d.id).sort()
  assert.deepEqual(by('live'), ['BLUEBUBBLES_PASSWORD', 'BLUEBUBBLES_URL', 'BRAVE_SEARCH_API_KEY', 'DISCORD_BOT_TOKEN', 'ELEVENLABS_API_KEY', 'EMAIL_IMAP_SERVER', 'EMAIL_PASSWORD', 'EMAIL_SMTP_SERVER', 'EMAIL_USERNAME', 'FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_ENCRYPT_KEY', 'FEISHU_REGION', 'FEISHU_VERIFICATION_TOKEN', 'GOOGLE_CHAT_PROJECT_NUMBER', 'GOOGLE_CHAT_SERVICE_ACCOUNT', 'HOME_ASSISTANT_TOKEN', 'JARVIS_ADMIN_VAULT', 'JARVIS_ADMIN_VAULT_BRAIN', 'JARVIS_AGENTS_BUDGET', 'JARVIS_AGENTS_MAX_CONCURRENT', 'JARVIS_AGENTS_MAX_DEPTH', 'JARVIS_AGENTS_PAUSED', 'JARVIS_AGENTS_PROPOSALS', 'JARVIS_AGENTS_REVIEWER', 'JARVIS_AGENT_SWITCHES', 'JARVIS_ALERTS', 'JARVIS_BLUEBUBBLES', 'JARVIS_BLUEBUBBLES_DAILY_CAP', 'JARVIS_BRIEFING', 'JARVIS_BRIEFING_MAIL', 'JARVIS_BRIEFING_TIME', 'JARVIS_CHANNELS', 'JARVIS_CHANNEL_LIMITS', 'JARVIS_CHANNEL_PRIVATE_SLACK', 'JARVIS_CHANNEL_PRIVATE_TELEGRAM', 'JARVIS_CONTEXT', 'JARVIS_CONTEXT_SYSTEM', 'JARVIS_CONTEXT_TIME', 'JARVIS_CONTEXT_TOKENS', 'JARVIS_DISCORD', 'JARVIS_EMAIL', 'JARVIS_EMAIL_DAILY_CAP', 'JARVIS_EMAIL_POLL_SECONDS', 'JARVIS_FAST_MODEL', 'JARVIS_FEISHU', 'JARVIS_FEISHU_DAILY_CAP', 'JARVIS_GMAIL', 'JARVIS_GMAIL_DAILY_CAP', 'JARVIS_GMAIL_POLL_SECONDS', 'JARVIS_GOOGLE_CHAT', 'JARVIS_GOOGLE_CHAT_DAILY_CAP', 'JARVIS_HOME_ASSISTANT', 'JARVIS_HOME_ASSISTANT_ENTITIES', 'JARVIS_HOME_ASSISTANT_URL', 'JARVIS_KNOWLEDGE', 'JARVIS_KNOWLEDGE_FOLDERS', 'JARVIS_LANG_PRIMARY', 'JARVIS_LANG_SECONDARY', 'JARVIS_LINE', 'JARVIS_LINE_DAILY_CAP', 'JARVIS_MATRIX', 'JARVIS_MATRIX_DAILY_CAP', 'JARVIS_MEETINGS', 'JARVIS_MEETINGS_KEEP_DAYS', 'JARVIS_MEETINGS_STT', 'JARVIS_MEETINGS_SUMMARY', 'JARVIS_MESSENGER', 'JARVIS_MESSENGER_DAILY_CAP', 'JARVIS_MISSIONS_BUDGET', 'JARVIS_MISSIONS_NARRATE', 'JARVIS_MISSIONS_OVERSPEND', 'JARVIS_MISSIONS_PLAN_APPROVAL', 'JARVIS_MISSIONS_TOKENS', 'JARVIS_MISSIONS_VERIFY', 'JARVIS_QUICK_START', 'JARVIS_QUIET_HOURS', 'JARVIS_REFLEXES', 'JARVIS_REPLY_LANGUAGE', 'JARVIS_ROUTING', 'JARVIS_SETUP_METRICS', 'JARVIS_SIGNAL', 'JARVIS_SIGNAL_DAILY_CAP', 'JARVIS_SKILLS_PAUSED', 'JARVIS_SKILL_SWITCHES', 'JARVIS_SLACK', 'JARVIS_SMS', 'JARVIS_SMS_MONTHLY_CAP', 'JARVIS_SPEAKER_ID', 'JARVIS_TELEGRAM', 'JARVIS_TEXT_SCRIPT', 'JARVIS_TRACES', 'JARVIS_VOICE_ID', 'JARVIS_WATCHES', 'JARVIS_WHATSAPP', 'JARVIS_WHATSAPP_DAILY_CAP', 'JARVIS_WORK', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_CHANNEL_SECRET', 'MATRIX_ACCESS_TOKEN', 'MATRIX_HOMESERVER', 'MESSENGER_APP_SECRET', 'MESSENGER_PAGE_ACCESS_TOKEN', 'MESSENGER_VERIFY_TOKEN', 'SIGNAL_API_URL', 'SIGNAL_NUMBER', 'SLACK_APP_TOKEN', 'SLACK_BOT_TOKEN', 'TELEGRAM_BOT_TOKEN', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER', 'TWILIO_WEBHOOK_URL', 'WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_APP_SECRET', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_VERIFY_TOKEN', 'setupDone'])
  // The writes switch stays restart-only until the Safety section (phase 5)
  // adds confirmation for dangerous changes; the audit log stays on until then too.
  assert.deepEqual(by('restart'), ['JARVIS_ALLOW_WRITES', 'JARVIS_AUDIT', 'JARVIS_WAKE_SENSITIVITY', 'JARVIS_WAKE_WORD'])
})

test('the setup metric is opt-in: off by default, live, under Diagnostics (plan 29, Q77)', () => {
  const m = settingDef('JARVIS_SETUP_METRICS')
  assert.equal(m.section, 'diagnostics')
  assert.equal(m.type, 'boolean')
  assert.equal(m.default, '0')
  assert.equal(m.apply, 'live')
  assert.match(m.help, /never audio or device names/)
})

test('alerts and quiet hours: on, 22:00-07:00 by default, live, under Alerts (plan 12, Q33)', async () => {
  const { QUIET_HOURS_PATTERN, DEFAULT_QUIET_HOURS } = await import('./notify-policy.mjs')
  const a = settingDef('JARVIS_ALERTS')
  assert.equal(a.section, 'alerts')
  assert.equal(a.type, 'boolean')
  assert.equal(a.default, '1')
  assert.equal(a.apply, 'live')
  const q = settingDef('JARVIS_QUIET_HOURS')
  assert.equal(q.section, 'alerts')
  assert.equal(q.default, DEFAULT_QUIET_HOURS)
  assert.equal(q.scope, 'person')
  assert.equal(q.apply, 'live')
  assert.equal(q.pattern.source, QUIET_HOURS_PATTERN.source)
  for (const ok of ['off', '22:00-07:00', '00:00-23:59']) assert.ok(isValid(q, ok), ok)
  for (const bad of ['22-7', '24:00-07:00', '22:00 - 07:00', 'never']) assert.ok(!isValid(q, bad), bad)
})

test('the morning briefing is on, mail senders off, both live, under Alerts (plan 12, Q34)', () => {
  const b = settingDef('JARVIS_BRIEFING')
  assert.equal(b.section, 'alerts')
  assert.equal(b.type, 'boolean')
  assert.equal(b.default, '1')
  assert.equal(b.apply, 'live')
  const m = settingDef('JARVIS_BRIEFING_MAIL')
  assert.equal(m.section, 'alerts')
  assert.equal(m.default, '0', 'senders are not read aloud unless the owner asks')
  assert.equal(m.scope, 'person')
  assert.equal(m.apply, 'live')
})

test('the briefing time is off by default, per person, live, under Alerts (plan 12, Q78)', () => {
  const t = settingDef('JARVIS_BRIEFING_TIME')
  assert.equal(t.section, 'alerts')
  assert.equal(t.default, 'off', 'never offered unless the owner sets a time')
  assert.equal(t.scope, 'person')
  assert.equal(t.apply, 'live')
  for (const ok of ['off', '00:00', '07:30', '23:59']) assert.ok(isValid(t, ok), ok)
  for (const bad of ['7:30', '24:00', '07:60', '07:30-08:00', 'morning', '']) assert.ok(!isValid(t, bad), bad)
})

test('channels are off by default, live, under Channels, and the token is a secret (plan 20, Q79)', async () => {
  const { CHANNEL_SETTINGS } = await import('./channels/service.mjs')
  for (const id of CHANNEL_SETTINGS) {
    const d = settingDef(id)
    assert.equal(d.section, 'channels', id)
    assert.equal(d.apply, 'live', id)
  }
  assert.equal(settingDef('JARVIS_CHANNELS').default, '0')
  assert.equal(settingDef('JARVIS_TELEGRAM').default, '0')
  assert.equal(settingDef('TELEGRAM_BOT_TOKEN').type, 'secret')
  assert.ok(!isValid(settingDef('TELEGRAM_BOT_TOKEN'), 'not-a-token'))
  assert.equal(settingDef('JARVIS_CHANNEL_LIMITS').default, '20/min,300/day')
  assert.match(settingDef('JARVIS_CHANNELS').help, /DISCLAIMER\.txt/)
})
