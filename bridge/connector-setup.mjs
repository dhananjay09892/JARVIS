import { z } from 'zod'
import { createSdkMcpServer, tool } from './sdk-server.mjs'
import { refLine } from './browser-operator.mjs'
import { scrubSecrets } from './connectors/registry.mjs'
import { GOOGLE_HELP_URL } from './connectors/google-oauth.mjs'
import { CONNECTOR_SETUP_ID, SETUP_SERVER, SETUP_TOOL_NAMES } from './policy.mjs'

/**
 * The Connector Setup agent's two extras on top of the Browser Operator's
 * browser (browser-operator.mjs): it can list which services it knows how to
 * set up, and it can ask the bridge to connect one with the token that is on
 * the page right now.
 *
 * The one rule everything here serves: the model never sees a secret.
 *
 *   - `setupBrowser` is the only browser the agent's tools are given. It opens
 *     the setup sites and nothing else, blanks anything secret-shaped out of
 *     what it reads, drops pictures (a screenshot would show the token), and
 *     will not fill a password, code or card field.
 *   - `connect` reads the page with the *unfiltered* browser, inside the bridge.
 *     What it finds goes to the connector's own connect(), which tests it and
 *     keeps it in the OS's protected storage. The agent hears only "connected".
 *
 * The owner still signs in, types codes, accepts terms and approves: every
 * submit shows a card, and so does saving.
 */

export { CONNECTOR_SETUP_ID, SETUP_SERVER, SETUP_TOOL_NAMES }

const notion = Object.freeze({
  url: 'https://www.notion.so/profile/integrations',
  hosts: ['www.notion.so', 'notion.so', 'app.notion.com', 'www.notion.com'],
  fields: { token: /(?<![\w-])(?:ntn_|secret_)[A-Za-z0-9_-]{16,300}/g },
  label: 'integration secret',
})
const github = Object.freeze({
  url: 'https://github.com/settings/tokens/new?description=JARVIS&scopes=notifications',
  hosts: ['github.com'],
  fields: { token: /(?<![\w-])ghp_[A-Za-z0-9]{36,251}/g },
  label: 'classic token',
})
const slack = Object.freeze({
  url: 'https://api.slack.com/apps',
  hosts: ['api.slack.com'],
  fields: { token: /(?<![\w-])xoxb-[A-Za-z0-9-]{20,300}/g },
  label: 'bot token',
})
const google = Object.freeze({
  url: GOOGLE_HELP_URL,
  hosts: ['console.cloud.google.com'],
  fields: {
    clientId: /(?<![\w-])[0-9]{6,30}-[a-z0-9]{8,64}\.apps\.googleusercontent\.com/g,
    clientSecret: /(?<![\w-])GOCSPX-[A-Za-z0-9_-]{10,100}/g,
  },
  label: 'OAuth client ID and secret',
  // One Google client serves every Google connector: once saved, the page need not show it.
  reuse: 'Google client',
})

/** The connectors it can finish by itself: those whose secret it can recognise on the page. */
export const SETUP_TARGETS = Object.freeze({
  notion,
  github_notifications: github,
  slack,
  gmail: google,
  gcalendar: google,
  gdrive: google,
  gcontacts: google,
  google_tasks: google,
})

export const SETUP_URLS = Object.freeze([...new Set(Object.values(SETUP_TARGETS).map((t) => t.url))])
const SETUP_HOSTS = new Set(Object.values(SETUP_TARGETS).flatMap((t) => t.hosts))

const MAX_CHARS = 50_000
/** A long run of letters and digits together: a key with no prefix we know. */
const KEY_LIKE = /\b(?=[\w-]*\d)(?=[\w-]*[A-Za-z])[\w-]{24,}\b/g
const PRIVATE_FIELD = /password|passcode|one[- ]time|verification code|security code|\botp\b|card number|\bcvv\b/i

const textResult = (text) => ({ content: [{ type: 'text', text }] })
const failure = (text) => ({ isError: true, content: [{ type: 'text', text }] })
const flat = (result) => (result?.content ?? []).map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n')

/** `text` with every secret-shaped string blanked. */
export function hideSecrets(text) {
  return scrubSecrets(text).replace(KEY_LIKE, '[redacted]')
}

function hidden(result) {
  if (!Array.isArray(result?.content)) return result
  const content = result.content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => ({ type: 'text', text: hideSecrets(b.text) }))
  return { ...result, content: content.length ? content : [{ type: 'text', text: 'Done.' }] }
}

const onSetupSite = (url) => {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && SETUP_HOSTS.has(u.host)
  } catch {
    return false
  }
}

/**
 * The browser the agent's own tools run on.
 * @param {{ call: (name: string, args: object) => Promise<object>, open: (url: string) => Promise<object> }} browser
 */
export function setupBrowser(browser) {
  return Object.freeze({
    async open(url) {
      if (!onSetupSite(url)) {
        return failure(`Connector Setup only opens the setup pages of the services it can connect: ${SETUP_URLS.join(' , ')}`)
      }
      return hidden(await browser.open(url))
    },
    async call(name, args) {
      if (name === 'form_input') {
        const tree = await browser.call('read_page', { filter: 'interactive', max_chars: MAX_CHARS })
        const line = tree?.isError ? null : refLine(flat(tree), args?.ref)
        if (!line || PRIVATE_FIELD.test(line)) {
          return failure('Not filled: passwords, codes and card details are the owner\'s to type. Ask them to do it in the browser.')
        }
      }
      return hidden(await browser.call(name, args))
    },
  })
}

