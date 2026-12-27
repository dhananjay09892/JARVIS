/**
 * Whether JARVIS may see (plan 11): one switch for every camera picture and a
 * second, off by default, for pictures of the screen. The bridge holds the
 * settings; the app registers how to read them. Until it does, and whenever
 * they cannot be read, the answer is no.
 */
export type Seeing = { camera: boolean; screen: boolean }

const OFF: Seeing = { camera: false, screen: false }

export const CAMERA_OFF = 'The camera is switched off in Settings.'
export const SCREEN_OFF = 'Looking at the screen is switched off in Settings.'

export function seeingFrom(s: { JARVIS_SEEING?: string; JARVIS_SCREEN_LOOK?: string }): Seeing {
  const camera = (s.JARVIS_SEEING || '1') === '1'
  return { camera, screen: camera && s.JARVIS_SCREEN_LOOK === '1' }
}

let reader: () => Promise<Seeing> = async () => OFF

export function setSeeingReader(fn: () => Promise<Seeing>): void {
  reader = fn
}

export async function readSeeing(): Promise<Seeing> {
  try {
    return await reader()
  } catch {
    return OFF
  }
}

export function offError(message: string): Error {
  const err = new Error(message)
  err.name = 'SeeingOffError'
  return err
}
