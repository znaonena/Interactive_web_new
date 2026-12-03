import './rubber.css'
import type { FaceLandmarker, HandLandmarker } from '@mediapipe/tasks-vision'

type Point = { x: number; y: number }
type Finger = Point
type VisionResult = { type: 'result'; face: Float32Array | null; fingers: Finger[] | null }
type Snapshot = { canvas: HTMLCanvasElement; at: number; nose: Point }
type Grip = { landmark: number; local: Point; offset: Point; velocity: Point; target: Point; held: boolean; texture: Snapshot | null }

const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109]
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main class="rubber-app" id="rubber-app" aria-label="고무 인간 카메라 예제">
    <video class="rubber-video" id="camera" autoplay muted playsinline aria-hidden="true"></video>
    <canvas class="rubber-canvas" id="scene" aria-label="고무처럼 늘어나는 얼굴"></canvas>
    <header class="rubber-header">
      <nav class="rubber-nav" aria-label="카메라 예제"><a class="rubber-back" href="./snow.html"><span aria-hidden="true">←</span> Snow</a><a class="rubber-back" href="./minecraft.html">MineCraft <span aria-hidden="true">↗</span></a><a class="rubber-back" href="./clock.html">Face Clock <span aria-hidden="true">↗</span></a><a class="rubber-back" href="./face.html">FACE <span aria-hidden="true">↗</span></a><a class="rubber-back" href="./donut.html">Donut Drop <span aria-hidden="true">↗</span></a><a class="rubber-back" href="./silhouette.html">실루엣</a></nav>
      <h1 class="rubber-heading">고무 인간<span>Rubber Face Experiment</span></h1>
    </header>
    <div class="rubber-intro"><p>엄지와 검지로 얼굴을 집어<br>부드럽게 당겨 보세요.</p><button class="rubber-start" id="start" type="button">카메라 시작</button></div>
    <div class="rubber-footer"><div class="rubber-hint" id="hint">얼굴 위에서 Pinch → 이동 → 놓기<br>마우스나 터치로도 당겨 볼 수 있어요</div><div class="rubber-status" id="status" role="status" aria-live="polite">카메라를 시작해 주세요</div></div>
  </main>
