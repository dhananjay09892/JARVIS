/**
 * Home Assistant, behind an entity allow-list (plan 09 phase 1, Q102).
 *
 *   createHomeAssistant({ url, token, allowed, enabled, allowWrites, request })
 *     .status()                      → { enabled, configured, writes, allowed: n }
 *     .candidates()                  → every entity HA has, with `allowed` flags (for the picker)
 *     .list()                        → allow-listed entities only
 *     .state(entityId)               → one allow-listed entity
 *     .control(entityId, action)     → turn_on | turn_off | toggle on a free-tier entity
 *
 * `audit` hears every control call, done or refused: the entity, the action and
 * the outcome, never the token.
 *
 * Rules (the safety rules are not options):
 *  - Off until the owner switches it on. With no URL or token it does nothing.
 *  - Only entities on the allow-list can be read or controlled. Anything else is
 *    refused before a request leaves, and never appears in a result.
 *  - Control needs general writes (JARVIS_ALLOW_WRITES), like every other action
 *    that changes the world, and only for lights, switches, fans and media players.
 *    Locks, garage doors, alarms, ovens, climate and covers are refused here;
 *    they get their own risk tiers, approval and undo in the next task.
 *  - The token comes from the secret store, goes only in the Authorization header
 *    of requests to the configured Home Assistant address, and is never put in a
 *    result, an error or a log line.
 *  - The address must be http or https, with no embedded login, and redirects are
 *    not followed (a redirect would carry the token somewhere else).
 */

const ENTITY = /^[a-z_]+\.[a-z0-9_]+$/
/** Domains this slice may control. Everything else is read-only until tiers exist. */
export const FREE_DOMAINS = Object.freeze(['light', 'switch', 'fan', 'media_player'])
/** Domains that are never controlled from here, named so the refusal can say why. */
export const TIERED_DOMAINS = Object.freeze(['lock', 'alarm_control_panel', 'cover', 'climate', 'valve', 'siren', 'water_heater', 'vacuum', 'camera', 'script', 'automation', 'scene', 'button', 'remote'])
export const ACTIONS = Object.freeze({ turn_on: 'turn_on', turn_off: 'turn_off', toggle: 'toggle' })
export const MAX_ALLOWED = 200
const TIMEOUT_MS = 8000

const domainOf = (id) => id.slice(0, id.indexOf('.'))

/** Turn the setting text ("light.kitchen, switch.fan" or "none") into a clean list. */
export function parseAllowList(text) {
  if (typeof text !== 'string') return []
  const out = []
  for (const part of text.split(/[\s,;]+/)) {
    const id = part.trim().toLowerCase()
    if (id && id !== 'none' && ENTITY.test(id) && !out.includes(id)) out.push(id)
  }
  return out.slice(0, MAX_ALLOWED)
}

export function formatAllowList(ids) {
  const clean = parseAllowList((ids ?? []).join(','))
  return clean.length ? clean.join(',') : 'none'
}

/** The address of the Home Assistant box, or a reason it cannot be used. */
export function checkUrl(text) {
  let u
  try { u = new URL(String(text ?? '').trim()) } catch { return { ok: false, reason: 'The Home Assistant address is not a web address.' } }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'The Home Assistant address must start with http:// or https://.' }
  if (u.username || u.password) return { ok: false, reason: 'Do not put a login in the address; use the token setting.' }
  return { ok: true, base: `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}` }
}

