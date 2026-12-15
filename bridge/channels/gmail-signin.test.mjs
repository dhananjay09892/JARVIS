// Task C111: signing the Gmail channel in and out from Settings → Channels, against a
// fake Google (consent redirect, token and revoke endpoints) and a fake Gmail.
// The browser is a plain local request to the loopback address. No real account or network.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryCredentialStore } from '../connectors/credentials.mjs'
import { createFakeFetch } from '../connectors/testpack.mjs'
import { createGoogleClient, createGoogleOAuth, GOOGLE_CLIENT_ID, GOOGLE_TOKEN_URL, GOOGLE_REVOKE_URL, GOOGLE_SCOPES } from '../connectors/google-oauth.mjs'
import { openAllowlist } from './allowlist.mjs'
import { createChannelService } from './service.mjs'
import { createKillSwitch } from './kill-switch.mjs'
import { GMAIL_HOST } from './gmail.mjs'
import { channelCard, runningNote, signInNote } from '../../src/lib/channelsView.ts'

const CLIENT_ID = '123456789012-abcdefgh12345678.apps.googleusercontent.com'
const REFRESH = '1//gmail-channel-refresh-token-abcdefghijklmnopqrstuvwxyz'
const ACCESS = 'ya29.gmail-channel-access-abcdefghijklmnop'
const MAILBOX = 'jarvis@example.com'
const fastSleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('stopped'), { name: 'AbortError' }))
    const t = setTimeout(resolve, 15)
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('stopped'), { name: 'AbortError' })) }, { once: true })
  })
const quiet = { log() {}, warn() {}, error() {} }

function visit(url) {
  const u = new URL(url)
  return new Promise((resolve, reject) => {
    const req = request({ hostname: u.hostname, port: u.port, path: `${u.pathname}${u.search}`, method: 'GET' }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode))
    })
    req.on('error', reject)
    req.end()
  })
}

async function until(fn, what, ms = 3000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.fail(`timed out waiting for ${what}`)
}

/** A fake Google (token, revoke) and a mailbox with nothing in it. */
function fakeGoogle({ scope = GOOGLE_SCOPES.gmail_channel.join(' ') } = {}) {
  const seen = { exchanges: 0, revokes: 0, gmail: [] }
  const { fetch } = createFakeFetch((url, init = {}) => {
    if (url === GOOGLE_TOKEN_URL) {
      seen.exchanges += 1
      return { body: { access_token: ACCESS, refresh_token: REFRESH, expires_in: 3599, scope, token_type: 'Bearer' } }
    }
    if (url === GOOGLE_REVOKE_URL) {
      seen.revokes += 1
      return { status: 200, body: '' }
    }
    const u = new URL(url)
    assert.equal(u.hostname, GMAIL_HOST)
    seen.gmail.push(u.pathname)
    if (u.pathname.endsWith('/profile')) return { body: { emailAddress: MAILBOX, historyId: '5000' } }
    if (u.pathname.endsWith('/history')) return { body: { historyId: '5000' } }
    return { status: 404, body: {} }
  })
  return { fetch, seen }
}

function world({ withClient = true, google = fakeGoogle() } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-gmail-signin-'))
  const store = createMemoryCredentialStore()
  const client = createGoogleClient(store.scoped(GOOGLE_CLIENT_ID))
  if (withClient) client.save({ clientId: CLIENT_ID, clientSecret: 'GOCSPX-gmail-channel-secret' })
  const oauth = createGoogleOAuth({ connectorId: 'gmail_channel', credentials: store.scoped('gmail_channel'), client, fetch: google.fetch, sleep: async () => {} })
  const values = { JARVIS_CHANNELS: '1', JARVIS_GMAIL: '1' }
  const svc = createChannelService({
    setting: (k) => values[k],
    openAllowlist: () => openAllowlist(),
    runTurn: async () => ({ text: 'ok', sensitivity: 'public' }),
    killSwitch: createKillSwitch(),
    adapterDeps: { gmailOAuth: oauth, fetch: google.fetch, sleep: fastSleep, gmailUsageFile: join(dir, 'usage.json') },
    gmailSignIn: () => oauth,
    log: quiet,
  })
  return { svc, oauth, google, store, values, close: async () => { await svc.close(); rmSync(dir, { recursive: true, force: true }) } }
}
const post = (svc, path, body = {}) => svc.handle({ method: 'POST', path, body })