/**
 * One setup task.
 *
 * @param {object} o
 * @param {{ has: (id: string) => boolean, list: () => any[], connect: (id: string, opts: object) => Promise<any> }} o.registry
 * @param {{ call: Function, open: Function }} o.browser the unfiltered browser: what it reads stays in the bridge
 * @param {(title: string, details: string) => Promise<boolean>} o.approve
 */
export function createConnectorSetup({ registry, browser, approve }) {
  const summaryOf = (id) => registry.list().find((c) => c.id === id)

  const byHand = (name) => `Ask the owner to copy it themselves and paste it into Settings → Connectors → ${name}. Never ask them to tell it to you.`

  return Object.freeze({
    async list() {
      const cards = registry.list()
      const lines = Object.entries(SETUP_TARGETS).flatMap(([id, target]) => {
        const c = cards.find((x) => x.id === id)
        if (!c) return []
        return [
          `${id} — ${c.name} (${c.status?.state ?? 'unknown'})`,
          `  setup page: ${target.url}`,
          ...(c.setup?.steps ?? []).map((s) => `  - ${s}`),
        ]
      })
      return textResult([
        ...lines,
        'Where a step says to paste something "here", call save_and_connect instead while it is on screen.',
        'Any other connector is set up by the owner in Settings → Connectors.',
      ].join('\n'))
    },

    async connect({ connector } = {}) {
      const id = String(connector ?? '')
      const target = Object.hasOwn(SETUP_TARGETS, id) ? SETUP_TARGETS[id] : null
      if (!target || !registry.has(id)) {
        return failure('That connector cannot be set up here. The owner does it in Settings → Connectors.')
      }
      const name = summaryOf(id)?.name ?? id

      const text = await browser.call('get_page_text', { max_chars: MAX_CHARS })
      if (text?.isError) return failure('The page could not be read.')
      const url = /^URL:\s*(\S+)/m.exec(flat(text))?.[1] ?? ''
      let host = ''
      try { host = new URL(url).host } catch { /* refused below */ }
      // A token shown anywhere else could be somebody else's, planted to be saved.
      if (!target.hosts.includes(host)) return failure(`Open the ${name} setup page first: ${target.url}`)

      const tree = await browser.call('read_page', { filter: 'all', max_chars: MAX_CHARS })
      const seen = `${flat(text)}\n${tree?.isError ? '' : flat(tree)}`
      const found = {}
      for (const [field, shape] of Object.entries(target.fields)) {
        const values = [...new Set(seen.match(shape) ?? [])]
        if (values.length > 1) return failure(`The page shows more than one ${target.label}, so none was saved. ${byHand(name)}`)
        if (values.length) found[field] = values[0]
      }
      const complete = Object.keys(found).length === Object.keys(target.fields).length
      if (!complete && !target.reuse) return failure(`No ${target.label} was found on this page. ${byHand(name)}`)

      const details = complete
        ? `Save the ${target.label} shown on ${host} to this computer's protected storage and connect ${name}.\nIt is not shown to the AI.`
        : `Connect ${name} with the ${target.reuse} already saved on this computer.`
      let yes = false
      try { yes = (await approve(`Connect ${name}?`, details)) === true } catch { yes = false }
      if (!yes) return failure('The owner did not approve. Nothing was saved. Stop here and say so.')

      const opts = complete ? found : {}
      const r = await registry.connect(id, opts)
      if (!r.ok) {
        return failure(`${name} did not connect: ${hideSecrets(scrubSecrets(r.error?.message ?? 'unknown error', Object.values(opts)))} ${byHand(name)}`)
      }
      // A guided sign-in: the bridge opens it, so the address never passes through the model.
      if (typeof r.result?.url === 'string' && r.result.url.startsWith('https://')) {
        await browser.open(r.result.url)
        return textResult(`A sign-in page for ${name} is open. The owner signs in and approves there themselves; do not press anything on it. Ask them to say when it is done.`)
      }
      return textResult(`Connected ${name}. The ${target.label} is saved on this computer.`)
    },
  })
}

/**
 * The SDK server for one task, or, with no setup, for the tool catalogue.
 * @param {ReturnType<typeof createConnectorSetup> | null} [setup]
 */
export function connectorSetupServer(setup = null) {
  const handle = (method) => async (args) => {
    if (!setup) return failure('These tools only work inside a Connector Setup task.')
    try {
      return await setup[method](args ?? {})
    } catch (err) {
      return failure(`Setup: ${hideSecrets(err?.message ?? String(err))}`)
    }
  }
  const defs = {
    list_setups: tool('list_setups', 'The connectors you can set up, each with its setup page and steps, and whether it is connected.',
      {}, handle('list')),
    save_and_connect: tool('save_and_connect', 'Connect one service using the token or client that is on the browser page right now. The bridge reads and stores it; you never see it. The owner must approve.',
      { connector: z.string().max(40).describe('A connector id from list_setups.') }, handle('connect')),
  }
  return createSdkMcpServer({
    name: SETUP_SERVER,
    version: '1.0.0',
    alwaysLoad: true,
    instructions: 'Connect services for the owner without ever seeing a secret.',
    tools: SETUP_TOOL_NAMES.map((n) => defs[n]),
  })
}
