/**
 * One picture of the screen (plan 11). The browser only allows it from a click
 * and shows its own picker, so nothing is captured without the owner choosing
 * what to share. Sharing stops as soon as the picture is taken; no video is kept.
 */
import { SCREEN_OFF, offError, readSeeing } from './seeing.ts'

export type Still = { data: string; mimeType: string }

/** Wide enough to read text, small enough to send. */
const MAX_WIDTH = 1600

async function toStill(stream: MediaStream): Promise<Still> {
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.srcObject = stream
  try {
    await video.play()
    if (!video.videoWidth) throw new Error('the shared screen gave no picture')
    const scale = Math.min(1, MAX_WIDTH / video.videoWidth)
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(video.videoWidth * scale)
    canvas.height = Math.round(video.videoHeight * scale)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('could not read the shared screen')
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const url = canvas.toDataURL('image/jpeg', 0.85)
    return { data: url.slice(url.indexOf(',') + 1), mimeType: 'image/jpeg' }
  } finally {
    video.srcObject = null
  }
}

/** Call directly from a click handler: the picker needs that click. */
export async function captureScreenStill(
  deps: { share?: () => Promise<MediaStream>; still?: (s: MediaStream) => Promise<Still> } = {},
): Promise<Still> {
  const share = deps.share ?? (() => navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }))
  const stream = await share()
  try {
    // Checked after the picker: the switch may have changed while it was open.
    if (!(await readSeeing()).screen) throw offError(SCREEN_OFF)
    return await (deps.still ?? toStill)(stream)
  } finally {
    stream.getTracks().forEach((t) => t.stop())
  }
}
