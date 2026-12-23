import { useCallback, useEffect, useState } from 'react'
import type { PublicSettings } from '../lib/settings'
import {
  confirmRecord, editsFrom, fileBase64, fileProblem, fileText, getVaultStats, listVault, needsConfirm, pastedFileName,
  pasteProblem, recordLine, removeRecord, toBase64, vaultStatsText, type VaultRecord, type VaultStats,
} from '../lib/vault'

/**
 * Settings → Documents (plan 31). Switch the document vault on, file a receipt
 * (a file or pasted text), check what was read against the line it came from,
 * confirm or correct it, remove it. Documents stay on this computer, encrypted.
 * A brain reads their main fields only if the owner allows it here. Nothing on
 * this screen pays or sends.
 * Everything shown is plain text.
 */

const EMPTY = { vendor: '', date: '', total: '', category: '' }

export function Documents({ settings, busy, patchSetting }: {
  settings: PublicSettings | null
  busy: boolean
  patchSetting: (change: Record<string, string>) => Promise<boolean>
}) {
  const [stats, setStats] = useState<VaultStats | null>(null)
  const [records, setRecords] = useState<VaultRecord[]>([])
  const [name, setName] = useState('')
  const [text, setText] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [form, setForm] = useState(EMPTY)
  const [note, setNote] = useState('')
  const [working, setWorking] = useState(false)

  const on = (settings?.JARVIS_ADMIN_VAULT ?? '0') === '1'

  const load = useCallback(() => {
    getVaultStats().then(setStats).catch(() => setStats(null))
    if (!on) return setRecords([])
    void listVault().then((r) => setRecords(r.ok && r.records ? r.records : []))
  }, [on])
  useEffect(load, [load])

  const run = (fn: () => Promise<{ ok: boolean; reason?: string }>, ok: string) => {
    setWorking(true)
    setNote('')
    void fn()
      .then((r) => setNote(r.ok ? ok : (r.reason ?? 'That did not work.')))
      .finally(() => { setWorking(false); load() })
  }

  const filed = (r: { ok: boolean; reason?: string; record?: { duplicate?: boolean } }) =>
    r.ok && r.record?.duplicate ? { ok: false, reason: 'That document is already filed.' } : r

  const pickFile = (file: File | undefined) => {
    if (!file) return
    const problem = fileProblem(file.name, file.size)
    if (problem) return setNote(problem)
    run(async () => filed(await fileBase64(file.name, toBase64(await file.arrayBuffer()))), 'Filed. Check what was read, then confirm it.')
  }

  const paste = () => {
    const problem = pasteProblem(name, text)
    if (problem) return setNote(problem)
    run(async () => {
      const r = filed(await fileText(pastedFileName(name), text))
      if (r.ok) { setName(''); setText('') }
      return r
    }, 'Filed. Check what was read, then confirm it.')
  }

  const disabled = busy || working || !settings
  return (
    <section aria-label="Documents">
      <h4>Documents</h4>
      <p className="mem-note">
        File receipts and warranties in an encrypted vault on this computer, then ask JARVIS to find them. Each detail shows the line it was read from, and you confirm it. Questions that name a receipt, bill or warranty are answered here. A brain sees nothing from the vault unless you allow it below. It cannot pay or send anything. Switched off, nothing is read or filed.
      </p>
      <label>
        <input
          type="checkbox"
          checked={on}
          disabled={disabled}
          onChange={(e) => void patchSetting({ JARVIS_ADMIN_VAULT: e.target.checked ? '1' : '0' }).then(load)}
        />{' '}
        Keep my receipts and documents
      </label>
      {on && (
        <>
          <label>
            <input
              type="checkbox"
              checked={settings?.JARVIS_ADMIN_VAULT_BRAIN === '1'}
              disabled={disabled}
              onChange={(e) => void patchSetting({ JARVIS_ADMIN_VAULT_BRAIN: e.target.checked ? '1' : '0' }).then(load)}
            />{' '}
            Let the brain look up receipts (shop, date, total and category; never the document). From your next conversation.
          </label>
          <ul className="conn-list">
            {records.length === 0 && <li>No documents yet.</li>}
            {records.map((r) => (
              <li key={r.id} className="conn-card">
                <span>{recordLine(r)}</span>
                <br />
                {editing === r.id ? (
                  <>
                    {(['vendor', 'date', 'total', 'category'] as const).map((k) => (
                      <label key={k}>
                        {k === 'date' ? 'date (YYYY-MM-DD)' : k}{' '}
                        <input
                          type="text"
                          value={form[k]}
                          disabled={disabled}
                          onChange={(e) => setForm({ ...form, [k]: e.target.value })}
                        />{' '}
                      </label>
                    ))}
                    <button
                      disabled={disabled}
                      onClick={() => { run(() => confirmRecord(r.id, editsFrom(form)), 'Saved and confirmed.'); setEditing(null) }}
                    >
                      Save
                    </button>{' '}
                    <button disabled={disabled} onClick={() => setEditing(null)}>Cancel</button>
                  </>
                ) : (
                  <>
                    {needsConfirm(r) && (
                      <button disabled={disabled} onClick={() => run(() => confirmRecord(r.id, {}), 'Confirmed.')}>
                        Confirm
                      </button>
                    )}{' '}
                    <button disabled={disabled} onClick={() => { setForm(EMPTY); setEditing(r.id) }}>Edit</button>{' '}
                    <button
                      disabled={disabled}
                      onClick={() => window.confirm('Remove this document from the vault? This deletes the filed copy.') && run(() => removeRecord(r.id), 'Removed.')}
                    >
                      Remove
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
          <label>
            File a receipt{' '}
            <input
              type="file"
              accept=".txt,.md,.eml,.log,.pdf,.docx,.png,.jpg,.jpeg,.webp,.heic"
              disabled={disabled}
              onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = '' }}
            />
          </label>
          <br />
          <label>
            Or paste its text, named{' '}
            <input type="text" value={name} placeholder="laptop receipt" disabled={disabled} onChange={(e) => setName(e.target.value)} />
          </label>
          <br />
          <textarea
            aria-label="Receipt text"
            rows={4}
            value={text}
            disabled={disabled}
            onChange={(e) => setText(e.target.value)}
          />
          <br />
          <button disabled={disabled || !text.trim()} onClick={paste}>File it</button>
        </>
      )}
      {note && <p role="status" className="mem-note">{note}</p>}
      <p className="mem-note">{vaultStatsText(stats)}</p>
    </section>
  )
}
