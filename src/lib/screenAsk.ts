/**
 * The on-screen card that asks the owner to share one picture of the screen.
 * The browser only opens its picker from a click, so JARVIS cannot take one by
 * itself. Unanswered cards close on their own.
 */
import type { Still } from './screen.ts'

export type ScreenAsk = { reason: string; share: () => void; decline: () => void }

/** A little under the bridge's own wait, so the answer still reaches it. */
export const ASK_MS = 50_000

export function askToShare(
  reason: string,
  io: { current: () => ScreenAsk | null; show: (ask: ScreenAsk | null) => void; capture: () => Promise<Still> },
  waitMs = ASK_MS,
): Promise<Still | { error: string }> {
  if (io.current()) return Promise.resolve({ error: 'A request to share the screen is already on screen.' })
  return new Promise((resolve) => {
    let done = false
    const finish = (result: Still | { error: string }) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(result)
    }
    let timer = setTimeout(() => {
      io.show(null)
      finish({ error: 'Nobody answered the request to share the screen.' })
    }, waitMs)
    io.show({
      reason,
      share: () => {
        io.show(null)
        // The picker is open now; the wait no longer applies to the card.
        clearTimeout(timer)
        timer = setTimeout(() => finish({ error: 'No screen was shared in time.' }), waitMs)
        io.capture().then(finish, (err: Error) =>
          finish({
            error:
              err?.name === 'NotAllowedError'
                ? 'The owner did not share the screen.'
                : (err?.message ?? 'The screen could not be read.'),
          }),
        )
      },
      decline: () => {
        io.show(null)
        finish({ error: 'The owner declined to share the screen.' })
      },
    })
  })
}