/** The real transport: fetch with a timeout and no redirects. Tests pass their own. */
export async function httpRequest({ method, url, token, body }) {
  const res = await fetch(url, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (res.status >= 300 && res.status < 400) return { status: 502, json: null }
  let json = null
  try { json = await res.json() } catch { json = null }
  return { status: res.status, json }
}

const shape = (s) => ({
  entity: s.entity_id,
  domain: domainOf(s.entity_id),
  name: String(s.attributes?.friendly_name ?? s.entity_id).slice(0, 120),
  state: String(s.state ?? 'unknown').slice(0, 60),
})

export function createHomeAssistant({
  url = () => '',
  token = () => null,
  allowed = () => [],
  enabled = () => false,
  allowWrites = () => false,
  request = httpRequest,
  audit = null,
} = {}) {
  const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra })
  const allowSet = () => {
    const a = allowed()
    return new Set(parseAllowList(Array.isArray(a) ? a.join(',') : a))
  }

  const ready = () => {
    if (!enabled()) return fail('Home Assistant is switched off.')
    const u = checkUrl(url())
    if (!u.ok) return fail(u.reason)
    const t = token()
    if (!t) return fail('Add the Home Assistant token in Settings first.')
    return { ok: true, base: u.base, token: t }
  }

  const call = async (r, method, path, body) => {
    let out
    try { out = await request({ method, url: `${r.base}${path}`, token: r.token, body }) } catch { return fail('Home Assistant did not answer.') }
    if (out.status === 401 || out.status === 403) return fail('Home Assistant refused the token.')
    if (out.status === 404) return fail('Home Assistant does not know that.')
    if (out.status < 200 || out.status >= 300) return fail('Home Assistant could not do that.')
    return { ok: true, json: out.json }
  }

  const refuseUnlisted = (id) => {
    if (typeof id !== 'string' || !ENTITY.test(id)) return fail('That is not an entity name.')
    if (!allowSet().has(id)) return fail('That device is not on your allowed list.')
    return null
  }

  const record = (entity, action, ok) => {
    try {
      audit?.({ type: 'home', actor: 'system', entity, action: ACTIONS[action] ?? 'other', state: ok ? 'done' : 'refused' })
    } catch { /* a log that cannot be written never changes the answer */ }
  }

  const switchDevice = async (id, action) => {
    const no = refuseUnlisted(id)
    if (no) return no
    const service = ACTIONS[action]
    if (!service) return fail('Say turn_on, turn_off or toggle.')
    const domain = domainOf(id)
    if (!FREE_DOMAINS.includes(domain)) {
      return fail(TIERED_DOMAINS.includes(domain)
        ? `Controlling a ${domain.replace(/_/g, ' ')} needs the risk tiers, which are not built yet, so it can only be read.`
        : 'JARVIS cannot control that kind of device yet.')
    }
    if (!allowWrites()) return fail('Controlling devices needs JARVIS_ALLOW_WRITES to be on.')
    const r = ready()
    if (!r.ok) return r
    const got = await call(r, 'POST', `/api/services/${domain}/${service}`, { entity_id: id })
    if (!got.ok) return got
    return { ok: true, entity: id, action: service }
  }

  return Object.freeze({
    status() {
      const u = checkUrl(url())
      return { enabled: Boolean(enabled()), configured: u.ok && Boolean(token()), writes: Boolean(allowWrites()), allowed: allowSet().size }
    },

    /** Everything Home Assistant has, so the owner can pick; nothing here can be controlled until it is allowed. */
    async candidates() {
      const r = ready()
      if (!r.ok) return r
      const got = await call(r, 'GET', '/api/states')
      if (!got.ok) return got
      if (!Array.isArray(got.json)) return fail('Home Assistant sent something unexpected.')
      const on = allowSet()
      const entities = got.json
        .filter((s) => typeof s?.entity_id === 'string' && ENTITY.test(s.entity_id))
        .map((s) => ({ ...shape(s), allowed: on.has(s.entity_id), controllable: FREE_DOMAINS.includes(domainOf(s.entity_id)) }))
        .sort((a, b) => a.entity.localeCompare(b.entity))
      return { ok: true, entities }
    },

    async list() {
      const r = ready()
      if (!r.ok) return r
      const on = allowSet()
      if (!on.size) return { ok: true, entities: [] }
      const got = await call(r, 'GET', '/api/states')
      if (!got.ok) return got
      if (!Array.isArray(got.json)) return fail('Home Assistant sent something unexpected.')
      const entities = got.json.filter((s) => on.has(s?.entity_id)).map(shape).sort((a, b) => a.entity.localeCompare(b.entity))
      return { ok: true, entities }
    },

    async state(id) {
      const no = refuseUnlisted(id)
      if (no) return no
      const r = ready()
      if (!r.ok) return r
      const got = await call(r, 'GET', `/api/states/${id}`)
      if (!got.ok) return got
      if (!got.json || got.json.entity_id !== id) return fail('Home Assistant sent something unexpected.')
      return { ok: true, entity: shape(got.json) }
    },

    async control(id, action) {
      const out = await switchDevice(id, action)
      record(id, action, out.ok)
      return out
    },
  })
}
