/**
 * HTTP routes for the work desk (plan 33, Q140), kept apart from server.mjs so
 * they can be tested without a network.
 *
 *   GET  /work/stats             counts (open like the other stats)
 *   GET  /work/samples           style samples (id, approved, short preview)
 *   GET  /work/drafts            held drafts
 *   GET  /work/study/due         cards due now
 *   GET  /work/send-targets      the owner's own send targets (id, name, host)
 *   POST /work/research          { question, urls[] }
 *   POST /work/samples           { text }            POST /work/samples/approve { id, approved }
 *   POST /work/samples/remove    { id }              POST /work/samples/forget
 *   POST /work/draft             { brief, to, feedback[] }
 *   POST /work/draft/revise      { id, text }        POST /work/draft/approve { id, text }
 *   POST /work/draft/discard     { id }
 *   POST /work/draft/send        { id, target }  approved drafts only, through the target's sender
 *   POST /work/study/notes       { notes: [{id, text}] }
 *   POST /work/study/grade       { id, grade }       POST /work/study/forget { noteId }
 *
 * An approved draft is sent only by /work/draft/send, to a target the owner added.
 * `handle()` returns `{ status, body }` or null for a path that is not ours.
 * The server checks the Origin for everything but GET and the kill switch for
 * everything that writes; `gate` is that kill-switch check.
 */
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v) => (typeof v === 'string' ? v : '')
const reply = (status, body) => ({ status, body })

export function createWorkRoutes({ desk, gate = () => null }) {
  return {
    async handle({ method, path, body }) {
      if (path !== '/work' && !path.startsWith('/work/')) return null
      if (method === 'GET') {
        if (path === '/work/stats') return reply(200, desk.stats())
        if (path === '/work/samples') return reply(200, { samples: desk.samples(), profile: desk.profile() })
        if (path === '/work/drafts') return reply(200, { drafts: desk.drafts() })
        if (path === '/work/study/due') return reply(200, desk.due())
        if (path === '/work/send-targets') return reply(200, desk.sendTargets())
        return reply(404, { ok: false })
      }
      if (method !== 'POST') return reply(404, { ok: false })
      if (!isRecord(body)) return reply(400, { ok: false, reason: 'Send JSON.' })
      // Forgetting never needs the kill switch to be off.
      if (path === '/work/samples/forget') return reply(200, desk.forgetSamples())
      if (path === '/work/samples/remove') return reply(200, desk.removeSample(str(body.id)))
      if (path === '/work/draft/discard') return reply(200, desk.discardDraft(str(body.id)))
      if (path === '/work/study/forget') return reply(200, desk.forgetNote(str(body.noteId)))
      const blocked = gate()
      if (blocked) return reply(423, { ok: false, reason: blocked })
      let out
      switch (path) {
        case '/work/research': out = await desk.research({ question: body.question, urls: body.urls }); break
        case '/work/samples': out = desk.addSample(body.text); break
        case '/work/samples/approve': out = desk.approveSample(str(body.id), body.approved !== false); break
        case '/work/draft': out = await desk.draft({ brief: body.brief, to: body.to, feedback: body.feedback }); break
        case '/work/draft/revise': out = desk.reviseDraft(str(body.id), str(body.text)); break
        case '/work/draft/approve': out = desk.approveDraft(str(body.id), str(body.text)); break
        case '/work/draft/send': out = await desk.sendDraft(str(body.id), str(body.target)); break
        case '/work/study/notes': out = await desk.addNotes(body.notes); break
        case '/work/study/grade': out = desk.grade(str(body.id), body.grade); break
        default: return reply(404, { ok: false })
      }
      return reply(200, out)
    },
  }
}
