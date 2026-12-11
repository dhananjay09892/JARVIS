import { useCallback, useEffect, useRef, useState } from 'react'
import type { PublicSettings } from '../lib/settings'
import { startMeetingMic, startMeetingSystemAudio, type MeetingMic } from '../lib/meetingMic'
import {
  abandonMeeting, approveFollowUp, approveTaskDraft, briefHeading, discardFollowUp, followUpStateText, listBriefs, listFollowUps, makeFollowUp, reviseFollowUp, type BriefView, type FollowUpDraft, canStart, discardTaskDraft, listTaskDrafts, makeTaskDraft, reviseTaskDraft,
  MODEL_SUMMARY_LABEL, STT_MODE_LABELS, SUMMARY_MODE_LABELS, getSttInfo, localSttProblem, parseSttMode, parseSummaryMode, type SttInfo, type SttMode, type SummaryMode, type TaskDraft, decideAction, deleteMinutes, endMeeting, forgetAllMinutes, getMeetingNotice, getMeetingStatus,
  getMinutes, keepDaysProblem, listMinutes, meetingStatsText, minutesRowText, startMeeting,
  type MeetingStatus, type Minutes, type MinutesRow, type Notice,
} from '../lib/meetings'

/**
 * Settings → Meetings (plan 33). Switch meeting minutes on, choose how long to
 * keep them, start and end a capture (the notice is shown first and the box
 * must be ticked), read the minutes, approve or dismiss each action item, and
 * delete minutes. Approving only marks the item. Everything is plain text.
 * "Listen on this computer's microphone" feeds speech-to-text lines (labelled
 * with the speaker when speaker ID knows them) into the capture while it runs.
 * Approved action items can become task drafts that wait for approval; nothing
 * creates a task. A model-written summary, when switched on, is labelled.
 */
