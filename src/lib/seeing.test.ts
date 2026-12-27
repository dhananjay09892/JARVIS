import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cameraLive, holdCamera, releaseCamera, shutCamera, onCameraChange } from './camera.ts'
import { captureScreenStill } from './screen.ts'
import { askToShare, type ScreenAsk } from './screenAsk.ts'
import { readSeeing, seeingFrom, setSeeingReader, type Seeing } from './seeing.ts'

let flags: Seeing = { camera: true, screen: true }
let opened = 0
let stopped = 0
let gate: Promise<void> = Promise.resolve()

const fakeStream = () => {
  const track = { stop: () => void stopped++ }
  return { getTracks: () => [track] } as unknown as MediaStream
}

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: {
    mediaDevices: {
      getUserMedia: async () => {
        opened++
        await gate
        return fakeStream()
      },
    },
  },
})
Object.assign(globalThis, {
  document: { createElement: () => ({ play: async () => {}, pause: () => {}, videoWidth: 640, videoHeight: 480 }) },
})

const reset = (next: Seeing) => {
  flags = next
  opened = 0
  stopped = 0
  gate = Promise.resolve()
  setSeeingReader(async () => flags)
}

test('the camera is on by default, screen looking off, and camera off covers both', () => {
  assert.deepEqual(seeingFrom({}), { camera: true, screen: false })
  assert.deepEqual(seeingFrom({ JARVIS_SCREEN_LOOK: '1' }), { camera: true, screen: true })
  assert.deepEqual(seeingFrom({ JARVIS_SEEING: '0', JARVIS_SCREEN_LOOK: '1' }), { camera: false, screen: false })
})

test('settings that cannot be read mean no', async () => {
  setSeeingReader(async () => {
    throw new Error('bridge is down')
  })
  assert.deepEqual(await readSeeing(), { camera: false, screen: false })
  await assert.rejects(holdCamera(), { name: 'SeeingOffError' })
})

test('camera off: the camera is never opened', async () => {
  reset({ camera: false, screen: false })
  await assert.rejects(holdCamera(), { name: 'SeeingOffError' })
  assert.equal(opened, 0)
  assert.equal(cameraLive(), false)
})

test('camera off: a screen picture is refused and sharing stops at once', async () => {
  reset({ camera: false, screen: false })
  let pictured = false
  await assert.rejects(
    captureScreenStill({
      share: async () => fakeStream(),
      still: async () => {
        pictured = true
        return { data: 'x', mimeType: 'image/jpeg' }
      },
    }),
    { name: 'SeeingOffError' },
  )
  assert.equal(pictured, false)
  assert.equal(stopped, 1)
})

test('a screen picture stops sharing as soon as it is taken', async () => {
  reset({ camera: true, screen: true })
  const still = await captureScreenStill({ share: async () => fakeStream(), still: async () => ({ data: 'x', mimeType: 'image/jpeg' }) })
  assert.equal(still.data, 'x')
  assert.equal(stopped, 1)
})

test('two holders share one stream, and the last release closes it', async () => {
  reset({ camera: true, screen: false })
  await Promise.all([holdCamera(), holdCamera()])
  assert.equal(opened, 1)
  releaseCamera()
  assert.equal(cameraLive(), true)
  releaseCamera()
  assert.equal(cameraLive(), false)
  assert.equal(stopped, 1)
})

test('switching off stops a live camera and tells the indicator', async () => {
  reset({ camera: true, screen: false })
  const seen: boolean[] = []
  const unwatch = onCameraChange((live) => seen.push(live))
  await holdCamera()
  shutCamera()
  assert.equal(cameraLive(), false)
  assert.equal(stopped, 1)
  assert.deepEqual(seen, [true, false])
  releaseCamera()
  unwatch()
})

test('switching off while the camera is starting does not leave it on', async () => {
  reset({ camera: true, screen: false })
  let go = () => {}
  gate = new Promise<void>((resolve) => (go = resolve))
  const pending = holdCamera()
  while (!opened) await new Promise((r) => setImmediate(r))
  shutCamera()
  go()
  await assert.rejects(pending, { name: 'SeeingOffError' })
  assert.equal(cameraLive(), false)
  assert.equal(stopped, 1)
})

const card = () => {
  let ask: ScreenAsk | null = null
  return { current: () => ask, show: (a: ScreenAsk | null) => void (ask = a) }
}
const picture = async () => ({ data: 'x', mimeType: 'image/jpeg' })

test('nothing is captured until the owner clicks', async () => {
  const c = card()
  let captured = 0
  const result = askToShare('the error', { ...c, capture: async () => (captured++, picture()) })
  assert.equal(captured, 0)
  c.current()!.share()
  assert.deepEqual(await result, { data: 'x', mimeType: 'image/jpeg' })
  assert.equal(c.current(), null)
})

test('declining, ignoring or asking twice captures nothing', async () => {
  const c = card()
  const never = async (): Promise<never> => assert.fail('captured without a click')
  const first = askToShare('a', { ...c, capture: never })
  assert.match(((await askToShare('b', { ...c, capture: never })) as { error: string }).error, /already on screen/)
  c.current()!.decline()
  assert.match(((await first) as { error: string }).error, /declined/)
  const ignored = await askToShare('c', { ...c, capture: never }, 5)
  assert.match((ignored as { error: string }).error, /Nobody answered/)
  assert.equal(c.current(), null)
})
