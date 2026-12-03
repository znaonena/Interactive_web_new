/// <reference lib="webworker" />
import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision'

type Frame = { type: 'frame'; bitmap: ImageBitmap; timestamp: number }
const scope = self as unknown as DedicatedWorkerGlobalScope
let segmenter: ImageSegmenter | null = null

scope.onmessage = async (event: MessageEvent<{ type: 'init' } | Frame>) => {
  const message = event.data
  if (message.type === 'init') {
    try {
      const asset = (path: string) => new URL(`${import.meta.env.BASE_URL}${path}`, scope.location.origin).href
      const vision = await FilesetResolver.forVisionTasks(asset('wasm'))
      segmenter = await ImageSegmenter.createFromOptions(vision, {
        baseOptions: { modelAssetPath: asset('models/selfie_segmenter.tflite'), delegate: 'CPU' },
        canvas: new OffscreenCanvas(1, 1),
        runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false,
      })
      scope.postMessage({ type: 'ready' })
    } catch (error) { scope.postMessage({ type: 'error', message: String(error) }) }
    return
  }
  const { bitmap, timestamp } = message
  if (!segmenter) { bitmap.close(); return }
  try {
    segmenter.segmentForVideo(bitmap, timestamp, result => {
      const masks = result.confidenceMasks
      const person = masks?.[masks.length - 1]
      if (!person) { scope.postMessage({ type: 'result', mask: null }); return }
      const data = new Float32Array(person.getAsFloat32Array())
      scope.postMessage({ type: 'result', mask: { data, width: person.width, height: person.height } }, [data.buffer])
    })
  } catch (error) { scope.postMessage({ type: 'error', message: String(error) }) }
  finally { bitmap.close() }
}
