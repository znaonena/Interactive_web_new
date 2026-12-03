/// <reference lib="webworker" />
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision'
import { readFace } from './face-type'

type Message = { type: 'init' } | { type: 'frame'; bitmap: ImageBitmap; timestamp: number }
const scope = self as unknown as DedicatedWorkerGlobalScope
let detector: FaceLandmarker | null = null

scope.onmessage = async (event: MessageEvent<Message>) => {
  const message = event.data
  if (message.type === 'init') {
    try {
      const asset = (path: string) => new URL(`${import.meta.env.BASE_URL}${path}`, scope.location.origin).href
      const vision = await FilesetResolver.forVisionTasks(asset('wasm'))
      detector = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: asset('models/face_landmarker.task'), delegate: 'CPU' },
        canvas: new OffscreenCanvas(1, 1),
        runningMode: 'VIDEO',
        numFaces: 1,
        outputFaceBlendshapes: true,
      })
      scope.postMessage({ type: 'ready' })
    } catch (error) {
      scope.postMessage({ type: 'error', message: String(error) })
    }
    return
  }

  try {
    if (!detector) throw new Error('Face model is not ready')
    scope.postMessage(readFace(detector.detectForVideo(message.bitmap, message.timestamp)))
  } catch (error) {
    scope.postMessage({ type: 'error', message: String(error) })
  } finally {
    message.bitmap.close()
  }
}
