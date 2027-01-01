import { useEffect, useState } from 'react'
import type { PublicSettings } from '../lib/settings'
import {
  addressValue, allowDevices, allowedFrom, connectedText, deviceLine, listDevices, matching, MAX_ALLOWED_DEVICES,
  missingFrom, togglePick, type HomeDevice,
} from '../lib/home'

/**
 * Settings → Smart home (plan 09). Switch Home Assistant on, save its address
 * and token, test the connection, and tick the devices JARVIS may use. Anything
 * not ticked is invisible to it. A brain reads states only if the owner allows
 * it here, and nothing on this screen switches a device.
 * Everything shown is plain text.
 */
export function SmartHome({ settings, busy, patchSetting, reload }: {
  settings: PublicSettings | null
  busy: boolean
  patchSetting: (change: Record<string, string>) => Promise<boolean>
  /** Read the settings again: the allowed list is saved through /home/allow. */
  reload: () => Promise<unknown>
}) {
  const saved = settings?.JARVIS_HOME_ASSISTANT_URL
  const address = saved && saved !== 'none' ? saved : ''
  const [draft, setDraft] = useState(address)
  const [token, setToken] = useState('')
  const [devices, setDevices] = useState<HomeDevice[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [search, setSearch] = useState('')
  const [note, setNote] = useState('')
  const [working, setWorking] = useState(false)

  const on = settings?.JARVIS_HOME_ASSISTANT === '1'
  const savedList = settings?.JARVIS_HOME_ASSISTANT_ENTITIES
  useEffect(() => setDraft(address), [address])
  useEffect(() => setPicked(allowedFrom(savedList)), [savedList])
  // A list read from another address or token says nothing about this one.
  useEffect(() => setDevices([]), [address, on])

  const disabled = busy || working || !settings

  const test = () => {
    setWorking(true)
    setNote('')
    void listDevices()
      .then((r) => {
        setDevices(r.ok && r.entities ? r.entities : [])
        setNote(r.ok && r.entities ? connectedText(r.entities) : (r.reason ?? 'That did not work.'))
      })
      .finally(() => setWorking(false))
  }

  const save = () => {
    if (picked.length > MAX_ALLOWED_DEVICES) return setNote(`At most ${MAX_ALLOWED_DEVICES} devices can be allowed.`)
    setWorking(true)
    setNote('')
    void allowDevices(picked)
      .then(async (r) => {
        if (r.ok) await reload()
        setNote(r.ok ? 'Saved.' : (r.reason ?? 'That did not work.'))
      })
      .finally(() => setWorking(false))
  }

  const row = (id: string, label: string) => (
    <li key={id} className="conn-card">
      <label>
        <input type="checkbox" checked={picked.includes(id)} disabled={disabled} onChange={() => setPicked(togglePick(picked, id))} />{' '}
        {label}
      </label>
    </li>
  )

  return (
    <section aria-label="Smart home">
      <p className="mem-note">
        Connect your own Home Assistant, then tick the devices JARVIS may use. Anything not ticked is invisible to it. Locks, garage doors, alarms, ovens, heating and blinds can only be read. Switched off, Home Assistant is not contacted.
      </p>
      <label>
        <input
          type="checkbox"
          checked={on}
          disabled={disabled}
          onChange={(e) => void patchSetting({ JARVIS_HOME_ASSISTANT: e.target.checked ? '1' : '0' })}
        />{' '}
        Connect to Home Assistant
      </label>
      {on && (
        <>
          <div className="mem-add">
            <input
              type="text"
              placeholder="http://homeassistant.local:8123"
              aria-label="Home Assistant address"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button disabled={disabled || addressValue(draft) === addressValue(address)} onClick={() => void patchSetting({ JARVIS_HOME_ASSISTANT_URL: addressValue(draft) })}>
              Save address
            </button>
          </div>
          <div className="mem-add">
            <input
              type="password"
              autoComplete="off"
              placeholder="Paste a long-lived access token"
              aria-label="Home Assistant token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <button
              disabled={disabled || !token.trim()}
              onClick={() => void patchSetting({ HOME_ASSISTANT_TOKEN: token.trim() }).then((ok) => { if (ok) { setToken(''); setDevices([]) } })}
            >
              Save token
            </button>
            {settings?.HOME_ASSISTANT_TOKEN_set && (
              <button disabled={disabled} onClick={() => void patchSetting({ HOME_ASSISTANT_TOKEN: '' }).then(() => setDevices([]))}>
                Remove
              </button>
            )}
          </div>
          <p className="mem-note">Token: {settings?.HOME_ASSISTANT_TOKEN_set ? 'saved ✓' : 'not set'}. It is sent only to the address above.</p>
          <button disabled={disabled} onClick={test}>Test connection and list devices</button>
          {devices.length > 0 && (
            <>
              <input type="search" placeholder="Search devices" aria-label="Search devices" value={search} onChange={(e) => setSearch(e.target.value)} />
              <ul className="conn-list">
                {missingFrom(picked, devices).map((id) => row(id, `${id} · no longer in Home Assistant`))}
                {matching(devices, search).map((d) => row(d.entity, deviceLine(d)))}
              </ul>
              <button disabled={disabled} onClick={save}>Save allowed devices ({picked.length})</button>
            </>
          )}
          <label>
            <input
              type="checkbox"
              checked={settings?.JARVIS_HOME_ASSISTANT_BRAIN === '1'}
              disabled={disabled}
              onChange={(e) => void patchSetting({ JARVIS_HOME_ASSISTANT_BRAIN: e.target.checked ? '1' : '0' })}
            />{' '}
            Let the brain read the allowed devices (name and state; it cannot switch them). From your next conversation.
          </label>
        </>
      )}
      {note && <p role="status" className="mem-note">{note}</p>}
    </section>
  )
}
