import { BRIDGE_HTTP_URL } from '../config'
import type { SendTarget, WorkCard, WorkDraft, WorkReport, WorkSample, WorkStats } from './workView'

export * from './workView'

/** Settings → Work: the page's side of the bridge's /work routes. A draft is sent only once approved, to a target the owner added. */

type Result = { ok: boolean; reason?: string }

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BRIDGE_HTTP_URL}${path}`, { signal: AbortSignal.timeout(5000) })
  if (!res.ok) throw new Error('Could not read the work desk.')
  return res.json()
}

async function post<T extends Result = Result>(path: string, body: object = {}, timeout = 15_000): Promise<T> {
  try {
    const res = await fetch(`${BRIDGE_HTTP_URL}/work/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok && data.ok !== false) return { ok: false, reason: 'That did not work.' } as T
    return data
  } catch {
    return { ok: false, reason: 'The bridge did not answer.' } as T
  }
}

export const getWorkStats = () => get<WorkStats>('/work/stats')
export const listSamples = () => get<{ samples: WorkSample[] }>('/work/samples').then((r) => r.samples)
export const listDrafts = () => get<{ drafts: WorkDraft[] }>('/work/drafts').then((r) => r.drafts)
/** Never throws: no drafts is the same as an unreachable bridge. */
export const listDraftsSafe = () => listDrafts().catch(() => [] as WorkDraft[])
export const listDueCards = () => get<{ ok: boolean; cards?: WorkCard[] }>('/work/study/due').then((r) => r.cards ?? [])

/** Never throws: no targets is the same as an unreachable bridge. */
export const listSendTargets = () => get<{ targets?: SendTarget[] }>('/work/send-targets').then((r) => r.targets ?? []).catch(() => [] as SendTarget[])

export const runResearch = (question: string, urls: string[]) => post<WorkReport>('research', { question, urls }, 180_000)
export const addSample = (text: string) => post('samples', { text })
export const approveSample = (id: string, approved: boolean) => post('samples/approve', { id, approved })
export const removeSample = (id: string) => post('samples/remove', { id })
export const forgetSamples = () => post('samples/forget')
export const makeDraft = (brief: string, to: string) => post('draft', { brief, to }, 180_000)
export const reviseDraft = (id: string, text: string) => post('draft/revise', { id, text })
export const approveDraft = (id: string, text: string) => post('draft/approve', { id, text })
export const sendDraft = (id: string, target: string) => post('draft/send', { id, target }, 120_000)
export const discardDraft = (id: string) => post('draft/discard', { id })
export const addNotes = (id: string, text: string) => post('study/notes', { notes: [{ id, text }] }, 180_000)
export const gradeCard = (id: string, grade: number) => post('study/grade', { id, grade })
export const forgetNote = (noteId: string) => post('study/forget', { noteId })
