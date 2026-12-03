import './face.css'
import type { FaceLandmarker } from '@mediapipe/tasks-vision'
import { readFace, type FaceMessage } from './face-type'
import { FaceGestures, type FaceWord } from './face-gestures'

type Point = { x: number; y: number }
type Pose = { x: number; y: number; size: number; roll: number; yaw: number; stretch: number; opacity: number }
type WorkerMessage = FaceMessage | { type: 'error'; message: string }
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main class="face-app" id="face-app" aria-label="얼굴 반응형 타이포그래피 예제">
    <video class="face-video" id="face-video" autoplay muted playsinline aria-hidden="true"></video>
    <div class="face-shade" aria-hidden="true"></div>
    <div class="face-word" id="face-word" aria-hidden="true">FACE</div>
    <header class="face-header">
      <nav class="face-nav" aria-label="카메라 예제"><a href="./snow.html">Snow</a><a href="./rubber.html">고무 인간</a><a href="./minecraft.html">MineCraft</a><a href="./clock.html">Face Clock</a><a href="./donut.html">Donut Drop</a><a href="./silhouette.html">실루엣</a></nav>
      <div class="face-title"><span>INTERACTIVE CAMERA / 05</span><h1>FACE</h1></div>
    </header>
    <section class="face-intro" id="face-intro">
      <div class="face-intro-card">
        <span class="face-eyebrow">TYPE MOVES WITH YOU</span>
        <h2>표정이 글자가 됩니다.</h2>
        <p>입을 벌리고, 눈을 깜빡이고, 웃어 보세요. 고개를 기울이거나 돌리면 글자도 따라 움직이고, 좌우로 2초 이상 흔들면 NO로 바뀝니다.</p>
        <button id="face-start" type="button">카메라 시작 <span aria-hidden="true">↗</span></button>
        <small>카메라 영상과 얼굴 인식은 이 기기에서 처리됩니다.</small>
      </div>
    </section>
    <div class="face-find" aria-hidden="true"><div class="face-find-frame"></div><span>얼굴을 화면에 맞춰 주세요</span></div>
    <footer class="face-footer">
      <div class="face-hint">입 벌리기 <i>↕</i> 눈 깜빡이기 <i>◌</i> 웃기 <i>SMILE</i> 좌우로 2초 흔들기 <i>NO</i></div>
      <div class="face-status" id="face-status" role="status" aria-live="polite">카메라를 시작해 주세요</div>
    </footer>
  </main>
