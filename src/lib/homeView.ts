/** Pure helpers for Settings → Smart home (plan 09). */

export interface HomeDevice {
  entity: string
  domain: string
  name: string
  state: string
  allowed: boolean
  controllable: boolean
}

/** The most devices the bridge accepts on the allowed list. */
export const MAX_ALLOWED_DEVICES = 200

/** The setting value for a typed address: empty means none. */
export const addressValue = (typed: string) => typed.trim().replace(/\/+$/, '') || 'none'

/** The saved allow-list as entity names. */
export const allowedFrom = (value: string | undefined) => (value && value !== 'none' ? value.split(',') : [])

/** One line per device: what it is, and whether JARVIS could ever switch it. */
export function deviceLine(d: HomeDevice): string {
  return `${d.name} (${d.entity}) · ${d.state} · ${d.controllable ? 'can be switched' : 'read only'}`
}

/** Devices whose name or entity contains the search text. */
export function matching(devices: HomeDevice[], search: string): HomeDevice[] {
  const q = search.trim().toLowerCase()
  if (!q) return devices
  return devices.filter((d) => d.name.toLowerCase().includes(q) || d.entity.includes(q))
}

/** Allowed devices that Home Assistant no longer reports. Shown, so they can be removed. */
export function missingFrom(picked: string[], devices: HomeDevice[]): string[] {
  const known = new Set(devices.map((d) => d.entity))
  return picked.filter((id) => !known.has(id))
}

export const togglePick = (picked: string[], entity: string) =>
  picked.includes(entity) ? picked.filter((id) => id !== entity) : [...picked, entity]

export function connectedText(devices: HomeDevice[]): string {
  const switchable = devices.filter((d) => d.controllable).length
  return `Connected. Home Assistant has ${devices.length} ${devices.length === 1 ? 'entity' : 'entities'}; ${switchable} of them could be switched.`
}