`

const app = document.querySelector<HTMLElement>('#rubber-app')!
const video = document.querySelector<HTMLVideoElement>('#camera')!
const canvas = document.querySelector<HTMLCanvasElement>('#scene')!
const ctx = canvas.getContext('2d')!
const startButton = document.querySelector<HTMLButtonElement>('#start')!
const status = document.querySelector<HTMLElement>('#status')!
const faceCanvas = document.createElement('canvas')
const faceCtx = faceCanvas.getContext('2d')!
const captureCanvas = document.createElement('canvas')
const captureCtx = captureCanvas.getContext('2d', { alpha: false })!

let width = 1, height = 1, dpr = 1
let stream: MediaStream | null = null
let worker: Worker | null = null
let workerBusy = false
let faceModel: FaceLandmarker | null = null
let handModel: HandLandmarker | null = null
let landmarks: Point[] | null = null
let lastFaceAt = 0, lastHandAt = 0, lastHandSeenAt = 0, lastCaptureAt = 0, lastVideoTime = -1
let grip: Grip | null = null
let handGrip = false, pointerId: number | null = null
let running = false, loading = false, lastFrame = performance.now()
let pinchClosed = false
let lastSnapshotAt = 0
const snapshots: Snapshot[] = []

function setStatus(message: string, error = false) {
  status.textContent = message
  status.classList.toggle('error', error)
}
function resize() {
  const rect = app.getBoundingClientRect()
  width = Math.max(1, Math.round(rect.width))
  height = Math.max(1, Math.round(rect.height))
  dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4_000_000 / (width * height)))
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  faceCanvas.width = width
  faceCanvas.height = height
  snapshots.length = 0
  grip = null
  handGrip = false
  pointerId = null
}
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(app)
else window.addEventListener('resize', resize)

function cameraGeometry() {
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight)
  return { scale, left: (width - video.videoWidth * scale) / 2, top: (height - video.videoHeight * scale) / 2 }
}
function modelPoint(point: Point): Point {
  const g = cameraGeometry()
  return { x: width - (point.x * video.videoWidth * g.scale + g.left), y: point.y * video.videoHeight * g.scale + g.top }
}
function updateFace(raw: Float32Array | null, now: number) {
  if (!raw || !video.videoWidth) return
  const next: Point[] = []
  for (let i = 0; i < raw.length; i += 2) {
    const p = modelPoint({ x: raw[i], y: raw[i + 1] })
    const previous = landmarks?.[i / 2]
    next.push(previous ? { x: previous.x * .34 + p.x * .66, y: previous.y * .34 + p.y * .66 } : p)
  }
  landmarks = next
  lastFaceAt = now
}
function ovalPoints() { return OVAL.map(i => landmarks![i]).filter(Boolean) }
function pointInsideFace(point: Point) {
  if (!landmarks || performance.now() - lastFaceAt > 350) return false
  const polygon = ovalPoints()
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i], b = polygon[j]
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}
function nearestLandmark(point: Point) {
  let index = 0, best = Infinity
  for (let i = 0; i < landmarks!.length; i++) {
    const d = distance(point, landmarks![i])
    if (d < best) { best = d; index = i }
  }
  return index
}
function gripAnchor(active: Grip): Point {
  const p = landmarks?.[active.landmark]
  return p ? { x: p.x + active.local.x, y: p.y + active.local.y } : { x: active.local.x, y: active.local.y }
}
function deformationRadius() {
  if (!landmarks) return 0
  const faceWidth = distance(landmarks[234], landmarks[454])
  const faceHeight = distance(landmarks[10], landmarks[152])
  return Math.max(28, Math.min(faceWidth * .28, faceHeight * .24))
}
function beginGrip(point: Point) {
  if (!pointInsideFace(point)) return false
  const landmark = nearestLandmark(point)
  const nearest = landmarks![landmark]
  const now = performance.now()
  const texture = snapshots.findLast(frame => now - frame.at >= 180) ?? snapshots[0] ?? null
  grip = { landmark, local: { x: point.x - nearest.x, y: point.y - nearest.y }, offset: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, target: { x: 0, y: 0 }, held: true, texture }
  setStatus('잡은 지점을 움직여 얼굴을 늘려 보세요')
  return true
}
function moveGrip(point: Point) {
  if (!grip || !grip.held) return
  const anchor = gripAnchor(grip)
  const dx = point.x - anchor.x, dy = point.y - anchor.y
  // Keep the local mesh from folding over itself when the hand moves far away.
  const limit = deformationRadius() * .75
  const scale = Math.min(1, limit / Math.max(1, Math.hypot(dx, dy)))
  grip.target = { x: dx * scale, y: dy * scale }
}
function releaseGrip() {
  if (!grip || !grip.held) return
  grip.held = false
  grip.target = { x: 0, y: 0 }
  setStatus('얼굴이 원래 모습으로 돌아가는 중')
}
function updateHand(raw: Finger[] | null, now: number) {
  lastHandAt = now
  if (!raw || !video.videoWidth) {
    if (now - lastHandSeenAt > 180) {
      if (handGrip) { releaseGrip(); handGrip = false }
      pinchClosed = false
    }
    return
  }
  lastHandSeenAt = now
  const [thumb, index, palmA, palmB] = raw.map(modelPoint)
  const pinch = distance(thumb, index)
  const palm = Math.max(30, distance(palmA, palmB))
  const closed = pinch < palm * (pinchClosed ? .48 : .32)
  const midpoint = { x: (thumb.x + index.x) / 2, y: (thumb.y + index.y) / 2 }
  if (closed && !pinchClosed && pointerId === null) handGrip = beginGrip(midpoint)
  if (closed && handGrip) moveGrip(midpoint)
  if (!closed && handGrip) { releaseGrip(); handGrip = false }
  pinchClosed = closed
}
function handleVision(result: VisionResult) {
  const now = performance.now()
  updateFace(result.face, now)
  updateHand(result.fingers, now)
}
function workerFailed(error: unknown) {
  if (!worker) return
  console.warn('Rubber Face worker failed, using main thread:', error)
  worker.terminate()
  worker = null
  workerBusy = false
  void startMainVision().then(() => setStatus('준비 완료 · 얼굴 위에서 Pinch 해 보세요')).catch(cause => {
    console.error('Vision fallback failed:', cause)
    setStatus('얼굴·손 추적을 시작하지 못했어요 · 마우스나 터치로 시도해 주세요', true)
  })
}
async function startWorkerVision() {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return false
  let candidate: Worker | null = null
  try {
    candidate = new Worker(new URL('./rubber.worker.ts', import.meta.url), { type: 'module' })
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Vision worker timed out')), 20000)
      candidate!.onmessage = event => {
        if (event.data?.type !== 'ready' && event.data?.type !== 'error') return
        window.clearTimeout(timeout)
        event.data.type === 'ready' ? resolve() : reject(new Error(event.data.message))
      }
      candidate!.onerror = event => { window.clearTimeout(timeout); reject(event) }
      candidate!.postMessage({ type: 'init' })
    })
    worker = candidate
    candidate.onmessage = (event: MessageEvent<VisionResult | { type: 'error'; message: string }>) => {
      workerBusy = false
      if (event.data.type === 'error') workerFailed(event.data.message)
      else handleVision(event.data)
    }
    candidate.onerror = event => workerFailed(event.message)
    return true
  } catch (error) {
    console.warn('Rubber Face worker setup failed:', error)
    candidate?.terminate()
    return false
  }
}
async function startMainVision() {
  const { FilesetResolver, FaceLandmarker, HandLandmarker } = await import('@mediapipe/tasks-vision')
  const vision = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}wasm`)
  const base = `${import.meta.env.BASE_URL}models/`
  faceModel = await FaceLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: `${base}face_landmarker.task`, delegate: 'CPU' }, runningMode: 'VIDEO', numFaces: 1 })
  handModel = await HandLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: `${base}hand_landmarker.task`, delegate: 'CPU' }, runningMode: 'VIDEO', numHands: 1 })
}
async function startVision() { if (!await startWorkerVision()) await startMainVision() }
function queueWorkerFrame(now: number) {
  if (!worker || workerBusy || now - lastCaptureAt < 95 || !video.videoWidth || video.currentTime === lastVideoTime) return
  lastCaptureAt = now
  lastVideoTime = video.currentTime
  const scale = Math.min(1, 640 / video.videoWidth, 480 / video.videoHeight)
  const inputWidth = Math.max(1, Math.round(video.videoWidth * scale))
  const inputHeight = Math.max(1, Math.round(video.videoHeight * scale))
  if (captureCanvas.width !== inputWidth || captureCanvas.height !== inputHeight) { captureCanvas.width = inputWidth; captureCanvas.height = inputHeight }
  captureCtx.drawImage(video, 0, 0, inputWidth, inputHeight)
  const activeWorker = worker
  workerBusy = true
  void createImageBitmap(captureCanvas).then(bitmap => {
    if (worker !== activeWorker) { bitmap.close(); workerBusy = false; return }
    try { activeWorker.postMessage({ type: 'frame', bitmap, timestamp: now }, [bitmap]) }
    catch (error) { bitmap.close(); workerFailed(error) }
  }).catch(workerFailed)
}
function processMainVision(now: number) {
  if (!faceModel || !handModel || now - lastCaptureAt < 110 || video.currentTime === lastVideoTime) return
  lastCaptureAt = now
  lastVideoTime = video.currentTime
  const face = faceModel.detectForVideo(video, now).faceLandmarks[0]
  const hand = handModel.detectForVideo(video, now).landmarks[0]
  const raw = face ? new Float32Array(face.flatMap(p => [p.x, p.y])) : null
  const fingers = hand ? [4, 8, 5, 17].map(i => ({ x: hand[i].x, y: hand[i].y })) : null
  handleVision({ type: 'result', face: raw, fingers })
}

