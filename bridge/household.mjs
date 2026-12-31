/**
 * Household roles, guest mode and the emergency phrase (plan 30, Q109).
 *
 * This module only says which role a turn is read at and whether the
 * emergency phrase was said. What a role may do is decided in one place, the
 * policy engine (policy.mjs, `forSpeaker`). Nothing here grants anything.
 */
import { randomUUID } from 'node:crypto'

/** Least to most restricted. Anything unknown counts as a guest. */
const RANK = Object.freeze({ owner: 0, member: 1, child: 2, guest: 3 })
const known = (role) => (Object.hasOwn(RANK, role) ? role : 'guest')

/**
 * The role of a new turn. Guest mode makes everyone a guest. Otherwise the
 * recognised speaker's role applies while household roles are on; typed text,
 * or no voice checked, is the owner's.
 */
export function turnRole({ guestMode = false, enforce = true, speaker = null } = {}) {
  if (guestMode) return 'guest'
  if (!enforce || !speaker) return 'owner'
  return known(speaker.role)
}

/**
 * The role the policy engine reads while a session works. Turns queue, so it
 * is the most restricted role of any turn not yet finished: an owner speaking
 * while a guest's turn runs does not widen that turn. `ttlMs` stops a turn
 * that never reports back from restricting the session for ever.
 */
export function createTurnRoles({ clock = Date.now, ttlMs = 10 * 60_000 } = {}) {
  let pending = []
  let last = 'owner'
  return {
    start(role) {
      pending.push({ role: known(role), at: clock() })
    },
    finish() {
      const done = pending.shift()
      if (done) last = done.role
    },
    current() {
      pending = pending.filter((t) => clock() - t.at < ttlMs)
      if (!pending.length) return last
      return pending.reduce((a, t) => (RANK[t.role] > RANK[a] ? t.role : a), 'owner')
    },
  }
}

const words = (text) =>
  String(text ?? '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()

/**
 * Whether the emergency phrase was said: the whole phrase, as whole words,
 * anywhere in the utterance. The wake word may already have been removed from
 * what arrives, so for "jarvis help me" an utterance of exactly "help me"
 * counts too. An empty or one-word phrase (the setting's 'off') is off.
 */
export function saidEmergency(said, phrase) {
  const want = words(phrase)
  if (!want.includes(' ')) return false
  const heard = words(said)
  if (` ${heard} `.includes(` ${want} `)) return true
  return want.startsWith('jarvis ') && heard === want.slice('jarvis '.length)
}

/** The urgent alert the notification policy gets (shared/contracts.ts `Notification`). */
export function emergencyNotification(now = Date.now()) {
  return {
    v: 1,
    id: `emergency-${randomUUID()}`,
    ts: now,
    source: 'emergency',
    urgency: 'urgent',
    audience: ['household'],
    privacy: 'public',
    title: 'Emergency phrase said',
    body: 'Someone said the emergency phrase. Check on them.',
  }
}

/** The on-screen card for the same alert. */
export function emergencyPanel(id) {
  return {
    id,
    title: 'Emergency',
    html: '<p>The emergency phrase was said. Check on them.</p><p>JARVIS has not called anyone. If someone is in danger, call emergency services.</p>',
    anim: 'snap',
    slot: 'wide',
    accent: 'red',
    hold: 'sticky',
  }
}

export const EMERGENCY_REPLY =
  'I have raised an alert on this screen. I have not called anyone. If someone is in danger, call emergency services now.'
