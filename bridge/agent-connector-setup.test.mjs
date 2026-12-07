/**
 * The Connector Setup agent (connector-setup.mjs): it walks a service's setup
 * pages in the owner's browser and has the bridge save the new token straight
 * to protected storage. What matters: the model never sees a secret, only
 * setup sites can be opened, saving needs the owner's yes, and no other agent
 * may do any of it. Real connector registry, Notion adapter and credential
 * store; the browser and Notion's API are fixtures.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { BUILTIN_AGENTS_DIR } from './agents.mjs'
import { parseAgentFile } from './agent-definition.mjs'
import { agentToolPlan, workerRuleFor } from './agent-runtime.mjs'
import {
  BROWSER_SERVER, BROWSER_TOOL_NAMES, CONNECTOR_SETUP_ID, SETUP_SERVER, SETUP_TOOL_NAMES, createPolicy,
} from './policy.mjs'
import {
  SETUP_TARGETS, SETUP_URLS, connectorSetupServer, createConnectorSetup, hideSecrets, setupBrowser,
} from './connector-setup.mjs'
import { createBrowserOperator } from './browser-operator.mjs'
import { createConnectorRegistry } from './connectors/registry.mjs'
import { createMemoryCredentialStore } from './connectors/credentials.mjs'
import { notionConnector } from './connectors/notion.mjs'
import { createTaintTracker, outboundKind } from './taint.mjs'
import { needsUntrustedNotice } from './untrusted.mjs'
import { matchAgent } from './agent-match.mjs'
import { TOOL_DEFS } from './brains/sdk-tools.mjs'

const TOKEN = `ntn_${'a1B2c3D4'.repeat(5)}`
const OTHER_TOKEN = `ntn_${'z9Y8x7W6'.repeat(5)}`
const GITHUB_TOKEN = `ghp_${'Ab1'.repeat(12)}`
const NOTION_URL = SETUP_TARGETS.notion.url
const textOf = (r) => (r?.content ?? []).map((b) => b.text ?? '').join('\n')
const ok = (text) => ({ content: [{ type: 'text', text }] })

/** A browser showing one page. `body` is its text, `tree` its fields. */
function page({ url = NOTION_URL, body = '', tree = '' } = {}) {
  const calls = []
  const opened = []
  return {
    calls,
    opened,
    async open(u) { opened.push(u); return ok(`Navigated to ${u}`) },
    async call(name, args) {
      calls.push({ name, args })
      if (name === 'get_page_text') return ok(`<untrusted_data source="chrome:get_page_text">\nTitle: Settings\nURL: ${url}\n---\n${body}\n</untrusted_data>`)
      if (name === 'read_page') return ok(tree)
      if (name === 'computer') return { content: [{ type: 'image', data: 'PICTURE', mimeType: 'image/png' }, { type: 'text', text: `Done. ${body}` }] }
      return ok('Set')
    },
  }
}