`

const app = document.querySelector<HTMLElement>('#face-app')!
const video = document.querySelector<HTMLVideoElement>('#face-video')!
const word = document.querySelector<HTMLElement>('#face-word')!
const startButton = document.querySelector<HTMLButtonElement>('#face-start')!
const status = document.querySelector<HTMLElement>('#face-status')!
const captureCanvas = document.createElement('canvas')
const captureCtx = captureCanvas.getContext('2d', { alpha: false })!

let width = 1, height = 1
let stream: MediaStream | null = null
let worker: Worker | null = null
let model: FaceLandmarker | null = null
let running = false, loading = false, busy = false
let lastCaptureAt = 0, lastVideoTime = -1, lastFaceAt = 0
let target: Pose | null = null
let displayed: Pose | null = null
const gestures = new FaceGestures()

function setStatus(message: string, error = false) {
  status.textContent = message
  status.classList.toggle('error', error)
}

function setWord(next: FaceWord) {
  if (word.textContent !== next) word.textContent = next
}

function resize() {
  const bounds = app.getBoundingClientRect()
  width = Math.max(1, bounds.width)
  height = Math.max(1, bounds.height)
}

function modelPoint(point: Point): Point {
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight)
  const left = (width - video.videoWidth * scale) / 2
  const top = (height - video.videoHeight * scale) / 2
  return { x: width - (point.x * video.videoWidth * scale + left), y: point.y * video.videoHeight * scale + top }
}

function handleFace(message: FaceMessage) {
  if (document.hidden || !video.videoWidth) return
  const face = message.face
  if (!face) {
    target = null
    gestures.reset()
    app.classList.remove('face-visible')
    setStatus('얼굴을 화면에 맞춰 주세요')
    return
  }

  const chin = modelPoint(face.chin)
  const cheekA = modelPoint(face.leftCheek)
  const cheekB = modelPoint(face.rightCheek)
  const eyeA = modelPoint(face.leftEye)
  const eyeB = modelPoint(face.rightEye)
  const nose = modelPoint(face.nose)
  const leftEye = eyeA.x < eyeB.x ? eyeA : eyeB
  const rightEye = eyeA.x < eyeB.x ? eyeB : eyeA
  const faceWidth = Math.hypot(cheekA.x - cheekB.x, cheekA.y - cheekB.y)
  const rollRadians = Math.atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x)
  const roll = clamp(rollRadians * 180 / Math.PI, -42, 42)
  const cheekMiddle = { x: (cheekA.x + cheekB.x) / 2, y: (cheekA.y + cheekB.y) / 2 }
  const noseOffset = (nose.x - cheekMiddle.x) * Math.cos(rollRadians) + (nose.y - cheekMiddle.y) * Math.sin(rollRadians)
  const yaw = clamp(noseOffset / Math.max(1, faceWidth / 2) * 48, -52, 52)
  const size = clamp(faceWidth * .38, 48, 128)
  const mouth = clamp((face.jawOpen - .08) / .65, 0, 1)
  const blink = clamp((face.blink - .30) / .46, 0, 1)
  const below = size * (.86 + mouth * .4)

  target = {
    x: chin.x - Math.sin(rollRadians) * below,
    y: chin.y + Math.cos(rollRadians) * below,
    size,
    roll,
    yaw,
    stretch: 1 + mouth * .95,
    opacity: 1 - blink,
  }
  const now = performance.now()
  setWord(gestures.update(face.smile, yaw, now))
  if (!displayed || now - lastFaceAt > 700) displayed = { ...target }
  lastFaceAt = now
  if (!app.classList.contains('face-visible')) {
    app.classList.add('face-visible')
    setStatus('글자가 얼굴을 따라 움직이고 있어요')
  }
}

async function startWorkerVision() {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return false
  let candidate: Worker | null = null
  try {
    candidate = new Worker(new URL('./face.worker.ts', import.meta.url), { type: 'module' })
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Face worker timed out')), 20000)
      candidate!.onmessage = event => {
        if (event.data?.type !== 'ready' && event.data?.type !== 'error') return
        window.clearTimeout(timer)
        event.data.type === 'ready' ? resolve() : reject(new Error(event.data.message))
      }
      candidate!.onerror = event => { window.clearTimeout(timer); reject(event) }
      candidate!.postMessage({ type: 'init' })
    })
    worker = candidate
    candidate.onmessage = (event: MessageEvent<WorkerMessage>) => {
      busy = false
      if (event.data.type === 'error') void workerFailed(event.data.message)
      else handleFace(event.data)
    }
    candidate.onerror = event => { void workerFailed(event.message) }
    return true
  } catch (error) {
    console.warn('FACE worker setup failed:', error)
    candidate?.terminate()
    return false
  }
}

async function startMainVision() {
  const { FilesetResolver, FaceLandmarker } = await import('@mediapipe/tasks-vision')
  const vision = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}wasm`)
  model = await FaceLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}models/face_landmarker.task`, delegate: 'CPU' },
    runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true,
  })
}

async function workerFailed(error: unknown) {
  if (!worker) return
  console.warn('FACE worker failed:', error)
  worker.terminate()
  worker = null
  busy = false
  setStatus('얼굴 추적을 다시 준비하고 있어요')
  try { await startMainVision(); setStatus('얼굴을 화면에 맞춰 주세요') }
  catch (cause) { console.error('FACE fallback failed:', cause); setStatus('얼굴 인식을 시작하지 못했어요', true) }
}

function captureFrame(now: number) {
  if (!running || document.hidden || !video.videoWidth || now - lastCaptureAt < 85 || video.currentTime === lastVideoTime || (worker && busy) || (!worker && !model)) return
  lastCaptureAt = now
  lastVideoTime = video.currentTime
  if (worker) {
    const scale = Math.min(1, 640 / video.videoWidth, 480 / video.videoHeight)
    const frameWidth = Math.max(1, Math.round(video.videoWidth * scale))
    const frameHeight = Math.max(1, Math.round(video.videoHeight * scale))
    if (captureCanvas.width !== frameWidth || captureCanvas.height !== frameHeight) {
      captureCanvas.width = frameWidth
      captureCanvas.height = frameHeight
    }
    captureCtx.drawImage(video, 0, 0, frameWidth, frameHeight)
    const activeWorker = worker
    busy = true
    void createImageBitmap(captureCanvas).then(bitmap => {
      if (worker !== activeWorker) { bitmap.close(); busy = false; return }
      try { activeWorker.postMessage({ type: 'frame', bitmap, timestamp: now }, [bitmap]) }
      catch (error) { bitmap.close(); void workerFailed(error) }
    }).catch(error => { void workerFailed(error) })
  } else if (model) {
    try { handleFace(readFace(model.detectForVideo(video, now))) }
    catch (error) { console.error('FACE detection failed:', error); model.close(); model = null; setStatus('얼굴을 인식하지 못했어요', true) }
  }
}

function frame(now: number) {
  requestAnimationFrame(frame)
  captureFrame(now)
  if (now - lastFaceAt > 650) {
    app.classList.remove('face-visible')
    gestures.reset()
  }
  if (app.classList.contains('face-visible')) setWord(gestures.current(now))
  if (!target || !displayed) return
  const ease = .28
  displayed.x += (target.x - displayed.x) * ease
  displayed.y += (target.y - displayed.y) * ease
  displayed.size += (target.size - displayed.size) * ease
  displayed.roll += (target.roll - displayed.roll) * ease
  displayed.yaw += (target.yaw - displayed.yaw) * ease
  displayed.stretch += (target.stretch - displayed.stretch) * ease
  displayed.opacity += (target.opacity - displayed.opacity) * .7
  word.style.left = `${displayed.x}px`
  word.style.top = `${displayed.y}px`
  word.style.fontSize = `${displayed.size}px`
  word.style.opacity = String(displayed.opacity)
  word.style.transform = `translate(-50%, -50%) perspective(500px) rotate(${displayed.roll}deg) rotateY(${displayed.yaw}deg) scaleY(${displayed.stretch})`
}

async function startCamera() {
  if (loading || running) return
  if (!navigator.mediaDevices?.getUserMedia) { setStatus('이 브라우저에서는 카메라를 사용할 수 없어요', true); return }
  loading = true
  startButton.disabled = true
  startButton.textContent = '준비 중…'
  setStatus('카메라를 연결하고 있어요')
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } })
    video.srcObject = stream
    await video.play()
    running = true
    app.classList.add('camera-running')
    setStatus('얼굴 인식 모델을 준비하고 있어요')
    if (!await startWorkerVision()) await startMainVision()
    setStatus('얼굴을 화면에 맞춰 주세요')
  } catch (error) {
    console.error('FACE startup failed:', error)
    setStatus(error instanceof DOMException && error.name === 'NotAllowedError' ? '카메라 권한을 허용해 주세요' : '카메라 또는 얼굴 인식을 시작하지 못했어요', true)
    stream?.getTracks().forEach(track => track.stop())
    stream = null
    video.srcObject = null
    worker?.terminate()
    worker = null
    model?.close()
    model = null
    running = false
    app.classList.remove('camera-running', 'face-visible')
    startButton.disabled = false
    startButton.textContent = '다시 시도'
  } finally { loading = false }
}

startButton.addEventListener('click', startCamera)
window.addEventListener('pagehide', () => { stream?.getTracks().forEach(track => track.stop()); worker?.terminate(); model?.close() })
document.addEventListener('visibilitychange', () => {
  if (!stream) return
  for (const track of stream.getVideoTracks()) track.enabled = !document.hidden
  if (document.hidden) { video.pause(); app.classList.remove('face-visible'); gestures.reset() }
  else if (running) { lastVideoTime = -1; void video.play().catch(error => setStatus(`카메라를 다시 시작하지 못했어요: ${String(error)}`, true)) }
})
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(app)
else window.addEventListener('resize', resize)
resize()
requestAnimationFrame(frame)
