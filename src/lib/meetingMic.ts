import { BRIDGE_HTTP_URL } from '../config'
import { blobToPcm16 } from './pcm'
import { sendSegment, speakerLabel, usableLine } from './meetings'

/**
 * Live feed for a meeting (plan 33): listens on this computer's microphone in
 * short pieces, turns each piece into text, labels it with who spoke when speaker
 * ID knows them, and sends the line to the bridge's /meetings/segment. Sound is
 * never saved: each piece is sent to speech-to-text (the same service the voice
 * session uses) and then dropped. Call only after the notice has been shown and
 * the owner has confirmed everyone agrees (the bridge refuses the start otherwise).
 */
export const CHUNK_MS = 8000

export type MeetingMic = { /** Stops listening and resolves once the last piece has been sent. */ stop: () => Promise<void> }

export async function startMeetingMic(meetingId: string, onLine?: (kept: number) => void, onProblem?: (why: string) => void): Promise<MeetingMic> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let current: MediaRecorder | null = null
  let queue: Promise<void> = Promise.resolve()

  const handle = async (blob: Blob) => {
    if (blob.size < 1500) return
    try {
      const [stt, who] = await Promise.all([
        fetch(`${BRIDGE_HTTP_URL}/stt`, { method: 'POST', headers: { 'content-type': blob.type || 'audio/webm' }, body: blob }),
        blobToPcm16(blob)
          .then((pcm) => fetch(`${BRIDGE_HTTP_URL}/speaker/identify`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: pcm as BodyInit }))
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ])
      if (!stt.ok) return onProblem?.('Speech to text is not available, so this part was not captured.')
      const line = usableLine(((await stt.json()) as { text?: string }).text)
      if (!line) return
      const sent = await sendSegment(meetingId, speakerLabel(who), line)
      if (!sent.ok) onProblem?.(sent.reason ?? 'A line was not kept.')
      else if (sent.kept !== false) onLine?.(sent.lines ?? 0)
    } catch {
      onProblem?.('A piece of the meeting could not be captured.')
    }
  }

  const record = () => {
    if (stopped) return
    const rec = new MediaRecorder(stream)
    current = rec
    const parts: Blob[] = []
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data) }
    rec.onstop = () => {
      const blob = new Blob(parts, { type: rec.mimeType || 'audio/webm' })
      queue = queue.then(() => handle(blob))
    }
    rec.start()
    // Whole pieces (stop and restart) so each one is a playable file for speech-to-text.
    timer = setTimeout(() => { rec.stop(); record() }, CHUNK_MS)
  }
  record()

  return {
    async stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      if (current && current.state !== 'inactive') current.stop()
      stream.getTracks().forEach((t) => t.stop())
      await queue
      await new Promise((r) => setTimeout(r, 50))
      await queue
    },
  }
}
