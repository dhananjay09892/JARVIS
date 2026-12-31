import type { PublicSettings } from '../lib/settings.ts'

/**
 * Settings → People: household roles, guest mode and the emergency phrase
 * (plan 30, Q109). The bridge enforces all three; these only save the choices.
 */
export function Household({ s, busy, onChange }: { s: PublicSettings; busy: boolean; onChange: (change: Record<string, string>) => unknown }) {
  const phrase = s.JARVIS_EMERGENCY_PHRASE === 'off' ? '' : s.JARVIS_EMERGENCY_PHRASE || ''
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={(s.JARVIS_HOUSEHOLD_ROLES || '1') === '1'}
          disabled={busy}
          onChange={(e) => void onChange({ JARVIS_HOUSEHOLD_ROLES: e.target.checked ? '1' : '0' })}
        />{' '}
        Limit what a voice that is not yours can do
      </label>
      <p className="mem-note">
        An adult can ask and search the web, a child gets answers only, a guest can ask and search. None of them get your memories, files or
        accounts.
      </p>
      <label>
        <input
          type="checkbox"
          checked={s.JARVIS_GUEST_MODE === '1'}
          disabled={busy}
          onChange={(e) => void onChange({ JARVIS_GUEST_MODE: e.target.checked ? '1' : '0' })}
        />{' '}
        Guest mode: treat everyone as a guest
      </label>
      <p>
        <label>
          Emergency phrase{' '}
          <input
            key={phrase}
            defaultValue={phrase}
            maxLength={120}
            placeholder="two or more words"
            disabled={busy}
            onBlur={(e) => {
              const next = e.target.value.trim().replace(/\s+/g, ' ')
              if (next !== phrase) void onChange({ JARVIS_EMERGENCY_PHRASE: next })
            }}
          />
        </label>
      </p>
      <p className="mem-note">
        Saying it raises an urgent alert on this computer. It does not call anyone and is no substitute for emergency services.
      </p>
    </>
  )
}