export function Meetings({ settings, busy, patchSetting }: {
  settings: PublicSettings | null
  busy: boolean
  patchSetting: (change: Record<string, string>) => Promise<boolean>
}) {
  const [status, setStatus] = useState<MeetingStatus | null>(null)
  const [rows, setRows] = useState<MinutesRow[]>([])
  const [open, setOpen] = useState<Minutes | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [noticeShown, setNoticeShown] = useState(false)
  const [consent, setConsent] = useState(false)
  const [title, setTitle] = useState('')
  const [days, setDays] = useState('')
  const [note, setNote] = useState('')
  const [working, setWorking] = useState(false)
  const [restricted, setRestricted] = useState(false)
  const [useMic, setUseMic] = useState(true)
  const [useSystem, setUseSystem] = useState(false)
  const [drafts, setDrafts] = useState<TaskDraft[]>([])
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [briefs, setBriefs] = useState<BriefView[]>([])
  const [followUps, setFollowUps] = useState<FollowUpDraft[]>([])
  const mic = useRef<MeetingMic | null>(null)
  const [sttInfo, setSttInfo] = useState<SttInfo | null>(null)

  const on = (settings?.JARVIS_MEETINGS ?? '0') === '1'
  const keep = settings?.JARVIS_MEETINGS_KEEP_DAYS || '30'
  const sttMode: SttMode = parseSttMode(settings?.JARVIS_MEETINGS_STT)
  const summaryMode: SummaryMode = parseSummaryMode(settings?.JARVIS_MEETINGS_SUMMARY)
  const capturing = status?.capturing ?? null
  // The microphone is released whenever this screen goes away.
  useEffect(() => () => { void mic.current?.stop(); mic.current = null }, [])
  useEffect(() => { if (!capturing && mic.current) { void mic.current.stop(); mic.current = null } }, [capturing])

  const load = useCallback(() => {
    getMeetingStatus().then(setStatus).catch(() => setStatus(null))
    getSttInfo().then(setSttInfo).catch(() => setSttInfo(null))
    listMinutes().then(setRows).catch(() => setRows([]))
    listTaskDrafts().then(setDrafts).catch(() => setDrafts([]))
    listBriefs().then(setBriefs).catch(() => setBriefs([]))
    listFollowUps().then(setFollowUps).catch(() => setFollowUps([]))
  }, [])
  useEffect(load, [load, on])
  useEffect(() => {
    if (!on) return
    const id = setInterval(load, 5000)
    return () => clearInterval(id)
  }, [on, load])

  const showNotice = () => {
    getMeetingNotice().then((n) => { setNotice(n); setNoticeShown(true) }).catch(() => setNote('Could not read the notice, so capture cannot start.'))
  }

  const act = (fn: () => Promise<{ ok: boolean; reason?: string }>, ok: string, after?: () => void) => {
    setWorking(true)
    setNote('')
    void fn()
      .then((r) => { setNote(r.ok ? ok : (r.reason ?? 'That did not work.')); if (r.ok) after?.() })
      .finally(() => { setWorking(false); load() })
  }

  const disabled = busy || working || !settings
  return (
    <section aria-label="Meetings">
      <h4>Meetings</h4>
      <p className="mem-note">
        Turn a meeting you start into written minutes: a summary, decisions and action items that wait for your approval. Only text is kept, never the sound, and minutes stay on this computer. Switched off, nothing is captured and saved minutes are deleted.
      </p>
      <label>
        <input
          type="checkbox"
          checked={on}
          disabled={disabled}
          onChange={(e) => {
            if (!e.target.checked && !window.confirm('Switch off and delete all saved minutes?')) return
            void patchSetting({ JARVIS_MEETINGS: e.target.checked ? '1' : '0' }).then((ok) => {
              if (ok && !e.target.checked) { void abandonMeeting().then(() => forgetAllMinutes()).finally(load); setNoticeShown(false); setConsent(false) }
              else load()
            })
          }}
        />{' '}
        Make meeting minutes
      </label>
      {on && (
        <>
          <p>
            <label>
              Keep minutes for{' '}
              <input
                type="text"
                inputMode="numeric"
                size={4}
                value={days || keep}
                disabled={disabled}
                aria-label="Days to keep minutes"
                onChange={(e) => setDays(e.target.value)}
              />{' '}
              days
            </label>{' '}
            <button
              disabled={disabled || !days || days === keep}
              onClick={() => {
                const problem = keepDaysProblem(days)
                if (problem) return setNote(problem)
                void patchSetting({ JARVIS_MEETINGS_KEEP_DAYS: days.trim() }).then((ok) => { if (ok) setDays(''); load() })
              }}
            >
              Save
            </button>
          </p>

          <p>
            <label>
              Speech-to-text{' '}
              <select
                value={sttMode}
                disabled={disabled || !!capturing}
                aria-label="Meeting speech-to-text"
                onChange={(e) => { setNoticeShown(false); void patchSetting({ JARVIS_MEETINGS_STT: e.target.value }).then(load) }}
              >
                {(Object.keys(STT_MODE_LABELS) as SttMode[]).map((m) => <option key={m} value={m}>{STT_MODE_LABELS[m]}</option>)}
              </select>
            </label>
            {sttMode === 'local' && localSttProblem(sttInfo) && <span className="mem-note"> {localSttProblem(sttInfo)}</span>}
          </p>

          <p>
            <label>
              Model-written summary{' '}
              <select
                value={summaryMode}
                disabled={disabled}
                aria-label="Model-written summary"
                onChange={(e) => void patchSetting({ JARVIS_MEETINGS_SUMMARY: e.target.value }).then(load)}
              >
                {(Object.keys(SUMMARY_MODE_LABELS) as SummaryMode[]).map((m) => <option key={m} value={m}>{SUMMARY_MODE_LABELS[m]}</option>)}
              </select>
            </label>
          </p>

          {capturing ? (
            <p>
              <strong>Capturing: {capturing.title}</strong> <span className="mem-note">({capturing.lines} lines)</span>{' '}
              <button disabled={disabled} onClick={() => act(async () => { await mic.current?.stop(); mic.current = null; const r = await endMeeting(capturing.id); return r.ok && r.summary && !r.summary.ok && summaryMode !== 'off' ? { ok: true, reason: r.summary.reason } : r }, 'Meeting ended. The minutes are below.')}>
                End and make minutes
              </button>{' '}
              <button disabled={disabled} onClick={() => act(async () => { await mic.current?.stop(); mic.current = null; return abandonMeeting() }, 'Dropped. No minutes were made.')}>
                Drop it
              </button>
            </p>
          ) : (
            <div>
              {!noticeShown ? (
                <button disabled={disabled} onClick={showNotice}>Start a meeting…</button>
              ) : (
                <div className="conn-card" role="group" aria-label="Recording notice">
                  <p><strong>Before you start</strong></p>
                  <p>{notice?.text}</p>
                  <label>
                    <input type="checkbox" checked={consent} disabled={disabled} onChange={(e) => setConsent(e.target.checked)} />{' '}
                    Everyone on the call knows and agrees
                  </label>
                  <br />
                  <label>
                    <input type="checkbox" checked={useMic} disabled={disabled} onChange={(e) => setUseMic(e.target.checked)} />{' '}
                    Listen on this computer's microphone (each few seconds are sent to speech-to-text, then dropped; the sound is never kept)
                  </label>
                  <br />
                  <label>
                    <input type="checkbox" checked={useSystem} disabled={disabled} onChange={(e) => setUseSystem(e.target.checked)} />{' '}
                    Also listen to the call's sound (the far side, labelled "Far side"; you pick a screen or tab and tick "share audio"; the picture is not used; each few seconds are sent to speech-to-text, then dropped)
                  </label>
                  <br />
                  <label>
                    <input type="checkbox" checked={restricted} disabled={disabled} onChange={(e) => setRestricted(e.target.checked)} />{' '}
                    Restricted: this meeting's text never goes to a cloud model
                  </label>
                  <br />
                  <label>
                    Title{' '}
                    <input type="text" value={title} maxLength={120} placeholder="Meeting" disabled={disabled} onChange={(e) => setTitle(e.target.value)} />
                  </label>{' '}
                  <button
                    disabled={disabled || !notice || (sttMode === 'local' && !!localSttProblem(sttInfo)) || !canStart({ enabled: on, noticeShown, consent, capturing: false })}
                    onClick={() => notice && act(async () => {
                      const r = await startMeeting(title, notice, restricted)
                      if (r.ok && r.id && (useMic || useSystem)) {
                        const parts: MeetingMic[] = []
                        if (useMic) {
                          try { parts.push(await startMeetingMic(r.id, undefined, setNote, sttMode)) } catch { setNote('The microphone could not be opened. Capture is running; lines can still be added through the bridge.') }
                        }
                        if (useSystem) {
                          try { parts.push(await startMeetingSystemAudio(r.id, undefined, setNote, sttMode)) } catch { setNote("The call's sound could not be shared, so the far side is not captured.") }
                        }
                        if (parts.length) mic.current = { stop: async () => { await Promise.all(parts.map((p) => p.stop())) } }
                      }
                      return r
                    }, 'Capture started.', () => { setNoticeShown(false); setConsent(false); setTitle(''); setRestricted(false); setUseSystem(false) })}
                  >
                    Start
                  </button>{' '}
                  <button disabled={disabled} onClick={() => { setNoticeShown(false); setConsent(false) }}>Cancel</button>
                </div>
              )}
            </div>
          )}

          <ul className="conn-list">
            {rows.length === 0 && <li>No minutes yet.</li>}
            {rows.map((r) => (
              <li key={r.id} className="conn-card">
                <strong>{minutesRowText(r)}</strong> <span className="mem-note">{new Date(r.endedAt).toLocaleString()}</span>
                <br />
                <button disabled={disabled} onClick={() => void getMinutes(r.id).then(setOpen).catch(() => setNote('Could not open the minutes.'))}>Read</button>{' '}
                <button
                  disabled={disabled}
                  onClick={() => window.confirm('Delete these minutes?') && act(() => deleteMinutes(r.id), 'Deleted.', () => setOpen((m) => (m?.id === r.id ? null : m)))}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>

          {open && (
            <div className="conn-card" role="region" aria-label={`Minutes: ${open.title}`}>
              <p><strong>{open.title}</strong> <button onClick={() => setOpen(null)}>Close</button></p>
              {open.summary.length > 0 && (<><p className="mem-note">Summary</p><ul>{open.summary.map((s, i) => <li key={i}>{s}</li>)}</ul></>)}
              {open.modelSummary && (<><p className="mem-note">{MODEL_SUMMARY_LABEL}</p><p>{open.modelSummary}</p></>)}
              {open.decisions.length > 0 && (<><p className="mem-note">Decisions</p><ul>{open.decisions.map((s, i) => <li key={i}>{s}</li>)}</ul></>)}
              <button disabled={disabled} onClick={() => act(() => makeFollowUp(open.id), 'A follow-up draft is waiting below. Nothing was sent.')}>Draft a follow-up</button>
              <p className="mem-note">Action items (approving only marks them; nothing is created or sent)</p>
              {open.actions.length === 0 && <p>None found.</p>}
              <ul>
                {open.actions.map((a) => (
                  <li key={a.id}>
                    {a.text}{a.owner ? ` · ${a.owner}` : ''}{a.due ? ` · by ${a.due}` : ''} <span className="mem-note">{a.state}</span>{' '}
                    {a.state === 'approved' && (
                      <button disabled={disabled} onClick={() => act(() => makeTaskDraft(open.id, a.id), 'A task draft is waiting below. Nothing was created.')}>Draft a task</button>
                    )}
                    {a.state === 'pending' && (
                      <>
                        <button disabled={disabled} onClick={() => act(() => decideAction(open.id, a.id, 'approve'), 'Approved.', () => void getMinutes(open.id).then(setOpen))}>Approve</button>{' '}
                        <button disabled={disabled} onClick={() => act(() => decideAction(open.id, a.id, 'dismiss'), 'Dismissed.', () => void getMinutes(open.id).then(setOpen))}>Dismiss</button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {on && drafts.length > 0 && (
        <div role="region" aria-label="Task drafts">
          <p className="mem-note">Task drafts (nothing is created until you approve, and approving here only marks the draft)</p>
          <ul className="conn-list">
            {drafts.map((d) => (
              <li key={d.id} className="conn-card">
                <textarea
                  aria-label="Task draft text"
                  rows={4}
                  value={edits[d.id] ?? d.text}
                  disabled={disabled}
                  onChange={(e) => setEdits((x) => ({ ...x, [d.id]: e.target.value }))}
                />
                <br />
                <button disabled={disabled || edits[d.id] === undefined || edits[d.id] === d.text} onClick={() => act(() => reviseTaskDraft(d.id, edits[d.id]), 'Draft updated.', () => setEdits((x) => { const { [d.id]: _, ...rest } = x; return rest }))}>Save edit</button>{' '}
                <button disabled={disabled || (edits[d.id] !== undefined && edits[d.id] !== d.text)} onClick={() => act(() => approveTaskDraft(d.id, d.text), 'Draft approved.')}>Approve</button>{' '}
                <button disabled={disabled} onClick={() => act(() => discardTaskDraft(d.id), 'Draft discarded.')}>Discard</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {on && briefs.length > 0 && (
        <div role="region" aria-label="Upcoming meeting briefs">
          <p className="mem-note">Upcoming meetings (a short brief for each, made from your calendar, mail and earlier minutes)</p>
          <ul className="conn-list">
            {briefs.map((b, i) => (
              <li key={`${b.title}-${b.start ?? i}`} className="conn-card">
                <strong>{briefHeading(b)}</strong>
                <p>{b.text}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {on && followUps.length > 0 && (
        <div role="region" aria-label="Follow-up drafts">
          <p className="mem-note">Follow-up drafts (approving marks the text you saw; nothing is sent from this screen)</p>
          <ul className="conn-list">
            {followUps.map((d) => (
              <li key={d.id} className="conn-card">
                <span className="mem-note">To: {d.to}</span>
                <textarea
                  aria-label="Follow-up draft text"
                  rows={8}
                  value={edits[d.id] ?? d.text}
                  disabled={disabled}
                  onChange={(e) => setEdits((x) => ({ ...x, [d.id]: e.target.value }))}
                />
                <p className="mem-note">{followUpStateText(d.state)}</p>
                <button disabled={disabled || edits[d.id] === undefined || edits[d.id] === d.text} onClick={() => act(() => reviseFollowUp(d.id, edits[d.id]), 'Draft updated.', () => setEdits((x) => { const { [d.id]: _, ...rest } = x; return rest }))}>Save edit</button>{' '}
                <button disabled={disabled || d.state === 'approved' || (edits[d.id] !== undefined && edits[d.id] !== d.text)} onClick={() => act(() => approveFollowUp(d.id, d.text), 'Draft approved. Nothing was sent.')}>Approve</button>{' '}
                <button disabled={disabled} onClick={() => act(() => discardFollowUp(d.id), 'Draft discarded.')}>Discard</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {note && <p role="status" className="mem-note">{note}</p>}
      <p className="mem-note">{meetingStatsText(status)}</p>
    </section>
  )
}
