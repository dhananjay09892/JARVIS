import { BRIDGE_HTTP_URL } from '../config'
import { blobToPcm16 } from './pcm'
import { sendSegment, sourceLabel, sttRequest, usableLine, type AudioSource, type SttMode } from './meetings'

/**
 * Live feed for a meeting (plan 33): listens on this computer's microphone in
 * short pieces, turns each piece into text, labels it with who spoke when speaker
 * ID knows them, and sends the line to the bridge's /meetings/segment. Sound is
 * never saved: each piece is sent to speech-to-text and then dropped. By default
 * that is the same cloud service the voice session uses; with mode 'local' the
 * piece goes to a program on this computer through /meetings/stt and no audio
 * leaves it. Call only after the notice has been shown and
 * the owner has confirmed everyone agrees (the bridge refuses the start otherwise).
 */
export const CHUNK_MS = 8000

export type MeetingMic = { /** Stops listening and resolves once the last piece has been sent. */ stop: () => Promise<void> }

export async function startMeetingMic(meetingId: string, onLine?: (kept: number) => void, onProblem?: (why: string) => void, mode: SttMode = 'cloud'): Promise<MeetingMic> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
  return feedMeeting(stream, 'mic', meetingId, onLine, onProblem, mode)
}

/**
 * The far side of a call: this computer's own sound output, shared through the
 * browser's share picker (the owner picks a screen or tab and ticks "share audio").
 * The picture is never used: video tracks are stopped at once. The far side is
 * one source, so it gets one label and no speaker ID (voiceprints are not taken
 * from call audio).
 */
export async function startMeetingSystemAudio(meetingId: string, onLine?: (kept: number) => void, onProblem?: (why: string) => void, mode: SttMode = 'cloud'): Promise<MeetingMic> {
  const shared = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true })
  shared.getVideoTracks().forEach((t) => t.stop())
  const audio = shared.getAudioTracks()
  if (!audio.length) throw new Error('No sound was shared.')
  const stream = new MediaStream(audio)
  const mine = feedMeeting(stream, 'system', meetingId, onLine, onProblem, mode)
  // The owner can end sharing from the browser bar; the feed then finishes quietly.
  audio[0].addEventListener('ended', () => { void (async () => { try { await (await mine).stop() } catch { /* already stopped */ } onProblem?.('Sharing the call sound ended.') })() })
  return mine
}

async function feedMeeting(stream: MediaStream, source: AudioSource, meetingId: string, onLine?: (kept: number) => void, onProblem?: (why: string) => void, mode: SttMode = 'cloud'): Promise<MeetingMic> {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let current: MediaRecorder | null = null
  let queue: Promise<void> = Promise.resolve()

  const handle = async (blob: Blob) => {
    if (blob.size < 1500) return
    try {
      // The piece is decoded once; the on-computer option and speaker ID both use it.
      const pcm = source === 'system' && mode === 'cloud' ? null : await blobToPcm16(blob).catch(() => null)
      const req = sttRequest(mode, blob, pcm)
      if (!req) return onProblem?.('A piece of sound could not be read, so it was not captured.')
      const [stt, who] = await Promise.all([
        fetch(`${BRIDGE_HTTP_URL}${req.path}`, { method: 'POST', headers: { 'content-type': req.contentType }, body: (mode === 'local' ? pcm : blob) as BodyInit }),
        source === 'system' || !pcm ? Promise.resolve(null) : fetch(`${BRIDGE_HTTP_URL}/speaker/identify`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: pcm as BodyInit })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ])
      if (!stt.ok) return onProblem?.(mode === 'local' ? 'Speech-to-text on this computer is not available, so this part was not captured.' : 'Speech to text is not available, so this part was not captured.')
      const line = usableLine(((await stt.json()) as { text?: string }).text)
      if (!line) return
      const sent = await sendSegment(meetingId, sourceLabel(source, who), line)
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
