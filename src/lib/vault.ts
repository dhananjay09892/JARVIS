import { BRIDGE_HTTP_URL } from '../config'
import type { Obligation, Subscriptions, VaultRecord, VaultStats } from './vaultView'

export * from './vaultView'

/** Settings → Documents: the page's side of the bridge's /vault routes. */

type Result<T> = { ok: boolean; reason?: string } & T

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Result<T>> {
  try {
    const res = await fetch(`${BRIDGE_HTTP_URL}/vault/${path}`, {
      method,
      headers: method === 'POST' ? { 'content-type': 'application/json' } : undefined,
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
      signal: AbortSignal.timeout(60_000),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok && data.ok !== false) return { ok: false, reason: 'That did not work.' } as Result<T>
    return data
  } catch {
    return { ok: false, reason: 'The bridge did not answer.' } as Result<T>
  }
}

export async function getVaultStats(): Promise<VaultStats> {
  const res = await fetch(`${BRIDGE_HTTP_URL}/vault/stats`, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error('Could not read the document vault.')
  return res.json()
}

export const listVault = () => call<{ records: VaultRecord[] }>('GET', 'list')
export const fileText = (name: string, text: string) => call<{ record: VaultRecord & { duplicate?: boolean } }>('POST', 'ingest', { name, text })
export const fileBase64 = (name: string, base64: string) => call<{ record: VaultRecord & { duplicate?: boolean } }>('POST', 'ingest', { name, base64 })
export const confirmRecord = (id: string, edits: Record<string, string>) => call<{ record: VaultRecord }>('POST', 'confirm', { id, edits })
export const removeRecord = (id: string) => call<{ removed: boolean }>('POST', 'remove', { id })
export const listObligations = () => call<{ overdue: Obligation[]; upcoming: Obligation[] }>('GET', 'obligations')
/** The statement is read in memory by the bridge; nothing is stored. */
export const readStatement = (csv: string) => call<Subscriptions>('POST', 'subscriptions', { csv })
