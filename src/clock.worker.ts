/// <reference lib="webworker" />
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision'
import { readFace } from './clock-gaze'

type Message = { type: 'init' } | { type: 'frame'; bitmap: ImageBitmap; timestamp: number }
const scope = self as unknown as DedicatedWorkerGlobalScope
let face: FaceLandmarker | null = null

scope.onmessage = async (event: MessageEvent<Message>) => {
  const message = event.data
  if (message.type === 'init') {
    try {
      const asset = (path: string) => new URL(`${import.meta.env.BASE_URL}${path}`, scope.location.origin).href
      const vision = await FilesetResolver.forVisionTasks(asset('wasm'))
      face = await FaceLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: asset('models/face_landmarker.task'), delegate: 'CPU' },
        canvas: new OffscreenCanvas(1, 1),
        runningMode: 'VIDEO',
        numFaces: 1,
      })
      scope.postMessage({ type: 'ready' })
    } catch (error) {
      scope.postMessage({ type: 'error', message: String(error) })
    }
    return
  }
  if (!face) {
    message.bitmap.close()
    scope.postMessage({ type: 'error', message: 'Face model is not ready' })
    return
  }
  try {
    const points = face.detectForVideo(message.bitmap, message.timestamp).faceLandmarks[0]
    scope.postMessage(readFace(points, message.bitmap.width / message.bitmap.height))
  } catch (error) {
    scope.postMessage({ type: 'error', message: String(error) })
  } finally {
    message.bitmap.close()
  }
}