function facePath(target: CanvasRenderingContext2D, points: Point[]) {
  target.beginPath()
  for (let i = 0; i < points.length; i++) {
    const current = points[i], next = points[(i + 1) % points.length]
    const mid = { x: (current.x + next.x) / 2, y: (current.y + next.y) / 2 }
    if (i === 0) target.moveTo(mid.x, mid.y)
    target.quadraticCurveTo(next.x, next.y, (next.x + points[(i + 2) % points.length].x) / 2, (next.y + points[(i + 2) % points.length].y) / 2)
  }
  target.closePath()
}
function drawVideo(target: CanvasRenderingContext2D) {
  const g = cameraGeometry()
  target.save()
  target.translate(width, 0)
  target.scale(-1, 1)
  target.drawImage(video, g.left, g.top, video.videoWidth * g.scale, video.videoHeight * g.scale)
  target.restore()
}
function captureCleanFace(now: number) {
  if (!landmarks?.[1] || now - lastFaceAt > 260 || grip || now - lastSnapshotAt < 110) return
  lastSnapshotAt = now
  const snapshot = document.createElement('canvas')
  const scale = Math.min(1, 1280 / width, 1280 / height)
  snapshot.width = Math.max(1, Math.round(width * scale))
  snapshot.height = Math.max(1, Math.round(height * scale))
  const target = snapshot.getContext('2d')!
  target.scale(snapshot.width / width, snapshot.height / height)
  drawVideo(target)
  snapshots.push({ canvas: snapshot, at: now, nose: { ...landmarks[1] } })
  if (snapshots.length > 4) snapshots.shift()
}
function warpPoint(p: Point, anchor: Point, offset: Point, radius: number): Point {
  const dx = p.x - anchor.x, dy = p.y - anchor.y
  const weight = Math.exp(-2 * (dx * dx + dy * dy) / (radius * radius))
  return { x: p.x + offset.x * weight, y: p.y + offset.y * weight }
}
function drawTriangle(s0: Point, s1: Point, s2: Point, d0: Point, d1: Point, d2: Point) {
  const determinant = (s1.x - s0.x) * (s2.y - s0.y) - (s2.x - s0.x) * (s1.y - s0.y)
  if (Math.abs(determinant) < .001) return
  const a = ((d1.x - d0.x) * (s2.y - s0.y) - (d2.x - d0.x) * (s1.y - s0.y)) / determinant
  const b = ((d1.y - d0.y) * (s2.y - s0.y) - (d2.y - d0.y) * (s1.y - s0.y)) / determinant
  const c = ((d2.x - d0.x) * (s1.x - s0.x) - (d1.x - d0.x) * (s2.x - s0.x)) / determinant
  const d = ((d2.y - d0.y) * (s1.x - s0.x) - (d1.y - d0.y) * (s2.x - s0.x)) / determinant
  const e = d0.x - a * s0.x - c * s0.y
  const f = d0.y - b * s0.x - d * s0.y
  const center = { x: (d0.x + d1.x + d2.x) / 3, y: (d0.y + d1.y + d2.y) / 3 }
  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.beginPath()
  for (const [i, p] of [d0, d1, d2].entries()) {
    const stretch = 1 + .7 / Math.max(1, distance(p, center))
    const x = center.x + (p.x - center.x) * stretch
    const y = center.y + (p.y - center.y) * stretch
    if (i === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.closePath()
  ctx.clip()
  ctx.transform(a, b, c, d, e, f)
  const sx = clamp(Math.floor(Math.min(s0.x, s1.x, s2.x)) - 1, 0, width - 1)
  const sy = clamp(Math.floor(Math.min(s0.y, s1.y, s2.y)) - 1, 0, height - 1)
  const ex = clamp(Math.ceil(Math.max(s0.x, s1.x, s2.x)) + 1, sx + 1, width)
  const ey = clamp(Math.ceil(Math.max(s0.y, s1.y, s2.y)) + 1, sy + 1, height)
  ctx.drawImage(faceCanvas, sx, sy, ex - sx, ey - sy, sx, sy, ex - sx, ey - sy)
  ctx.restore()
}
function drawFace(active: Grip) {
  if (!landmarks || !video.videoWidth) return
  const polygon = ovalPoints()
  if (polygon.length !== OVAL.length) return
  const anchor = gripAnchor(active)
  faceCtx.clearRect(0, 0, width, height)
  drawVideo(faceCtx)
  if (active.texture && landmarks[1]) {
    faceCtx.clearRect(0, 0, width, height)
    faceCtx.drawImage(active.texture.canvas, landmarks[1].x - active.texture.nose.x, landmarks[1].y - active.texture.nose.y, width, height)
  }
  faceCtx.save()
  faceCtx.globalCompositeOperation = 'destination-in'
  faceCtx.fillStyle = '#fff'
  facePath(faceCtx, polygon)
  faceCtx.filter = 'blur(3px)'
  faceCtx.fill()
  faceCtx.filter = 'none'
  // Show the clean snapshot only around the grip; the live face stays visible elsewhere.
  const radius = deformationRadius()
  const fade = faceCtx.createRadialGradient(anchor.x, anchor.y, radius * .48, anchor.x, anchor.y, radius * 1.6)
  fade.addColorStop(0, '#fff')
  fade.addColorStop(1, 'rgba(255,255,255,0)')
  faceCtx.fillStyle = fade
  faceCtx.fillRect(0, 0, width, height)
  faceCtx.restore()

  const minX = clamp(Math.floor(Math.min(...polygon.map(p => p.x)) - 3), 0, width)
  const maxX = clamp(Math.ceil(Math.max(...polygon.map(p => p.x)) + 3), 0, width)
  const minY = clamp(Math.floor(Math.min(...polygon.map(p => p.y)) - 3), 0, height)
  const maxY = clamp(Math.ceil(Math.max(...polygon.map(p => p.y)) + 3), 0, height)
  if (maxX - minX < 20 || maxY - minY < 20) return
  const columns = clamp(Math.ceil((maxX - minX) / 22), 12, 28)
  const rows = clamp(Math.ceil((maxY - minY) / 22), 16, 34)
  const faceWidth = maxX - minX, faceHeight = maxY - minY
  const source: Point[][] = [], destination: Point[][] = []
  for (let y = 0; y <= rows; y++) {
    const sourceRow: Point[] = [], destinationRow: Point[] = []
    for (let x = 0; x <= columns; x++) {
      const p = { x: minX + faceWidth * x / columns, y: minY + faceHeight * y / rows }
      sourceRow.push(p)
      destinationRow.push(warpPoint(p, anchor, active.offset, radius))
    }
    source.push(sourceRow)
    destination.push(destinationRow)
  }
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    drawTriangle(source[y][x], source[y][x + 1], source[y + 1][x], destination[y][x], destination[y][x + 1], destination[y + 1][x])
    drawTriangle(source[y][x + 1], source[y + 1][x + 1], source[y + 1][x], destination[y][x + 1], destination[y + 1][x + 1], destination[y + 1][x])
  }
  if (active.held) {
    const tip = { x: anchor.x + active.offset.x, y: anchor.y + active.offset.y }
    ctx.save()
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.strokeStyle = 'rgba(255,255,255,.82)'
    ctx.lineWidth = 1.5
    ctx.shadowColor = 'rgba(255,255,255,.75)'
    ctx.shadowBlur = 14
    ctx.beginPath()
    ctx.arc(tip.x, tip.y, 9, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  }
}
function stepGrip(dt: number) {
  if (!grip) return
  const stiffness = grip.held ? 160 : 135
  const damping = grip.held ? 23 : 15
  for (const axis of ['x', 'y'] as const) {
    grip.velocity[axis] += ((grip.target[axis] - grip.offset[axis]) * stiffness - grip.velocity[axis] * damping) * dt
    grip.offset[axis] += grip.velocity[axis] * dt
  }
  if (!grip.held && Math.hypot(grip.offset.x, grip.offset.y) < .6 && Math.hypot(grip.velocity.x, grip.velocity.y) < 5) {
    grip = null
    setStatus('준비 완료 · 얼굴 위에서 Pinch 해 보세요')
  }
}
function frame(now: number) {
  requestAnimationFrame(frame)
  if (document.hidden || now - lastFrame < 1000 / (grip ? 30 : 24) - 2) return
  const dt = clamp((now - lastFrame) / 1000, 0, .04)
  lastFrame = now
  if (running && video.videoWidth) {
    try { if (worker) queueWorkerFrame(now); else processMainVision(now) }
    catch (error) { console.error('Vision processing failed:', error); faceModel = null; handModel = null; setStatus('추적 오류 · 마우스나 터치로 시도해 주세요', true) }
    captureCleanFace(now)
  }
  if (handGrip && now - lastHandAt > 300) { releaseGrip(); handGrip = false; pinchClosed = false }
  if (grip && now - lastFaceAt > 500) releaseGrip()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  stepGrip(dt)
  if (grip && running && now - lastFaceAt < 700) drawFace(grip)
}
async function startCamera() {
  if (loading || running) return
  if (!navigator.mediaDevices?.getUserMedia) { setStatus('이 브라우저에서는 카메라를 사용할 수 없어요', true); return }
  loading = true
  startButton.disabled = true
  startButton.textContent = '준비 중…'
  setStatus('카메라 연결 중')
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } })
    video.srcObject = stream
    await video.play()
    running = true
    app.classList.add('camera-running')
    setStatus('얼굴·손 추적 모델 준비 중')
    try { await startVision(); setStatus('준비 완료 · 얼굴 위에서 Pinch 해 보세요') }
    catch (error) { console.error('Vision startup failed:', error); setStatus('얼굴·손 추적을 시작하지 못했어요 · 마우스나 터치로 시도해 주세요', true) }
  } catch (error) {
    console.error('Camera startup failed:', error)
    setStatus(error instanceof DOMException && error.name === 'NotAllowedError' ? '카메라 권한을 허용해 주세요' : '카메라를 시작하지 못했어요', true)
    stream?.getTracks().forEach(track => track.stop())
    stream = null
    video.srcObject = null
    startButton.disabled = false
    startButton.textContent = '다시 시도'
  } finally { loading = false }
}
function pointerPoint(event: PointerEvent): Point {
  const rect = app.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}
app.addEventListener('pointerdown', event => {
  if (!running || (event.target as HTMLElement).closest('button, a') || pointerId !== null) return
  if (beginGrip(pointerPoint(event))) {
    pointerId = event.pointerId
    handGrip = false
    app.setPointerCapture(event.pointerId)
  }
})
app.addEventListener('pointermove', event => { if (pointerId === event.pointerId) moveGrip(pointerPoint(event)) })
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) app.addEventListener(name, event => {
  if (pointerId === event.pointerId) { pointerId = null; releaseGrip() }
})
startButton.addEventListener('click', startCamera)
window.addEventListener('pagehide', () => { stream?.getTracks().forEach(track => track.stop()); worker?.terminate() })
document.addEventListener('visibilitychange', () => {
  if (!stream) return
  for (const track of stream.getVideoTracks()) track.enabled = !document.hidden
  if (document.hidden) { video.pause(); releaseGrip() }
  else if (running) void video.play().catch(error => setStatus(`카메라를 다시 시작하지 못했어요: ${String(error)}`, true))
})
resize()
requestAnimationFrame(frame)
