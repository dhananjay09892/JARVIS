import { useCallback, useEffect, useState } from 'react'
import type { PublicSettings } from '../lib/settings'
import {
  GRADES, addNotes, addSample, approveDraft, approveSample, canApproveDraft, canSendDraft, discardDraft, draftStateText, forgetNote,
  forgetSamples, getWorkStats, gradeCard, listDraftsSafe, listSendTargets, listDueCards, listSamples, makeDraft, noteIdFor, parseUrls,
  removeSample, reviseDraft, runResearch, sendDraft, workStatsText,
  type SendTarget, type WorkCard, type WorkDraft, type WorkSample, type WorkStats,
} from '../lib/work'

/**
 * Settings → Work (plan 33). Switch the work desk on, research pages you name,
 * approve writing samples, edit and approve drafts, and grade study cards.
 * Everything shown is plain text. Approving a draft approves exactly the text on
 * screen; there is no Send button, because nothing here sends.
 */

export function Work({ settings, busy, patchSetting }: {
  settings: PublicSettings | null
  busy: boolean
  patchSetting: (change: Record<string, string>) => Promise<boolean>
}) {
  const on = (settings?.JARVIS_WORK ?? '0') === '1'
  const [stats, setStats] = useState<WorkStats | null>(null)
  const [samples, setSamples] = useState<WorkSample[]>([])
  const [drafts, setDrafts] = useState<WorkDraft[]>([])
  const [cards, setCards] = useState<WorkCard[]>([])
  const [targets, setTargets] = useState<SendTarget[]>([])
  const [chosen, setChosen] = useState<Record<string, string>>({})
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [shown, setShown] = useState<Record<string, boolean>>({})
  const [question, setQuestion] = useState('')
  const [searchKey, setSearchKey] = useState('')
  const [pages, setPages] = useState('')
  const [report, setReport] = useState('')
  const [sample, setSample] = useState('')
  const [brief, setBrief] = useState('')
  const [to, setTo] = useState('')
  const [noteTitle, setNoteTitle] = useState('')
  const [noteText, setNoteText] = useState('')
  const [note, setNote] = useState('')
  const [working, setWorking] = useState(false)

  const load = useCallback(() => {
    getWorkStats().then(setStats).catch(() => setStats(null))
    if (!on) { setSamples([]); setDrafts([]); setCards([]); setTargets([]); return }
    listSamples().then(setSamples).catch(() => setSamples([]))
    listDraftsSafe().then(setDrafts)
    listSendTargets().then(setTargets)
    listDueCards().then(setCards).catch(() => setCards([]))
  }, [on])
  useEffect(load, [load])

  const act = (fn: () => Promise<{ ok: boolean; reason?: string }>, ok: string, then?: () => void) => {
    setWorking(true)
    setNote('')
    void fn()
      .then((r) => { setNote(r.ok ? ok : (r.reason ?? 'That did not work.')); if (r.ok) then?.() })
      .finally(() => { setWorking(false); load() })
  }

  const research = () => {
    const { urls, rejected } = parseUrls(pages)
    if (!question.trim()) return setNote('Type a question.')
    if (!urls.length && !(stats?.searchConfigured && !pages.trim())) return setNote(stats?.searchConfigured ? 'Those addresses were not used. Fix them or clear the box to search the web.' : 'Add at least one page address that starts with https://, or add a web search key below.')
    setReport('')
    setWorking(true)
    setNote(rejected ? `${rejected} address${rejected === 1 ? ' was' : 'es were'} not used.` : '')
    void runResearch(question.trim(), urls)
      .then((r) => {
        if (r.ok) {
          setReport(r.markdown ?? '')
          setNote(`Report saved on this computer.${r.droppedClaims ? ` ${r.droppedClaims} claim(s) were dropped because their quote was not on the page.` : ''}${r.unreachable ? ` ${r.unreachable} page(s) could not be read.` : ''}${r.searched ? ' Pages were found by web search.' : ''}`)
        } else setNote(r.reason ?? 'That did not work.')
      })
      .finally(() => { setWorking(false); load() })
  }

  const disabled = busy || working || !settings
  const textOf = (d: WorkDraft) => edits[d.id] ?? d.text
  return (
    <section aria-label="Work">
      <h4>Work</h4>
      <p className="mem-note">
        Research pages you name with cited sources, write in your own style, and quiz yourself from notes. Pages, samples and notes you give it go to the brain you use. A draft goes out only after you approve its exact text and press Send to one of your own send targets (added in Settings → Channels).
      </p>
      <label>
        <input
          type="checkbox"
          checked={on}
          disabled={disabled}
          onChange={(e) => void patchSetting({ JARVIS_WORK: e.target.checked ? '1' : '0' }).then(load)}
        />{' '}
        Turn on the work desk
      </label>
      {on && (
        <>
          <h5>Research</h5>
          <label>
            Question{' '}
            <input type="text" value={question} maxLength={400} disabled={disabled} onChange={(e) => setQuestion(e.target.value)} />
          </label>
          <label>
            Pages to read (one address per line, up to 6{stats?.searchConfigured ? '; leave empty to search the web' : ''})
            <textarea rows={3} value={pages} disabled={disabled} placeholder="https://example.com/article" onChange={(e) => setPages(e.target.value)} />
          </label>
          <button disabled={disabled || !question.trim() || (!pages.trim() && !stats?.searchConfigured)} onClick={research}>Research</button>
          {report && <pre className="mem-note" aria-label="Research report">{report}</pre>}
          <label>
            Web search key (Brave Search, optional){' '}
            <input type="password" autoComplete="off" value={searchKey} disabled={disabled} placeholder={stats?.searchConfigured ? 'Saved on this computer' : 'Paste your key'} onChange={(e) => setSearchKey(e.target.value)} />
          </label>
          <p className="mem-note">With a key, a question with no pages is sent to Brave Search to find them. The question text leaves this computer; the key stays on it. Every page found is still read through the guarded fetcher and every claim needs its quote on the page.</p>
          <button disabled={disabled || !searchKey.trim()} onClick={() => void patchSetting({ BRAVE_SEARCH_API_KEY: searchKey.trim() }).then(() => { setSearchKey(''); setNote('Search key saved.'); load() })}>Save key</button>
          {stats?.searchConfigured && <button disabled={disabled} onClick={() => void patchSetting({ BRAVE_SEARCH_API_KEY: '' }).then(() => { setNote('Search key removed.'); load() })}>Remove key</button>}

          <h5>My writing style</h5>
          <ul className="conn-list">
            {samples.length === 0 && <li>No samples yet. Paste something you wrote and approve it.</li>}
            {samples.map((s) => (
              <li key={s.id} className="conn-card">
                <span>{s.preview}…</span> <span className="mem-note">{s.chars} characters · {s.approved ? 'approved' : 'not used until you approve'}</span>{' '}
                <button disabled={disabled} onClick={() => act(() => approveSample(s.id, !s.approved), s.approved ? 'Sample no longer used.' : 'Sample approved.')}>
                  {s.approved ? 'Stop using' : 'Approve'}
                </button>{' '}
                <button disabled={disabled} onClick={() => act(() => removeSample(s.id), 'Sample removed.')}>Remove</button>
              </li>
            ))}
          </ul>
          <label>
            Add a sample of your writing
            <textarea rows={3} value={sample} disabled={disabled} onChange={(e) => setSample(e.target.value)} />
          </label>
          <button disabled={disabled || sample.trim().length < 20} onClick={() => act(() => addSample(sample), 'Sample added. Approve it to use it.', () => setSample(''))}>
            Add sample
          </button>{' '}
          <button
            disabled={disabled || samples.length === 0}
            onClick={() => window.confirm('Forget all your writing samples?') && act(forgetSamples, 'Samples forgotten.')}
          >
            Forget all samples
          </button>

          <h5>Drafts</h5>
          <label>
            What to write{' '}
            <input type="text" value={brief} maxLength={800} disabled={disabled} onChange={(e) => setBrief(e.target.value)} />
          </label>
          <label>
            For whom{' '}
            <input type="text" value={to} maxLength={200} disabled={disabled} onChange={(e) => setTo(e.target.value)} />
          </label>{' '}
          <button disabled={disabled || !brief.trim() || !to.trim()} onClick={() => act(() => makeDraft(brief.trim(), to.trim()), 'Draft is waiting below.', () => setBrief(''))}>
            Write a draft
          </button>
          <ul className="conn-list">
            {drafts.length === 0 && <li>No drafts waiting.</li>}
            {drafts.map((d) => (
              <li key={d.id} className="conn-card">
                <strong>To {d.to}</strong> <span className="mem-note">{draftStateText(d.state)}</span>
                <textarea
                  rows={5}
                  aria-label={`Draft for ${d.to}`}
                  value={textOf(d)}
                  disabled={disabled || d.state === 'sent'}
                  onChange={(e) => setEdits({ ...edits, [d.id]: e.target.value })}
                />
                <button
                  disabled={disabled || textOf(d) === d.text}
                  onClick={() => act(() => reviseDraft(d.id, textOf(d)), 'Edit saved. Approve it again to use it.', () => setEdits(({ [d.id]: _gone, ...rest }) => rest))}
                >
                  Save edit
                </button>{' '}
                <button
                  disabled={disabled || textOf(d) !== d.text || !canApproveDraft(d, d.text)}
                  onClick={() => act(() => approveDraft(d.id, d.text), 'Approved. Nothing is sent until you press Send.')}
                >
                  Approve this text
                </button>{' '}
                <button disabled={disabled} onClick={() => act(() => discardDraft(d.id), 'Draft discarded.')}>Discard</button>
                {canSendDraft(d, textOf(d), targets.length) && (
                  <>
                    {' '}
                    <label>
                      Send to{' '}
                      <select aria-label={`Send target for ${d.to}`} value={chosen[d.id] ?? targets[0].id} disabled={disabled} onChange={(e) => setChosen({ ...chosen, [d.id]: e.target.value })}>
                        {targets.map((t) => <option key={t.id} value={t.id}>{t.name}{t.host ? ` (${t.host})` : ''}</option>)}
                      </select>
                    </label>{' '}
                    <button
                      disabled={disabled}
                      onClick={() => act(() => sendDraft(d.id, chosen[d.id] ?? targets[0].id), 'Sent.')}
                    >
                      Send
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>

          <h5>Study</h5>
          <label>
            Note title{' '}
            <input type="text" value={noteTitle} maxLength={120} disabled={disabled} onChange={(e) => setNoteTitle(e.target.value)} />
          </label>
          <label>
            Paste your notes
            <textarea rows={4} value={noteText} disabled={disabled} onChange={(e) => setNoteText(e.target.value)} />
          </label>
          <button
            disabled={disabled || !noteIdFor(noteTitle) || !noteText.trim()}
            onClick={() => act(() => addNotes(noteIdFor(noteTitle), noteText), 'Cards made from your notes.', () => { setNoteTitle(''); setNoteText('') })}
          >
            Make cards
          </button>
          <ul className="conn-list">
            {cards.length === 0 && <li>No cards due.</li>}
            {cards.map((c) => (
              <li key={c.id} className="conn-card">
                <strong>{c.question}</strong>{' '}
                {shown[c.id] ? (
                  <>
                    <p>{c.answer}</p>
                    {GRADES.map((g) => (
                      <button key={g.grade} disabled={disabled} onClick={() => act(() => gradeCard(c.id, g.grade), 'Saved.')}>{g.label}</button>
                    ))}
                  </>
                ) : (
                  <button disabled={disabled} onClick={() => setShown({ ...shown, [c.id]: true })}>Show answer</button>
                )}{' '}
                <button
                  disabled={disabled}
                  aria-label={`Forget the notes behind ${c.question}`}
                  onClick={() => window.confirm('Forget this note and every card made from it?') && act(() => forgetNote(c.noteId), 'Note forgotten.')}
                >
                  Forget this note
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {note && <p role="status" className="mem-note">{note}</p>}
      <p className="mem-note">{workStatsText(stats)}</p>
    </section>
  )
}
