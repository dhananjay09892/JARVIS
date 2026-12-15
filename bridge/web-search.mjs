/**
 * Web search for the work desk (plan 33, Q147). The owner brings their own
 * Brave Search API key (kept in the OS keychain). Only the question text goes
 * to the search service; what comes back is a list of page addresses, nothing
 * more. The desk then reads each address through the guarded fetcher, so a
 * search result is never trusted: a title or snippet is not used at all.
 * Without a key, `configured()` is false and nothing is sent.
 */
export const SEARCH_ENDPOINT = 'https://api.search.brave.com/res/v1/web/search'
export const SEARCH_TIMEOUT_MS = 10_000

/**
 * @param {object} o
 * @param {() => string | undefined} o.apiKey the owner's key, read each time
 * @param {typeof fetch} [o.fetchImpl]
 */
export function createWebSearch({ apiKey, fetchImpl = globalThis.fetch }) {
  const key = () => { try { return String(apiKey() ?? '').trim() } catch { return '' } }
  return {
    configured: () => key() !== '',
    /** @returns {Promise<string[]>} up to `limit` distinct https page addresses */
    async find(query, limit = 6) {
      const k = key()
      const q = typeof query === 'string' ? query.trim().slice(0, 400) : ''
      if (!k || !q) return []
      const url = `${SEARCH_ENDPOINT}?${new URLSearchParams({ q, count: String(Math.min(20, Math.max(1, limit * 2))) })}`
      const res = await fetchImpl(url, {
        headers: { Accept: 'application/json', 'X-Subscription-Token': k },
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
        redirect: 'error',
      })
      if (!res.ok) throw new Error(`Search failed (${res.status}).`)
      const body = await res.json()
      const out = []
      for (const r of Array.isArray(body?.web?.results) ? body.web.results : []) {
        let u
        try { u = new URL(String(r?.url ?? '')) } catch { continue }
        if (u.protocol !== 'https:') continue
        u.hash = ''
        const s = u.toString()
        if (!out.includes(s)) out.push(s)
        if (out.length >= limit) break
      }
      return out
    },
  }
}
