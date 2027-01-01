import { BRIDGE_HTTP_URL } from '../config'
import type { HomeDevice } from './homeView'

export * from './homeView'

/** Settings → Smart home: the page's side of the bridge's /home routes. */

type Result<T> = { ok: boolean; reason?: string } & T

/** POST only: a same-origin GET carries no Origin header, and the bridge requires one. */
async function post<T>(path: string, body: unknown = {}): Promise<Result<T>> {
  try {
    const res = await fetch(`${BRIDGE_HTTP_URL}/home/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok && data.ok !== false) return { ok: false, reason: 'That did not work.' } as Result<T>
    return data
  } catch {
    return { ok: false, reason: 'The bridge did not answer.' } as Result<T>
  }
}

export const listDevices = () => post<{ entities: HomeDevice[] }>('candidates')
export const allowDevices = (entities: string[]) => post<object>('allow', { entities })