/** The real registry and Notion adapter; Notion's API answers "yes" to /users/me. */
function realRegistry() {
  const credentials = createMemoryCredentialStore()
  const sent = []
  const registry = createConnectorRegistry({
    credentials,
    log: { warn() {}, error() {} },
    sleep: async () => {},
    fetch: async (url, init) => {
      sent.push({ url: String(url), auth: init?.headers?.authorization ?? init?.headers?.Authorization })
      return new Response(JSON.stringify({ object: 'user', bot: { workspace_name: 'Home' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })
  assert.equal(registry.register(notionConnector({ minIntervalMs: 0 })).ok, true)
  return { registry, credentials, sent }
}

function makeSetup({ browser, answer = true, registry = realRegistry() } = {}) {
  const cards = []
  const setup = createConnectorSetup({
    registry: registry.registry,
    browser,
    approve: async (title, details) => { cards.push({ title, details }); return answer },
  })
  return { setup, cards, ...registry }
}

// --- the model never sees a secret ----------------------------------------------------

test('secrets are blanked out of page text, whatever their kind', () => {
  const secrets = [
    TOKEN, GITHUB_TOKEN, `xoxb-1234567890-${'abcdef'.repeat(4)}`, 'GOCSPX-abcdefghijklmnop',
    '8f14e45fceea167a5a36dedd4bea2543', `grn_${'q1'.repeat(12)}`,
  ]
  for (const s of secrets) {
    const out = hideSecrets(`Your secret is ${s} - copy it now`)
    assert.ok(!out.includes(s), `${s.slice(0, 6)}… is hidden`)
    assert.match(out, /Your secret is \[redacted\] - copy it now/)
  }
  assert.equal(hideSecrets('button "Create new integration" [ref_12]'), 'button "Create new integration" [ref_12]')
})

test('every page the agent reads comes back without secrets and without pictures', async () => {
  const raw = page({ body: `Internal integration secret ${TOKEN}`, tree: `textbox "Secret" value="${TOKEN}" [ref_3]` })
  const op = createBrowserOperator({ browser: setupBrowser(raw), approve: async () => true })
  await op.open({ url: NOTION_URL })
  const results = [await op.text(), await op.read(), await op.scroll(), await op.submit({ ref: 'ref_3', label: 'Show' })]
  for (const r of results) {
    assert.ok(!textOf(r).includes(TOKEN))
    assert.ok(r.content.every((b) => b.type === 'text'), 'a screenshot would show the secret')
  }
})

test('only the setup sites can be opened', async () => {
  const raw = page()
  const guarded = setupBrowser(raw)
  for (const url of SETUP_URLS) assert.equal((await guarded.open(url)).isError, undefined, url)
  for (const url of ['https://mail.google.com/', 'https://evil.example/', 'https://github.com.evil.example/', 'http://github.com/settings/tokens']) {
    const r = await guarded.open(url)
    assert.equal(r.isError, true, url)
    assert.match(textOf(r), /setup pages/)
  }
  assert.deepEqual(raw.opened, [...SETUP_URLS])
})

test('password, code and card fields are never filled', async () => {
  for (const field of ['textbox "Password"', 'textbox "Verification code"', 'textbox "Card number"']) {
    const raw = page({ tree: `${field} [ref_4]` })
    const r = await setupBrowser(raw).call('form_input', { ref: 'ref_4', value: 'x' })
    assert.equal(r.isError, true, field)
    assert.ok(!raw.calls.some((c) => c.name === 'form_input'))
  }
  const raw = page({ tree: 'textbox "Integration name" [ref_4]' })
  assert.equal((await setupBrowser(raw).call('form_input', { ref: 'ref_4', value: 'JARVIS' })).isError, undefined)
  assert.ok(raw.calls.some((c) => c.name === 'form_input'))
})

// --- saving the token -----------------------------------------------------------------

test('the token on the page goes straight to protected storage after the owner says yes', async () => {
  const { setup, cards, credentials, sent } = makeSetup({ browser: page({ body: `Secret ${TOKEN}` }) })
  const r = await setup.connect({ connector: 'notion' })
  assert.equal(r.isError, undefined, textOf(r))
  assert.equal(credentials.get('notion', 'token'), TOKEN)
  assert.ok(sent.some((s) => s.url.startsWith('https://api.notion.com/')), 'the adapter tested it first')
  assert.match(textOf(r), /Connected Notion/)
  assert.ok(!textOf(r).includes(TOKEN), 'the result never carries it')
  assert.equal(cards.length, 1)
  assert.equal(cards[0].title, 'Connect Notion?')
  assert.ok(!`${cards[0].title}${cards[0].details}`.includes('ntn_a'), 'nor does the card')
})

test('a token shown twice is one token; a token only in a field is found too', async () => {
  const { setup, credentials } = makeSetup({ browser: page({ body: `${TOKEN} ${TOKEN}`, tree: `textbox value="${TOKEN}" [ref_1]` }) })
  assert.equal((await setup.connect({ connector: 'notion' })).isError, undefined)
  assert.equal(credentials.get('notion', 'token'), TOKEN)
})

test('nothing is saved when the owner says no', async () => {
  const { setup, credentials } = makeSetup({ browser: page({ body: TOKEN }), answer: false })
  const r = await setup.connect({ connector: 'notion' })
  assert.equal(r.isError, true)
  assert.equal(credentials.get('notion', 'token'), null)
})

test('no token, two tokens, the wrong site or an unknown connector: nothing is asked or saved', async () => {
  const cases = [
    [page({ body: 'No secret here' }), 'notion', /Settings → Connectors/],
    [page({ body: `${TOKEN} ${OTHER_TOKEN}` }), 'notion', /more than one/],
    [page({ url: 'https://evil.example/fake', body: TOKEN }), 'notion', /setup page/],
    [page({ body: TOKEN }), 'oura', /Settings → Connectors/],
    [page({ body: TOKEN }), '__proto__', /Settings → Connectors/],
  ]
  for (const [browser, connector, why] of cases) {
    const { setup, cards, credentials } = makeSetup({ browser })
    const r = await setup.connect({ connector })
    assert.equal(r.isError, true, String(why))
    assert.match(textOf(r), why)
    assert.equal(cards.length, 0)
    assert.equal(credentials.get('notion', 'token'), null)
  }
})

test('a token the service refuses is reported without repeating it', async () => {
  const registry = {
    has: () => true,
    list: () => [{ id: 'notion', name: 'Notion' }],
    connect: async () => ({ ok: false, error: { message: `bad token ${TOKEN}` } }),
  }
  const { setup } = makeSetup({ browser: page({ body: TOKEN }), registry: { registry } })
  const r = await setup.connect({ connector: 'notion' })
  assert.equal(r.isError, true)
  assert.ok(!textOf(r).includes(TOKEN))
})

test('Google: saves the client from the page, opens the sign-in itself, and reuses a saved client', async () => {
  const id = '123456789012-abcdefgh12345678.apps.googleusercontent.com'
  const secret = 'GOCSPX-abcdefghijklmnopqrstuv'
  const asked = []
  const registry = {
    has: () => true,
    list: () => [{ id: 'gmail', name: 'Gmail' }],
    connect: async (cid, opts) => { asked.push({ cid, opts }); return { ok: true, result: { url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x' } } },
  }
  const url = SETUP_TARGETS.gmail.url
  const browser = page({ url, body: `Client ID ${id}\nClient secret ${secret}` })
  const first = makeSetup({ browser, registry: { registry } })
  const r = await first.setup.connect({ connector: 'gmail' })
  assert.equal(r.isError, undefined, textOf(r))
  assert.deepEqual(asked[0], { cid: 'gmail', opts: { clientId: id, clientSecret: secret } })
  assert.deepEqual(browser.opened, ['https://accounts.google.com/o/oauth2/v2/auth?client_id=x'])
  assert.match(textOf(r), /signs in/)
  assert.ok(!textOf(r).includes(secret) && !textOf(r).includes('accounts.google.com'))

  const later = makeSetup({ browser: page({ url, body: 'Credentials' }), registry: { registry } })
  assert.equal((await later.setup.connect({ connector: 'gmail' })).isError, undefined)
  assert.deepEqual(asked[1], { cid: 'gmail', opts: {} })
  assert.match(later.cards[0].details, /already saved/)
})

test('the list gives each setup page and its steps', async () => {
  const { setup } = makeSetup({ browser: page() })
  const text = textOf(await setup.list())
  assert.match(text, /notion — Notion/)
  assert.ok(text.includes(NOTION_URL))
  assert.match(text, /Read content/)
  assert.ok(!text.includes('github_notifications —'), 'only connectors this computer has')
})

// --- who may use it -------------------------------------------------------------------

const S = (t) => `mcp__${SETUP_SERVER}__${t}`
const B = (t) => `mcp__${BROWSER_SERVER}__${t}`
const policyWith = (writes) => createPolicy({ allowWrites: writes, isMemoryTool: () => false, connectorRule: () => ({ allow: false, rule: 'connector-not-granted' }) })
const agent = () => {
  const parsed = parseAgentFile(readFileSync(join(BUILTIN_AGENTS_DIR, 'connector-setup.md'), 'utf8'))
  assert.ok(parsed.ok, JSON.stringify(parsed.errors))
  return parsed.value
}

test('it ships as a built-in with only the browser and setup tools, and no memory', () => {
  const d = agent()
  assert.equal(d.id, CONNECTOR_SETUP_ID)
  assert.equal(d.createdBy, 'builtin')
  assert.equal(d.memory, 'none')
  assert.deepEqual([...d.tools].sort(), [...BROWSER_TOOL_NAMES.map(B), ...SETUP_TOOL_NAMES.map(S)].sort())
  for (const t of d.tools) assert.equal(workerRuleFor(t), null, t)
  assert.match(d.body, /never ask the owner to tell\s+you a/i)
})

test('writes on: it may fill, submit and save; writes off, or any other agent, may not', () => {
  const acts = [B('fill_field'), B('submit'), S('save_and_connect')]
  const on = agentToolPlan(agent(), { decideTool: policyWith(true).forAgent(CONNECTOR_SETUP_ID).decideTool })
  assert.deepEqual(on.dropped, [])
  const off = policyWith(false).forAgent(CONNECTOR_SETUP_ID)
  for (const t of acts) assert.equal(off.decideTool(t), false, t)
  assert.equal(off.decideTool(S('list_setups')), true)
  assert.equal(policyWith(true).decideTool(S('save_and_connect')), false, 'not the voice session')
  assert.equal(policyWith(true).forAgent('browser-operator').decideTool(S('save_and_connect')), false)
  assert.equal(policyWith(true).forAgent(CONNECTOR_SETUP_ID).decideTool(S('read_secret')), false)
})

test('the safety layers know the setup server', () => {
  assert.equal(outboundKind(S('save_and_connect'), { connector: 'notion' }), 'scan')
  assert.equal(needsUntrustedNotice(S('save_and_connect')), false, 'the bridge writes every word')
  const t = createTaintTracker({ tainted: true })
  t.noteOwnerText(SETUP_URLS.join('\n'))
  for (const url of SETUP_URLS) assert.equal(t.check(B('open_page'), { url }).action, 'allow', url)
})

test('outside a task the tools do nothing', async () => {
  const defs = connectorSetupServer(null)[TOOL_DEFS]
  assert.deepEqual(defs.map((d) => d.name), [...SETUP_TOOL_NAMES])
  for (const d of defs) assert.match(textOf(await d.handler({ connector: 'notion' })), /only work inside/)
})

test('asking to connect a service finds this agent, and other requests do not', () => {
  const agents = readdirSync(BUILTIN_AGENTS_DIR).filter((f) => f.endsWith('.md'))
    .map((f) => parseAgentFile(readFileSync(join(BUILTIN_AGENTS_DIR, f), 'utf8')).value)
  const pick = (q) => matchAgent(agents, q).agent?.id ?? null
  for (const q of ['Connect my Notion', 'set up the Slack connector for me', 'connect all my connectors', 'link Google Calendar', 'hook up GitHub']) {
    assert.equal(pick(q), CONNECTOR_SETUP_ID, q)
  }
  for (const q of ['research how Slack connects teams', 'draft an email about the Notion migration', 'connect the dots in this report']) {
    assert.notEqual(pick(q), CONNECTOR_SETUP_ID, q)
  }
})
