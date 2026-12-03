import './silhouette.css'
import type { ImageSegmenter } from '@mediapipe/tasks-vision'

type Mask = { data: Float32Array; width: number; height: number }
type WorkerResult = { type: 'result'; mask: Mask | null } | { type: 'error'; message: string }

const video = document.querySelector<HTMLVideoElement>('#camera')!
const canvas = document.querySelector<HTMLCanvasElement>('#symbols')!
const retry = document.querySelector<HTMLButtonElement>('#retry')!
const ctx = canvas.getContext('2d')!
const grid = document.createElement('canvas')
const gridCtx = grid.getContext('2d')!
const maskCanvas = document.createElement('canvas')
const maskCtx = maskCanvas.getContext('2d')!
const capture = document.createElement('canvas')
const captureCtx = capture.getContext('2d', { alpha: false })!

const GLYPHS = ['+', '-', '×', '=', '/', '*', '0', '1']
const COLUMN_STEP = 15
const ROW_STEP = 19
const MASK_TIMEOUT = 480
let confidence = new Float32Array(0)
let pixels: ImageData | null = null
let lastMaskAt = -Infinity
let lastFrameAt = -Infinity
let lastVideoTime = -1
let stream: MediaStream | null = null
let worker: Worker | null = null
let segmenter: ImageSegmenter | null = null
let busy = false
let starting = false
let disposed = false

function clearMask() {
  lastMaskAt = -Infinity
  confidence.fill(0)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
}

function drawMask() {
  const { width, height } = canvas
  ctx.clearRect(0, 0, width, height)
  if (!video.videoWidth || !pixels || performance.now() - lastMaskAt >= MASK_TIMEOUT) return

  // Match the video's centered object-fit: cover crop in the mask's coordinates.
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight)
  const cropWidth = maskCanvas.width * width / (video.videoWidth * scale)
  const cropHeight = maskCanvas.height * height / (video.videoHeight * scale)
  ctx.drawImage(grid, 0, 0)
  ctx.globalCompositeOperation = 'destination-in'
  ctx.drawImage(maskCanvas, (maskCanvas.width - cropWidth) / 2, (maskCanvas.height - cropHeight) / 2,
    cropWidth, cropHeight, 0, 0, width, height)
  ctx.globalCompositeOperation = 'source-over'
}

function resizeGrid() {
  const width = Math.max(1, canvas.clientWidth)
  const height = Math.max(1, canvas.clientHeight)
  const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(5_000_000 / (width * height)))
  canvas.width = grid.width = Math.round(width * ratio)
  canvas.height = grid.height = Math.round(height * ratio)
  gridCtx.setTransform(grid.width / width, 0, 0, grid.height / height, 0, 0)
  gridCtx.font = '700 14px monospace'
  gridCtx.textAlign = 'center'
  gridCtx.textBaseline = 'middle'
  gridCtx.fillStyle = '#00FFFF'
  for (let row = 0; row * ROW_STEP < height; row++) {
    for (let column = 0; column * COLUMN_STEP < width; column++) {
      const seed = Math.imul(row + 1, 0x9e3779b1) ^ Math.imul(column + 1, 0x85ebca6b)
      const index = (Math.imul(seed ^ (seed >>> 16), 0x7feb352d) >>> 29)
      gridCtx.fillText(GLYPHS[index], (column + .5) * COLUMN_STEP, (row + .5) * ROW_STEP)
    }
  }
  drawMask()
}

function updateMask(mask: Mask | null) {
  if (document.hidden) return
  if (!mask) {
    clearMask()
    return
  }

  const reset = !pixels || maskCanvas.width !== mask.width || maskCanvas.height !== mask.height
  if (reset) {
    maskCanvas.width = mask.width
    maskCanvas.height = mask.height
    pixels = maskCtx.createImageData(mask.width, mask.height)
    confidence = new Float32Array(mask.data.length)
  }
  const rgba = pixels!.data
  for (let i = 0; i < mask.data.length; i++) {
    const observed = mask.data[i]
    const previous = confidence[i]
    const difference = observed - previous
    // Smooth small changes while keeping pace with limbs moving across the grid.
    const smoothed = reset ? observed : previous + difference * (Math.abs(difference) > .3 ? .8 : .32)
    confidence[i] = smoothed
    // The newest silhouette limits the alpha so smoothing cannot leave a visible trail.
    const alpha = Math.max(0, Math.min(1, (smoothed - .52) / .16, (observed - .49) / .12))
    rgba[i * 4 + 3] = Math.round(alpha * 255)
  }
  maskCtx.putImageData(pixels!, 0, 0)
  lastMaskAt = performance.now()
  drawMask()
}

function showRetry(message: string) {
  retry.textContent = message
  retry.hidden = false
}

async function startWorker() {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return false
  let candidate: Worker | undefined
  try {
    const instance = new Worker(new URL('./person-segmentation.worker.ts', import.meta.url), { type: 'module' })
    candidate = instance
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Segmentation worker timed out')), 15000)
      instance.onmessage = ({ data }) => {
        if (data.type !== 'ready' && data.type !== 'error') return
        window.clearTimeout(timer)
        if (data.type === 'ready') resolve()
        else reject(new Error(data.message))
      }
      instance.onerror = event => { window.clearTimeout(timer); reject(event) }
      instance.postMessage({ type: 'init' })
    })
    if (disposed) {
      instance.terminate()
      return false
    }
    worker = instance
    instance.onmessage = ({ data }: MessageEvent<WorkerResult>) => {
      busy = false
      if (data.type === 'result') updateMask(data.mask)
      else void recoverWorker(instance, data.message)
    }
    instance.onerror = event => { void recoverWorker(instance, event.message) }
    return true
  } catch (error) {
    candidate?.terminate()
    console.warn('Silhouette segmentation worker unavailable:', error)
    return false
  }
}

