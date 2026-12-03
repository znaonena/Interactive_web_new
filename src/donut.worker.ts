/// <reference lib="webworker" />
import { FilesetResolver, HandLandmarker, ImageSegmenter } from '@mediapipe/tasks-vision'

type Frame = { type: 'frame'; bitmap: ImageBitmap; timestamp: number }
const scope = self as unknown as DedicatedWorkerGlobalScope
let hand: HandLandmarker | null = null
let segmenter: ImageSegmenter | null = null
let lastHandAt = 0
let lastMaskAt = 0

scope.onmessage = async (event: MessageEvent<{ type: 'init' } | Frame>) => {
  const message = event.data
  if (message.type === 'init') {
    try {
      const asset = (path: string) => new URL(`${import.meta.env.BASE_URL}${path}`, scope.location.origin).href
      const vision = await FilesetResolver.forVisionTasks(asset('wasm'))
      const canvas = () => new OffscreenCanvas(1, 1)
      ;[hand, segmenter] = await Promise.all([
        HandLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: asset('models/hand_landmarker.task'), delegate: 'CPU' },
          canvas: canvas(), runningMode: 'VIDEO', numHands: 2,
        }),
        ImageSegmenter.createFromOptions(vision, {
          baseOptions: { modelAssetPath: asset('models/selfie_segmenter.tflite'), delegate: 'CPU' },
          canvas: canvas(), runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false,
        }),
      ])
      scope.postMessage({ type: 'ready' })
    } catch (error) {
      scope.postMessage({ type: 'error', message: String(error) })
    }
    return
  }

  try {
    if (!hand || !segmenter) throw new Error('Donut vision models are not ready')
    let fingers: { x: number; y: number }[] | undefined
    let mask: { data: Float32Array; width: number; height: number } | undefined
    if (message.timestamp - lastHandAt >= 80) {
      lastHandAt = message.timestamp
      const hands = hand.detectForVideo(message.bitmap, message.timestamp).landmarks
      fingers = hands.flatMap(points => [4, 8, 12, 16, 20].map(index => ({ x: points[index].x, y: points[index].y })))
    }
    if (message.timestamp - lastMaskAt >= 175) {
      lastMaskAt = message.timestamp
      segmenter.segmentForVideo(message.bitmap, message.timestamp, result => {
        const masks = result.confidenceMasks
        const person = masks?.[masks.length - 1]
        if (person) mask = { data: new Float32Array(person.getAsFloat32Array()), width: person.width, height: person.height }
      })
    }
    scope.postMessage({ type: 'result', fingers, mask }, mask ? [mask.data.buffer] : [])
  } catch (error) {
    scope.postMessage({ type: 'error', message: String(error) })
  } finally {
    message.bitmap.close()
  }
}
