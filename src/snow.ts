import type { FaceLandmarker, HandLandmarker, ImageSegmenter, NormalizedLandmark } from '@mediapipe/tasks-vision'

type Point = { x: number; y: number }
type Cloud = { x: number; y: number; size: number; phase: number; activeUntil: number; lastTouch: number; emission: number }
type Flake = { x: number; y: number; vx: number; vy: number; radius: number; life: number; seed: number }
type PersonMask = { data: Float32Array; width: number; height: number }
type VisionResult = { type: 'result'; tip?: Point | null; mouth?: Point | null; mouthOpen?: boolean; mask?: PersonMask }

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main class="app-shell" aria-label="Snow 카메라 예제">
    <div class="stage" id="stage">
      <nav class="example-nav" aria-label="카메라 예제"><a class="example-link" href="./rubber.html">고무 인간 <span aria-hidden="true">↗</span></a><a class="example-link" href="./minecraft.html">MineCraft <span aria-hidden="true">↗</span></a><a class="example-link" href="./clock.html">Face Clock <span aria-hidden="true">↗</span></a><a class="example-link" href="./face.html">FACE <span aria-hidden="true">↗</span></a><a class="example-link" href="./donut.html">Donut Drop <span aria-hidden="true">↗</span></a><a class="example-link" href="./silhouette.html">실루엣</a></nav>
      <video id="camera" autoplay muted playsinline aria-hidden="true"></video>
      <div class="placeholder" id="placeholder"></div>
      <canvas id="scene" aria-label="눈과 구름 애니메이션"></canvas>
      <div class="controls">
        <button id="reset" class="button-secondary" type="button" aria-label="눈과 입김 초기화">↺</button>
        <button id="start" class="button-primary" type="button">카메라 시작</button>
      </div>
      <div class="screen-status" role="status" aria-live="polite"><span class="status-dot" id="status-dot"></span><span id="status-text">카메라를 시작해 주세요</span></div>
      <span id="stage-hint" class="sr-only">구름을 눌러 눈을 미리 볼 수 있어요</span>
    </div>
  </main>