test('signed out: the switch alone does not start the channel, and the status says so', async () => {
  const w = world()
  try {
    await w.svc.apply()
    const g = w.svc.status().channels.gmail
    assert.equal(g.on, true)
    assert.equal(g.tokenSet, false)
    assert.equal(g.running, false)
    assert.deepEqual({ available: g.signIn.available, signingIn: g.signIn.signingIn }, { available: true, signingIn: false })
    assert.equal(w.google.seen.gmail.length, 0, 'nothing is read from Gmail')
    assert.equal(signInNote(g), 'Not signed in.')
    assert.equal(runningNote(true, g, channelCard('gmail')), 'Needs a Google sign-in.')
  } finally {
    await w.close()
  }
})

test('sign-in without a Google client says to add it in Connectors first', async () => {
  const w = world({ withClient: false })
  try {
    const r = await post(w.svc, '/channels/gmail/signin')
    assert.equal(r.status, 409)
    assert.equal(r.body.ok, false)
    assert.match(r.body.reason, /Settings → Connectors/)
  } finally {
    await w.close()
  }
})

test('sign-in round trip: Google page, consent, channel starts; test shows the mailbox; sign-out revokes and stops', async () => {
  const w = world()
  try {
    const begun = await post(w.svc, '/channels/gmail/signin')
    assert.equal(begun.status, 200)
    const url = new URL(begun.body.url)
    assert.equal(url.hostname, 'accounts.google.com')
    const q = url.searchParams
    assert.deepEqual(q.get('scope').split(' ').map((x) => x.split('/').pop()), ['gmail.readonly', 'gmail.send'], 'only read and send')
    assert.ok(!begun.body.url.includes('GOCSPX'), 'the client secret is not in the link')
    assert.equal(w.svc.status().channels.gmail.signIn.signingIn, true)
    assert.equal(w.svc.status().channels.gmail.running, false)

    assert.equal(await visit(`${q.get('redirect_uri')}/?code=good-code&state=${encodeURIComponent(q.get('state'))}`), 200)
    await until(() => w.svc.status().channels.gmail.running, 'the channel to start after sign-in')
    const g = w.svc.status().channels.gmail
    assert.equal(g.tokenSet, true)
    assert.equal(g.signIn.signingIn, false)
    assert.equal(g.health.mailbox, '…@example.com', 'the mailbox is shown partly hidden')
    assert.equal(signInNote(g), 'Signed in as …@example.com.')

    const t = await post(w.svc, '/channels/test', { channel: 'gmail' })
    assert.equal(t.status, 200)
    assert.ok(!JSON.stringify([begun, t, w.svc.status()]).includes(REFRESH), 'no token reaches the page')

    const out = await post(w.svc, '/channels/gmail/signout')
    assert.equal(out.status, 200)
    assert.equal(out.body.revokedAtGoogle, true)
    assert.equal(w.google.seen.revokes, 1)
    const after = w.svc.status().channels.gmail
    assert.equal(after.tokenSet, false)
    assert.equal(after.running, false)
    assert.equal(w.store.scoped('gmail_channel').get('refresh_token'), null)
  } finally {
    await w.close()
  }
})

test('declining a permission keeps nothing, shows the reason, and the channel stays off', async () => {
  const w = world({ google: fakeGoogle({ scope: 'openid' }) })
  try {
    const begun = await post(w.svc, '/channels/gmail/signin')
    const q = new URL(begun.body.url).searchParams
    await visit(`${q.get('redirect_uri')}/?code=good-code&state=${encodeURIComponent(q.get('state'))}`)
    await until(() => !w.svc.status().channels.gmail.signIn.signingIn, 'the sign-in to end')
    const g = w.svc.status().channels.gmail
    assert.equal(g.tokenSet, false)
    assert.equal(g.running, false)
    assert.equal(g.signIn.state, 'attention')
    assert.equal(signInNote(g), g.signIn.detail)
    assert.ok(g.signIn.detail.length > 0)
  } finally {
    await w.close()
  }
})

test('without sign-in support the card says so and the routes refuse', async () => {
  const w = world()
  try {
    const bare = createChannelService({
      setting: (k) => w.values[k],
      openAllowlist: () => openAllowlist(),
      runTurn: async () => ({ text: 'ok' }),
      killSwitch: createKillSwitch(),
      log: quiet,
    })
    assert.equal((await post(bare, '/channels/gmail/signin')).status, 404)
    assert.equal((await post(bare, '/channels/gmail/signout')).status, 404)
    assert.equal(bare.status().channels.gmail.tokenSet, false)
    assert.equal(bare.status().channels.gmail.signIn.available, false)
    await bare.close()
  } finally {
    await w.close()
  }
})
