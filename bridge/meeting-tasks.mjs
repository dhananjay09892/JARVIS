/**
 * Task drafts from approved meeting action items (plan 33, task Q138).
 *
 * An action item the owner approved in the minutes can be turned into a task
 * draft. A draft is only text held in the draft gate (research-mission.mjs):
 * it waits for the owner to read, edit and approve it, and this module has no
 * way to create a task in any task system. Items that are still pending or
 * were dismissed never become drafts. One draft per action item.
 *
 * Meeting text is untrusted: it is clipped and shown, never followed.
 */
import { createDraftGate } from './research-mission.mjs'

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g
const oneLine = (s, n) => String(s ?? '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, n)

/** The draft text for one approved action item, or null when it is not approved. */
export function taskDraftFrom(minutes, action) {
  if (!minutes || !action || action.state !== 'approved') return null
  const title = oneLine(action.text, 240)
  if (!title) return null
  const lines = [title]
  if (action.owner) lines.push(`Owner: ${oneLine(action.owner, 60)}`)
  if (action.due) lines.push(`Due: ${oneLine(action.due, 40)}`)
  lines.push(`From the meeting "${oneLine(minutes.title, 120) || 'Meeting'}"`)
  return { to: 'Task list', text: lines.join('\n') }
}

/**
 * @param {object} o
 * @param {(id: string) => object | null} o.minutes reads saved minutes in full
 */
export function createTaskDrafts({ minutes, gate = createDraftGate({ now: () => Date.now() }) } = {}) {
  if (typeof minutes !== 'function') throw new TypeError('Task drafts need a way to read minutes.')
  const byItem = new Map()
  return {
    /** Writes (or returns the existing) draft for one approved action item. */
    draft(minutesId, actionId) {
      const m = minutes(String(minutesId))
      if (!m) return { ok: false, reason: 'No such minutes.' }
      const a = (Array.isArray(m.actions) ? m.actions : []).find((x) => x.id === String(actionId))
      if (!a) return { ok: false, reason: 'No such action item.' }
      if (a.state !== 'approved') return { ok: false, reason: 'Approve the action item first.' }
      const key = `${m.id}:${a.id}`
      const known = byItem.get(key)
      if (known && gate.get(known)) return { ok: true, draft: gate.get(known), existing: true }
      const made = taskDraftFrom(m, a)
      if (!made) return { ok: false, reason: 'That item has no text to make a task from.' }
      const out = gate.create(made)
      if (out.ok) byItem.set(key, out.draft.id)
      return out
    },
    revise: (id, text) => gate.revise(id, text),
    approve: (id, seenText) => gate.approve(id, seenText),
    get: (id) => gate.get(id),
    list: () => gate.list(),
    discard(id) {
      for (const [k, v] of byItem) if (v === id) byItem.delete(k)
      return gate.discard(id)
    },
  }
}