async function startMainSegmentation() {
  const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision')
  const base = import.meta.env.BASE_URL
  const vision = await FilesetResolver.forVisionTasks(`${base}wasm`)
  const model = await ImageSegmenter.createFromOptions(vision, {
    baseOptions: { modelAssetPath: `${base}models/selfie_segmenter.tflite`, delegate: 'CPU' },
    canvas: document.createElement('canvas'),
    runningMode: 'VIDEO',
    outputConfidenceMasks: true,
    outputCategoryMask: false,
  })
  if (disposed) model.close()
  else segmenter = model
}

function segmentationFailed(error: unknown) {
  console.error('Silhouette segmentation failed:', error)
  clearMask()
  if (!disposed) showRetry('인물 인식 다시 시도')
}

async function recoverWorker(instance: Worker, error: unknown) {
  if (instance !== worker) return
  console.warn('Silhouette segmentation worker stopped:', error)
  instance.terminate()
  worker = null
  busy = false
  clearMask()
  try { await startMainSegmentation() }
  catch (cause) { segmentationFailed(cause) }
}

function processFrame(now: number) {
  if (document.hidden || busy || (!worker && !segmenter) || video.readyState < video.HAVE_CURRENT_DATA) return
  if (now - lastFrameAt < (worker ? 55 : 90) || video.currentTime === lastVideoTime) return
  lastFrameAt = now
  lastVideoTime = video.currentTime

  const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight))
  const width = Math.max(1, Math.round(video.videoWidth * scale))
  const height = Math.max(1, Math.round(video.videoHeight * scale))
  if (capture.width !== width || capture.height !== height) {
    capture.width = width
    capture.height = height
  }
  captureCtx.drawImage(video, 0, 0, width, height)

  const activeWorker = worker
  if (activeWorker) {
    busy = true
    void createImageBitmap(capture).then(bitmap => {
      if (activeWorker !== worker) {
        bitmap.close()
        return
      }
      try { activeWorker.postMessage({ type: 'frame', bitmap, timestamp: now }, [bitmap]) }
      catch (error) { bitmap.close(); throw error }
    }).catch(error => { void recoverWorker(activeWorker, error) })
  } else {
    segmenter?.segmentForVideo(capture, now, result => {
      const person = result.confidenceMasks?.at(-1)
      updateMask(person ? { data: person.getAsFloat32Array(), width: person.width, height: person.height } : null)
    })
  }
}

function frame(now: number) {
  if (disposed) return
  requestAnimationFrame(frame)
  if (performance.now() - lastMaskAt >= MASK_TIMEOUT && Number.isFinite(lastMaskAt)) clearMask()
  try { processFrame(now) }
  catch (error) {
    if (worker) {
      void recoverWorker(worker, error)
      return
    }
    const model = segmenter
    segmenter = null
    try { model?.close() } catch (cause) { console.warn('Silhouette model cleanup failed:', cause) }
    segmentationFailed(error)
  }
}

async function start() {
  if (starting || disposed) return
  starting = true
  retry.hidden = true
  try {
    if (!stream) {
      try {
        const camera = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
        })
        if (disposed) {
          camera.getTracks().forEach(track => track.stop())
          return
        }
        stream = camera
        lastVideoTime = -1
        video.srcObject = camera
        for (const track of camera.getVideoTracks()) {
          track.enabled = !document.hidden
          track.addEventListener('ended', () => {
            if (stream !== camera) return
            stream = null
            video.srcObject = null
            clearMask()
            showRetry('카메라 다시 연결')
          })
        }
      } catch (error) {
        console.error('Silhouette camera unavailable:', error)
        const denied = error instanceof DOMException && error.name === 'NotAllowedError'
        showRetry(denied ? '카메라 권한을 확인하고 다시 시도' : '카메라 다시 연결')
        return
      }
    }
    try {
      if (!document.hidden) await video.play()
    } catch (error) {
      if (!document.hidden) {
        console.warn('Silhouette camera playback failed:', error)
        showRetry('카메라 다시 시작')
        return
      }
    }
    if (!worker && !segmenter && !await startWorker() && !disposed) await startMainSegmentation()
  } catch (error) { segmentationFailed(error) }
  finally { starting = false }
}

retry.addEventListener('click', () => { void start() })
window.addEventListener('resize', resizeGrid)
video.addEventListener('resize', clearMask)
document.addEventListener('visibilitychange', () => {
  stream?.getVideoTracks().forEach(track => { track.enabled = !document.hidden })
  if (document.hidden) {
    video.pause()
    clearMask()
  } else if (stream) {
    lastVideoTime = -1
    void video.play().catch(() => showRetry('카메라 다시 시작'))
  }
})
window.addEventListener('pagehide', event => {
  if (event.persisted) return
  disposed = true
  stream?.getTracks().forEach(track => track.stop())
  worker?.terminate()
  segmenter?.close()
})
resizeGrid()
requestAnimationFrame(frame)
void start()
