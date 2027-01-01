/**
 * Routes for Home Assistant (Q102): pure functions over the client, tested without a server.
 *
 *   createHomeRoutes({ home, getAllowed, setAllowed }).handle({ method, path, body }) → Promise<{ status, body }> | null
 *
 * The allow-list is edited here and nowhere else: POST /home/allow replaces it
 * with the entity names sent. Reading and controlling go through the client,
 * which refuses anything not on the list.
 */
import { formatAllowList, parseAllowList, MAX_ALLOWED } from './home-assistant.mjs'

export function createHomeRoutes({ home, getAllowed = () => [], setAllowed = () => {} } = {}) {
  const fail = (status, reason) => ({ status, body: { ok: false, reason } })
  const reply = (r) => ({ status: r.ok ? 200 : 200, body: r })
  return Object.freeze({
    async handle({ method, path, body } = {}) {
      if (typeof path !== 'string' || !path.startsWith('/home/')) return null
      if (method === 'GET' && path === '/home/stats') return { status: 200, body: home().status() }
      if (method === 'GET' && path === '/home/entities') return reply(await home().list())
      if (method === 'GET' && path === '/home/candidates') return reply(await home().candidates())
      if (method !== 'POST') return null
      if (!body || typeof body !== 'object') return fail(400, 'Send JSON.')
      // The page asks with POST: a browser sends no Origin on a same-origin GET,
      // and the bridge answers this route only to its own pages.
      if (path === '/home/candidates') return reply(await home().candidates())
      if (path === '/home/allow') {
        if (!Array.isArray(body.entities)) return fail(400, 'Send the list of entities.')
        if (body.entities.length > MAX_ALLOWED) return fail(400, `At most ${MAX_ALLOWED} devices can be allowed.`)
        if (!body.entities.every((e) => typeof e === 'string')) return fail(400, 'Entity names must be text.')
        const clean = parseAllowList(body.entities.join(','))
        if (clean.length !== new Set(body.entities.map((e) => e.trim().toLowerCase())).size) return fail(400, 'One of the entity names is not valid.')
        setAllowed(formatAllowList(clean))
        return { status: 200, body: { ok: true, allowed: getAllowed() } }
      }
      if (path === '/home/state') return reply(await home().state(body.entity))
      if (path === '/home/control') return reply(await home().control(body.entity, body.action))
      return null
    },
  })
}