`

const stage = document.querySelector<HTMLDivElement>('#stage')!
const appShell = document.querySelector<HTMLElement>('.app-shell')!
const canvas = document.querySelector<HTMLCanvasElement>('#scene')!
const ctx = canvas.getContext('2d')!
const video = document.querySelector<HTMLVideoElement>('#camera')!
const startButton = document.querySelector<HTMLButtonElement>('#start')!
const resetButton = document.querySelector<HTMLButtonElement>('#reset')!
const statusText = document.querySelector<HTMLElement>('#status-text')!
const statusDot = document.querySelector<HTMLElement>('#status-dot')!
const statusBox = document.querySelector<HTMLElement>('.screen-status')!
const stageHint = document.querySelector<HTMLElement>('#stage-hint')!
const placeholder = document.querySelector<HTMLElement>('#placeholder')!
const fogMask = document.createElement('canvas')
const fogCtx = fogMask.getContext('2d')!
const fogLayer = document.createElement('canvas')
const fogLayerCtx = fogLayer.getContext('2d')!
const captureCanvas = document.createElement('canvas')
const captureCtx = captureCanvas.getContext('2d', { alpha: false })!

let width = 1, height = 1
let stream: MediaStream | null = null
let handModel: HandLandmarker | null = null
let faceModel: FaceLandmarker | null = null
let segmentModel: ImageSegmenter | null = null
let visionWorker: Worker | null = null
let visionBusy = false
let lastCaptureAt = 0
let personMask: PersonMask | null = null
let indexPoint: Point | null = null
let lastIndexPoint: Point | null = null
let mouthPoint: Point | null = null
let mouthOpen = false
let lastFrame = performance.now(), lastVideoTime = -1
let frameInterval = 1000 / 45
let lastHandAt = 0, lastFaceAt = 0, lastSegmentAt = 0, lastFogAt = 0
let fogStrength = 0, pointerDrawing = false, pointerPrevious: Point | null = null
let running = false, loading = false
const flakes: Flake[] = []
let nextFlakeSlot = 0
const clouds: Cloud[] = [
  { x: .15, y: .20, size: .90, phase: .2, activeUntil: 0, lastTouch: 0, emission: 0 },
  { x: .38, y: .14, size: .72, phase: 1.7, activeUntil: 0, lastTouch: 0, emission: 0 },
  { x: .63, y: .24, size: 1.06, phase: 3.1, activeUntil: 0, lastTouch: 0, emission: 0 },
  { x: .85, y: .13, size: .78, phase: 5.4, activeUntil: 0, lastTouch: 0, emission: 0 },
]
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const random = (min: number, max: number) => min + Math.random() * (max - min)
const STAR_CELL = 96
const STAR_RADIUS = 5.8
const FOG_VISIBLE_THRESHOLD = .02
function buildStarSprite() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = STAR_CELL
  const sprite = canvas.getContext('2d')!
  const radius = STAR_RADIUS * 2
  sprite.translate(STAR_CELL / 2, STAR_CELL / 2)
  sprite.fillStyle = '#fff'
  sprite.shadowColor = 'rgba(185,226,255,.9)'
  sprite.shadowBlur = radius * 5
  sprite.beginPath()
  for (let point = 0; point < 10; point++) {
    const theta = -Math.PI / 2 + point * Math.PI / 5
    const r = point % 2 === 0 ? radius : radius * .43
    if (point === 0) sprite.moveTo(Math.cos(theta) * r, Math.sin(theta) * r)
    else sprite.lineTo(Math.cos(theta) * r, Math.sin(theta) * r)
  }
  sprite.closePath()
  sprite.fill()
  return canvas
}
const starSprite = buildStarSprite()

function setStatus(message: string, active = false, error = false) {
  statusText.textContent = message
  statusDot.classList.toggle('active', active)
  statusBox.classList.toggle('error', error)
}
function resize() {
  const rect = stage.getBoundingClientRect()
  width = Math.max(1, Math.round(rect.width))
  height = Math.max(1, Math.round(rect.height))
  const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4_000_000 / (width * height)))
  frameInterval = (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4) || width * height > 2_000_000 ? 1000 / 30 : 1000 / 45
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  fogMask.width = width
  fogMask.height = height
  fogLayer.width = Math.max(1, Math.round(width * .36))
  fogLayer.height = Math.max(1, Math.round(height * .36))
  fogStrength = 0
}
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(stage)
else window.addEventListener('resize', resize)

function cameraGeometry() {
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight)
  return { scale, left: (width - video.videoWidth * scale) / 2, top: (height - video.videoHeight * scale) / 2 }
}
function modelPoint(point: Pick<NormalizedLandmark, 'x' | 'y'>): Point {
  const g = cameraGeometry()
  return { x: width - (point.x * video.videoWidth * g.scale + g.left), y: point.y * video.videoHeight * g.scale + g.top }
}
function maskAt(x: number, y: number): number {
  if (!personMask || !video.videoWidth) return 0
  const { scale, left, top } = cameraGeometry()
  const sourceX = (width - x - left) / scale, sourceY = (y - top) / scale
  if (sourceX < 0 || sourceY < 0 || sourceX >= video.videoWidth || sourceY >= video.videoHeight) return 0
  const mx = clamp(Math.floor(sourceX / video.videoWidth * personMask.width), 0, personMask.width - 1)
  const my = clamp(Math.floor(sourceY / video.videoHeight * personMask.height), 0, personMask.height - 1)
  return personMask.data[my * personMask.width + mx] || 0
}
function cloudPosition(cloud: Cloud, now: number): Point {
  const margin = Math.min(68, width * .1)
  return { x: clamp(cloud.x * width + Math.sin(now * .00028 + cloud.phase) * 23, margin, width - margin), y: cloud.y * height + Math.sin(now * .0008 + cloud.phase) * 8 }
}
function cloudRadius(cloud: Cloud) { return clamp(width * .11, 55, 100) * cloud.size }
function touchCloud(point: Point, now: number) {
  for (const cloud of clouds) {
    const pos = cloudPosition(cloud, now), r = cloudRadius(cloud)
    if (Math.abs(point.x - pos.x) < r * 1.25 && Math.abs(point.y - pos.y) < r * .7 && now - cloud.lastTouch > 650) {
      cloud.activeUntil = now + 12000
      cloud.lastTouch = now
      stageHint.textContent = '눈이 내려요 · 입을 벌려 입김을 만들어 보세요'
      if (!running) setStatus('카메라를 켜면 몸과 손가락도 인식해요')
      break
    }
  }
}
function drawCloud(cloud: Cloud, now: number) {
  const { x, y } = cloudPosition(cloud, now), r = cloudRadius(cloud), active = cloud.activeUntil > now
  ctx.save()
  ctx.globalAlpha = active ? .78 : .56
  ctx.translate(x, y)
  ctx.shadowColor = active ? 'rgba(124,177,221,.55)' : 'rgba(24,49,84,.22)'
  ctx.shadowBlur = active ? 29 : 16
  ctx.shadowOffsetY = 8
  const gradient = ctx.createLinearGradient(0, -r, 0, r)
  gradient.addColorStop(0, '#fff')
  gradient.addColorStop(1, active ? '#d9ecfb' : '#d5e0ed')
  ctx.fillStyle = gradient
  ctx.beginPath()
  ctx.ellipse(-r * .50, r * .14, r * .47, r * .30, 0, 0, Math.PI * 2)
  ctx.ellipse(-r * .15, -r * .10, r * .44, r * .43, 0, 0, Math.PI * 2)
  ctx.ellipse(r * .23, -r * .23, r * .42, r * .46, 0, 0, Math.PI * 2)
  ctx.ellipse(r * .57, r * .13, r * .41, r * .29, 0, 0, Math.PI * 2)
  if (typeof ctx.roundRect === 'function') ctx.roundRect(-r * .80, -r * .04, r * 1.6, r * .47, r * .23)
  else ctx.rect(-r * .80, -r * .04, r * 1.6, r * .47)
  ctx.fill()
  ctx.shadowColor = 'transparent'
  ctx.strokeStyle = active ? 'rgba(147,194,229,.65)' : 'rgba(255,255,255,.72)'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(-r * .43, r * .22)
  ctx.quadraticCurveTo(0, r * .36, r * .43, r * .22)
  ctx.stroke()
  if (active) { ctx.fillStyle = '#fff'; ctx.font = `${Math.max(14, r * .32)}px Georgia`; ctx.fillText('✦', r * .72, -r * .44) }
  ctx.restore()
}
function spawnFlake(cloud: Cloud, now: number) {
  const { x, y } = cloudPosition(cloud, now), r = cloudRadius(cloud)
  const flake = { x: x + random(-r * .7, r * .7), y: y + r * .35, vx: random(-15, 15), vy: random(5, 26), radius: random(2.6, 5.8), life: 0, seed: random(0, Math.PI * 2) }
  if (flakes.length < 760) flakes.push(flake)
  else { flakes[nextFlakeSlot] = flake; nextFlakeSlot = (nextFlakeSlot + 1) % 760 }
}
function updateFlakes(dt: number, now: number) {
  for (const cloud of clouds) {
    if (cloud.activeUntil <= now) { cloud.emission = 0; continue }
    cloud.emission += dt * 80
    const count = Math.floor(cloud.emission)
    cloud.emission -= count
    for (let i = 0; i < count; i++) spawnFlake(cloud, now)
  }
  for (let i = flakes.length - 1; i >= 0; i--) {
    const f = flakes[i]
    f.life += dt
    f.vy += 155 * dt
    f.vx += (Math.sin(now * .0013 + f.seed) * 22 - f.vx * .18) * dt
    f.vx *= Math.exp(-.12 * dt)
    f.vy *= Math.exp(-.09 * dt)
    const previousX = f.x, previousY = f.y
    f.x += f.vx * dt
    f.y += f.vy * dt
    if (maskAt(f.x, f.y) > .48) {
      if (maskAt(previousX, previousY) <= .48) {
        let outside = 0, inside = 1
        for (let search = 0; search < 7; search++) {
          const middle = (outside + inside) / 2
          if (maskAt(previousX + (f.x - previousX) * middle, previousY + (f.y - previousY) * middle) > .48) inside = middle
          else outside = middle
        }
        f.x = previousX + (f.x - previousX) * outside
        f.y = previousY + (f.y - previousY) * outside
      }
      const s = Math.max(3, f.radius * 2)
      const gx = maskAt(f.x + s, f.y) - maskAt(f.x - s, f.y)
      const gy = maskAt(f.x, f.y + s) - maskAt(f.x, f.y - s)
      const length = Math.hypot(gx, gy)
      const nx = length > .06 ? -gx / length : 0, ny = length > .06 ? -gy / length : -1
      for (let step = 0; step < 8 && maskAt(f.x, f.y) > .48; step++) { f.x += nx * Math.max(1.5, f.radius); f.y += ny * Math.max(1.5, f.radius) }
      const tx = -ny, ty = nx
      const vn = f.vx * nx + f.vy * ny
      let vt = (f.vx * tx + f.vy * ty) * .77
      if (Math.abs(vt) < 18 && 155 * Math.abs(ty) < 48) vt = 0
      f.vx = tx * vt + nx * Math.max(0, -vn * .08)
      f.vy = ty * vt + ny * Math.max(0, -vn * .08)
    }
    if (f.y > height + 12 || f.x < -30 || f.x > width + 30 || f.life > 22) { flakes[i] = flakes[flakes.length - 1]; flakes.pop() }
  }
}
function drawFlakes(now: number) {
  for (const f of flakes) {
    ctx.save()
    ctx.globalAlpha = clamp((height - f.y) / 80, 0, 1) * .88 + .12
    const x = f.x + Math.sin(now * .0018 + f.seed) * 1.4
    const size = STAR_CELL / 2 * f.radius / STAR_RADIUS
    ctx.translate(x, f.y)
    ctx.rotate(now * .00035 + f.seed)
    ctx.drawImage(starSprite, -size / 2, -size / 2, size, size)
    ctx.restore()
  }
}
function paintFog(point: Point) {
  const r = clamp(width * .10, 35, 78)
  const gradient = fogCtx.createRadialGradient(point.x, point.y, 4, point.x, point.y, r)
  gradient.addColorStop(0, 'rgba(255,255,255,.31)')
  gradient.addColorStop(.45, 'rgba(255,255,255,.15)')
  gradient.addColorStop(1, 'rgba(255,255,255,0)')
  fogCtx.globalCompositeOperation = 'source-over'
  fogCtx.fillStyle = gradient
  fogCtx.beginPath()
  fogCtx.arc(point.x, point.y, r, 0, Math.PI * 2)
  fogCtx.fill()
  fogStrength = Math.min(1, fogStrength + .08)
}
function eraseFog(from: Point, to: Point) {
  fogCtx.save()
  fogCtx.globalCompositeOperation = 'destination-out'
  fogCtx.strokeStyle = 'rgba(0,0,0,.86)'
  fogCtx.lineWidth = clamp(width * .035, 18, 34)
  fogCtx.lineCap = 'round'
  fogCtx.lineJoin = 'round'
  fogCtx.beginPath()
  fogCtx.moveTo(from.x, from.y)
  fogCtx.lineTo(to.x, to.y)
  fogCtx.stroke()
  fogCtx.restore()
}
function drawVideo(target: CanvasRenderingContext2D) {
  if (!video.videoWidth) return
  const { scale, left, top } = cameraGeometry()
  target.save()
  target.translate(width, 0)
  target.scale(-1, 1)
  target.drawImage(video, left, top, video.videoWidth * scale, video.videoHeight * scale)
  target.restore()
}
function renderFog(dt: number) {
  if (fogStrength < FOG_VISIBLE_THRESHOLD) {
    if (fogStrength > 0) fogCtx.clearRect(0, 0, width, height)
    fogStrength = 0
    return
  }
  fogCtx.save()
  fogCtx.globalCompositeOperation = 'destination-out'
  fogCtx.fillStyle = `rgba(0,0,0,${clamp(dt * .11, 0, .05)})`
  fogCtx.fillRect(0, 0, width, height)
  fogCtx.restore()
  fogStrength *= Math.exp(-.11 * dt)
  if (video.videoWidth) {
    fogLayerCtx.clearRect(0, 0, fogLayer.width, fogLayer.height)
    fogLayerCtx.save()
    fogLayerCtx.scale(fogLayer.width / width, fogLayer.height / height)
    fogLayerCtx.filter = 'blur(4px)'
    drawVideo(fogLayerCtx)
    fogLayerCtx.restore()
    fogLayerCtx.globalCompositeOperation = 'destination-in'
    fogLayerCtx.drawImage(fogMask, 0, 0, fogLayer.width, fogLayer.height)
    fogLayerCtx.globalCompositeOperation = 'source-over'
    ctx.drawImage(fogLayer, 0, 0, width, height)
  }
  ctx.save()
  ctx.globalAlpha = .6
  ctx.drawImage(fogMask, 0, 0)
  ctx.restore()
}
function updateTip(point: Point | null, now: number) {
  indexPoint = point
  if (point) {
    touchCloud(point, now)
    if (lastIndexPoint && fogStrength > FOG_VISIBLE_THRESHOLD && Math.hypot(point.x - lastIndexPoint.x, point.y - lastIndexPoint.y) < 85) eraseFog(lastIndexPoint, point)
  }
  lastIndexPoint = point
}
function workerFailed(error: unknown) {
  if (!visionWorker) return
  console.warn('Vision worker unavailable; using main thread fallback:', error)
  visionWorker?.terminate()
  visionWorker = null
  visionBusy = false
  void startMainVision().then(() => setStatus('준비 완료 · 검지로 구름을 찔러보세요', true)).catch(cause => {
    console.error('Vision fallback failed:', cause)
    setStatus('인식 모델을 시작하지 못했어요', true, true)
  })
}
function onWorkerMessage(event: MessageEvent<VisionResult | { type: 'error'; message: string }>) {
  visionBusy = false
  const result = event.data
  if (result.type === 'error') { workerFailed(result.message); return }
  if (result.tip !== undefined) updateTip(result.tip ? modelPoint(result.tip) : null, performance.now())
  if (result.mouthOpen !== undefined) mouthOpen = result.mouthOpen
  if (result.mouth !== undefined) mouthPoint = result.mouth ? modelPoint(result.mouth) : null
  if (result.mask) personMask = result.mask
}
async function startWorkerVision(): Promise<boolean> {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return false
  let worker: Worker | null = null
  try {
    worker = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module' })
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Vision worker timed out')), 15000)
      worker!.onmessage = event => {
        if (event.data?.type !== 'ready' && event.data?.type !== 'error') return
        window.clearTimeout(timeout)
        if (event.data.type === 'ready') resolve()
        else reject(new Error(event.data.message))
      }
      worker!.onerror = event => { window.clearTimeout(timeout); reject(event) }
      worker!.postMessage({ type: 'init' })
    })
    visionWorker = worker
    worker.onmessage = onWorkerMessage
    worker.onerror = event => workerFailed(event.message)
    return true
  } catch (error) {
    console.warn('Vision worker setup failed:', error)
    worker?.terminate()
    return false
  }
}
async function startMainVision() {
  const { FilesetResolver, HandLandmarker, FaceLandmarker, ImageSegmenter } = await import('@mediapipe/tasks-vision')
  const vision = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}wasm`)
  const base = `${import.meta.env.BASE_URL}models/`
  handModel = await HandLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: `${base}hand_landmarker.task`, delegate: 'CPU' }, runningMode: 'VIDEO', numHands: 1 })
  faceModel = await FaceLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: `${base}face_landmarker.task`, delegate: 'CPU' }, runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true })
  segmentModel = await ImageSegmenter.createFromOptions(vision, { baseOptions: { modelAssetPath: `${base}selfie_segmenter.tflite`, delegate: 'CPU' }, runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false })
}
async function startVision() {
  if (await startWorkerVision()) return
  await startMainVision()
}
function queueWorkerFrame(now: number) {
  const snowing = clouds.some(cloud => cloud.activeUntil > now)
  const particles = flakes.length > 0
  if (!visionWorker || visionBusy || !video.videoWidth || now - lastCaptureAt < (snowing || particles ? 90 : 130) || video.currentTime === lastVideoTime) return
  lastCaptureAt = now
  lastVideoTime = video.currentTime
  const worker = visionWorker
  const scale = Math.min(1, 640 / video.videoWidth, 480 / video.videoHeight)
  const inputWidth = Math.max(1, Math.round(video.videoWidth * scale))
  const inputHeight = Math.max(1, Math.round(video.videoHeight * scale))
  if (captureCanvas.width !== inputWidth || captureCanvas.height !== inputHeight) { captureCanvas.width = inputWidth; captureCanvas.height = inputHeight }
  captureCtx.drawImage(video, 0, 0, inputWidth, inputHeight)
  visionBusy = true
  void createImageBitmap(captureCanvas).then(bitmap => {
    if (worker !== visionWorker) { bitmap.close(); visionBusy = false; return }
    try { worker.postMessage({ type: 'frame', bitmap, timestamp: now, snowing, particles }, [bitmap]) }
    catch (error) { bitmap.close(); workerFailed(error) }
  }).catch(workerFailed)
}
function processVision(now: number) {
  if (visionWorker) { queueWorkerFrame(now); return }
  if (!running || !video.videoWidth || video.currentTime === lastVideoTime) return
  lastVideoTime = video.currentTime
  if (handModel && now - lastHandAt > 110) {
    lastHandAt = now
    const tip = handModel.detectForVideo(video, now).landmarks[0]?.[8]
    updateTip(tip ? modelPoint(tip) : null, now)
  }
  else if (faceModel && clouds.some(cloud => cloud.activeUntil > now) && now - lastFaceAt > 150) {
    lastFaceAt = now
    const result = faceModel.detectForVideo(video, now)
    mouthOpen = (result.faceBlendshapes[0]?.categories.find(c => c.categoryName === 'jawOpen')?.score || 0) > .24
    const lm = result.faceLandmarks[0]
    mouthPoint = lm?.[13] && lm?.[14] ? modelPoint({ ...lm[13], x: (lm[13].x + lm[14].x) / 2, y: (lm[13].y + lm[14].y) / 2 }) : null
  }
  else if (segmentModel && flakes.length > 0 && now - lastSegmentAt > 190) {
    lastSegmentAt = now
    segmentModel.segmentForVideo(video, now, result => {
      const masks = result.confidenceMasks
      const mask = masks?.[masks.length - 1]
      if (mask) personMask = { data: new Float32Array(mask.getAsFloat32Array()), width: mask.width, height: mask.height }
    })
  }
}
function frame(now: number) {
  const active = clouds.some(cloud => cloud.activeUntil > now) || flakes.length > 0 || fogStrength > FOG_VISIBLE_THRESHOLD || indexPoint !== null
  const interval = active ? frameInterval : 1000 / 24
  if (document.hidden || now - lastFrame < interval - 2) { requestAnimationFrame(frame); return }
  const dt = clamp((now - lastFrame) / 1000, 0, .05)
  lastFrame = now
  try { processVision(now) } catch (error) {
    console.error('Vision processing failed:', error)
    handModel = faceModel = segmentModel = null
    setStatus('인식 모델 오류 · 카메라 영상은 계속 사용할 수 있어요', true, true)
  }
  ctx.clearRect(0, 0, width, height)
  if (clouds.some(c => c.activeUntil > now) && mouthOpen && mouthPoint && now - lastFogAt > 110) { lastFogAt = now; paintFog(mouthPoint) }
  renderFog(dt)
  updateFlakes(dt, now)
  for (const cloud of clouds) drawCloud(cloud, now)
  drawFlakes(now)
  if (indexPoint && running) {
    ctx.save()
    ctx.strokeStyle = '#fff'
    ctx.lineWidth = 1.5
    ctx.shadowColor = '#6cb9e7'
    ctx.shadowBlur = 12
    ctx.beginPath()
    ctx.arc(indexPoint.x, indexPoint.y, 12, 0, Math.PI * 2)
    ctx.stroke()
    ctx.beginPath()
    ctx.arc(indexPoint.x, indexPoint.y, 2.5, 0, Math.PI * 2)
    ctx.fillStyle = '#fff'
    ctx.fill()
    ctx.restore()
  }
  requestAnimationFrame(frame)
}
async function startCamera() {
  if (loading || running) return
  if (!navigator.mediaDevices?.getUserMedia) { setStatus('카메라를 사용할 수 없는 브라우저입니다', false, true); return }
  loading = true
  startButton.disabled = true
  startButton.innerHTML = '<span>✦</span> 준비 중...'
  setStatus('카메라를 연결하고 있어요')
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } })
    video.srcObject = stream
    await video.play()
    placeholder.classList.add('hidden')
    appShell.classList.add('camera-running')
    running = true
    setStatus('사람 · 손가락 · 얼굴 인식 모델 준비 중', true)
    await startVision()
    setStatus('준비 완료 · 검지로 구름을 찔러보세요', true)
    stageHint.textContent = '검지로 구름을 찌르고, 입을 벌려 입김을 만들어 보세요'
    startButton.innerHTML = '<span>✓</span> 카메라 실행 중'
  } catch (error) {
    console.error('Camera/model startup failed:', error)
    setStatus(error instanceof DOMException && error.name === 'NotAllowedError' ? '카메라 권한을 허용해 주세요' : '카메라 또는 인식 모델을 시작하지 못했어요', false, true)
    stream?.getTracks().forEach(track => track.stop())
    visionWorker?.terminate()
    visionWorker = null
    stream = null
    running = false
    video.srcObject = null
    placeholder.classList.remove('hidden')
    appShell.classList.remove('camera-running')
    startButton.disabled = false
    startButton.innerHTML = '<span>✦</span> 다시 시도'
  } finally { loading = false }
}
function clearScene() {
  flakes.length = 0
  clouds.forEach(cloud => { cloud.activeUntil = 0; cloud.emission = 0 })
  fogCtx.clearRect(0, 0, width, height)
  fogStrength = 0
  stageHint.textContent = running ? '검지로 구름을 찔러 눈을 내려보세요' : '구름을 눌러 눈을 미리 볼 수 있어요'
}
function pointerPoint(event: PointerEvent): Point {
  const r = stage.getBoundingClientRect()
  return { x: event.clientX - r.left, y: event.clientY - r.top }
}
stage.addEventListener('pointerdown', event => {
  if ((event.target as Element).closest('.controls, a')) return
  const point = pointerPoint(event)
  touchCloud(point, performance.now())
  pointerDrawing = true
  pointerPrevious = point
  stage.setPointerCapture(event.pointerId)
})
stage.addEventListener('pointermove', event => {
  if (!pointerDrawing || !pointerPrevious) return
  const point = pointerPoint(event)
  if (fogStrength > FOG_VISIBLE_THRESHOLD) eraseFog(pointerPrevious, point)
  pointerPrevious = point
})
for (const name of ['pointerup', 'pointercancel'] as const) stage.addEventListener(name, () => { pointerDrawing = false; pointerPrevious = null })
startButton.addEventListener('click', startCamera)
resetButton.addEventListener('click', clearScene)
window.addEventListener('pagehide', () => {
  stream?.getTracks().forEach(track => track.stop())
  visionWorker?.terminate()
})
document.addEventListener('visibilitychange', () => {
  if (!stream) return
  for (const track of stream.getVideoTracks()) track.enabled = !document.hidden
  if (document.hidden) video.pause()
  else if (running) void video.play().catch(error => setStatus(`카메라를 다시 시작하지 못했어요: ${String(error)}`, true, true))
})
resize()
requestAnimationFrame(frame)
