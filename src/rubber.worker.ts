/// <reference lib="webworker" />
import { FaceLandmarker, FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision'

type FrameMessage = { type: 'frame'; bitmap: ImageBitmap; timestamp: number }
type InitMessage = { type: 'init' }
const scope = self as unknown as DedicatedWorkerGlobalScope
let face: FaceLandmarker | null = null
let hand: HandLandmarker | null = null

scope.onmessage = async (event: MessageEvent<FrameMessage | InitMessage>) => {
  const message = event.data
  if (message.type === 'init') {
    try {
      const asset = (path: string) => new URL(`${import.meta.env.BASE_URL}${path}`, scope.location.origin).href
      const vision = await FilesetResolver.forVisionTasks(asset('wasm'))
      const canvas = () => new OffscreenCanvas(1, 1)
      face = await FaceLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: asset('models/face_landmarker.task'), delegate: 'CPU' }, canvas: canvas(), runningMode: 'VIDEO', numFaces: 1 })
      // The MediaPipe module worker loader uses dynamic import, which caches the
      // loader module. A distinct URL runs its factory again for the second task.
      const handVision = { ...vision, wasmLoaderPath: `${vision.wasmLoaderPath}?task=hand` }
      hand = await HandLandmarker.createFromOptions(handVision, { baseOptions: { modelAssetPath: asset('models/hand_landmarker.task'), delegate: 'CPU' }, canvas: canvas(), runningMode: 'VIDEO', numHands: 1 })
      scope.postMessage({ type: 'ready' })
    } catch (error) {
      scope.postMessage({ type: 'error', message: String(error) })
    }
    return
  }
  if (!face || !hand) { message.bitmap.close(); scope.postMessage({ type: 'error', message: 'Vision models are not ready' }); return }
  try {
    const faceLandmarks = face.detectForVideo(message.bitmap, message.timestamp).faceLandmarks[0]
    const handLandmarks = hand.detectForVideo(message.bitmap, message.timestamp).landmarks[0]
    const points = faceLandmarks ? new Float32Array(faceLandmarks.length * 2) : null
    if (points) for (let i = 0; i < faceLandmarks.length; i++) {
      points[i * 2] = faceLandmarks[i].x
      points[i * 2 + 1] = faceLandmarks[i].y
    }
    const fingers = handLandmarks ? [4, 8, 5, 17].map(i => ({ x: handLandmarks[i].x, y: handLandmarks[i].y })) : null
    scope.postMessage({ type: 'result', face: points, fingers }, points ? [points.buffer] : [])
  } catch (error) {
    scope.postMessage({ type: 'error', message: String(error) })
  } finally {
    message.bitmap.close()
  }
}
