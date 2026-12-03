/// <reference lib="webworker" />
import { FaceLandmarker, FilesetResolver, HandLandmarker, ImageSegmenter } from '@mediapipe/tasks-vision'

type FrameMessage = { type: 'frame'; bitmap: ImageBitmap; timestamp: number; snowing: boolean; particles: boolean }
type InitMessage = { type: 'init' }
const scope = self as unknown as DedicatedWorkerGlobalScope
let hand: HandLandmarker | null = null
let face: FaceLandmarker | null = null
let segmenter: ImageSegmenter | null = null
let lastHand = 0, lastFace = 0, lastSegment = 0

scope.onmessage = async (event: MessageEvent<InitMessage | FrameMessage>) => {
  const message = event.data
  if (message.type === 'init') {
    try {
      const base = import.meta.env.BASE_URL
      const asset = (path: string) => new URL(`${base}${path}`, scope.location.origin).href
      const vision = await FilesetResolver.forVisionTasks(asset('wasm'))
      const canvas = () => new OffscreenCanvas(1, 1)
      ;[hand, face, segmenter] = await Promise.all([
        HandLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: asset('models/hand_landmarker.task'), delegate: 'CPU' }, canvas: canvas(), runningMode: 'VIDEO', numHands: 1 }),
        FaceLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: asset('models/face_landmarker.task'), delegate: 'CPU' }, canvas: canvas(), runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true }),
        ImageSegmenter.createFromOptions(vision, { baseOptions: { modelAssetPath: asset('models/selfie_segmenter.tflite'), delegate: 'CPU' }, canvas: canvas(), runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false }),
      ])
      scope.postMessage({ type: 'ready' })
    } catch (error) {
      scope.postMessage({ type: 'error', message: String(error) })
    }
    return
  }
  const { bitmap, timestamp, snowing, particles } = message
  if (!hand || !face || !segmenter) { bitmap.close(); scope.postMessage({ type: 'error', message: 'Vision models are not ready' }); return }
  try {
    let tip: { x: number; y: number } | null | undefined
    let mouth: { x: number; y: number } | null | undefined
    let mouthOpen: boolean | undefined
    let mask: { data: Float32Array; width: number; height: number } | undefined
    if (timestamp - lastHand >= 90) {
      lastHand = timestamp
      const p = hand.detectForVideo(bitmap, timestamp).landmarks[0]?.[8]
      tip = p ? { x: p.x, y: p.y } : null
    }
    const faceDue = snowing && timestamp - lastFace >= 140
    const segmentDue = particles && timestamp - lastSegment >= 180
    if (faceDue && (!segmentDue || lastFace <= lastSegment)) {
      lastFace = timestamp
      const result = face.detectForVideo(bitmap, timestamp)
      const landmarks = result.faceLandmarks[0]
      mouthOpen = (result.faceBlendshapes[0]?.categories.find(c => c.categoryName === 'jawOpen')?.score || 0) > .24
      mouth = landmarks?.[13] && landmarks?.[14]
        ? { x: (landmarks[13].x + landmarks[14].x) / 2, y: (landmarks[13].y + landmarks[14].y) / 2 }
        : null
    }
    else if (segmentDue) {
      lastSegment = timestamp
      segmenter.segmentForVideo(bitmap, timestamp, result => {
        const masks = result.confidenceMasks
        const person = masks?.[masks.length - 1]
        if (person) mask = { data: new Float32Array(person.getAsFloat32Array()), width: person.width, height: person.height }
      })
    }
    const output = { type: 'result', tip, mouth, mouthOpen, mask }
    scope.postMessage(output, mask ? [mask.data.buffer] : [])
  } catch (error) {
    scope.postMessage({ type: 'error', message: String(error) })
  } finally {
    bitmap.close()
  }
}
