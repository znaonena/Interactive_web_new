import './donut.css'
import type { HandLandmarker, ImageSegmenter } from '@mediapipe/tasks-vision'
import { BITE_SECTORS, DONUT_INNER, DONUT_OUTER, FLAVORS, makeDonutSprite, makeEatenSprite } from './donut-art'

type Point = { x: number; y: number }
type PersonMask = { data: Float32Array; width: number; height: number; at: number }
type Waist = Point & { width: number; angle: number; at: number }
type VisionResult = { type: 'result'; fingers?: Point[]; mask?: Omit<PersonMask, 'at'> }
type Donut = { id: number; flavor: number; mode: 'falling' | 'waist'; x: number; y: number; radius: number; flat: number; angle: number; velocity: number; phase: number; bites: Float32Array; surface: HTMLCanvasElement; lastBiteAt: number }
type Crumb = Point & { vx: number; vy: number; life: number; color: string }

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const random = (min: number, max: number) => min + Math.random() * (max - min)
const sprites = FLAVORS.map((_, index) => makeDonutSprite(index))

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main class="donut-app" id="donut-app" aria-label="도넛 드롭 카메라 예제">
    <video class="donut-video" id="donut-video" autoplay muted playsinline aria-hidden="true"></video>
    <div class="donut-shade" aria-hidden="true"></div>
    <canvas class="donut-canvas" id="donut-canvas" aria-label="떨어지는 도넛과 모은 도넛"></canvas>
    <header class="donut-header">
      <nav class="donut-nav" aria-label="카메라 예제"><a href="./snow.html">Snow</a><a href="./rubber.html">고무 인간</a><a href="./minecraft.html">MineCraft</a><a href="./clock.html">Face Clock</a><a href="./face.html">FACE</a><a href="./silhouette.html">실루엣</a></nav>
      <div class="donut-title"><span>INTERACTIVE CAMERA / 06</span><h1>DONUT DROP</h1></div>
    </header>
    <section class="donut-intro" id="donut-intro"><div class="donut-intro-card">
      <span class="donut-eyebrow">CATCH · WEAR · CRUMBLE</span>
      <h2>도넛이 내려옵니다.</h2>
      <p>몸을 도넛 가운데에 맞춰 허리에 걸어 보세요. 허리에 걸린 도넛만 손으로 뜯을 수 있고, 다 없앤 도넛은 오른쪽에 쌓입니다.</p>
      <button id="donut-start" type="button">카메라 시작 <span aria-hidden="true">↗</span></button>
      <small>카메라 영상과 사람·손 인식은 이 기기에서 처리됩니다.</small>
    </div></section>
    <div class="donut-find" id="donut-find" aria-hidden="true">몸이 화면에 보이도록 서 주세요</div>
    <footer class="donut-footer"><div class="donut-hint">도넛 가운데로 몸 통과하기 · 허리에 걸린 도넛을 손으로 만지기 <span>허리에 걸린 뒤에는 마우스나 터치도 가능</span></div><div class="donut-status" id="donut-status" role="status" aria-live="polite">카메라를 시작해 주세요</div></footer>
  </main>
`

const app = document.querySelector<HTMLElement>('#donut-app')!
const video = document.querySelector<HTMLVideoElement>('#donut-video')!
const canvas = document.querySelector<HTMLCanvasElement>('#donut-canvas')!
const ctx = canvas.getContext('2d')!
const startButton = document.querySelector<HTMLButtonElement>('#donut-start')!
const status = document.querySelector<HTMLElement>('#donut-status')!
const captureCanvas = document.createElement('canvas')
const captureCtx = captureCanvas.getContext('2d', { alpha: false })!
const backCanvas = document.createElement('canvas')
const backCtx = backCanvas.getContext('2d')!
const maskCanvas = document.createElement('canvas')
const maskCtx = maskCanvas.getContext('2d')!

let width = 1, height = 1, dpr = 1
let stream: MediaStream | null = null
let worker: Worker | null = null
let handModel: HandLandmarker | null = null
let segmenter: ImageSegmenter | null = null
let busy = false, running = false, loading = false
let lastCaptureAt = 0, lastVideoTime = -1, lastHandAt = 0, lastMaskAt = 0, lastFrameAt = performance.now()
let personMask: PersonMask | null = null
let waist: Waist | null = null
let fingers: Point[] = []
let fingersAt = 0
let pointer: Point | null = null
let nextSpawnAt = 0, nextId = 1, attachedId: number | null = null
const donuts: Donut[] = []
const crumbs: Crumb[] = []
const completed: number[] = []

function setStatus(message: string, error = false) {
  status.textContent = message
  status.classList.toggle('error', error)
}

function resize() {
  const bounds = app.getBoundingClientRect()
  width = Math.max(1, Math.round(bounds.width))
  height = Math.max(1, Math.round(bounds.height))
  dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4_000_000 / (width * height)))
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  backCanvas.width = width
  backCanvas.height = height
}

function cameraGeometry() {
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight)
  return { scale, left: (width - video.videoWidth * scale) / 2, top: (height - video.videoHeight * scale) / 2 }
}

function modelPoint(point: Point): Point {
  const { scale, left, top } = cameraGeometry()
  return { x: width - (point.x * video.videoWidth * scale + left), y: point.y * video.videoHeight * scale + top }
}

function maskAt(point: Point) {
  if (!personMask || !video.videoWidth || performance.now() - personMask.at > 650) return 0
  const { scale, left, top } = cameraGeometry()
  const x = (width - point.x - left) / (video.videoWidth * scale)
  const y = (point.y - top) / (video.videoHeight * scale)
  if (x < 0 || x >= 1 || y < 0 || y >= 1) return 0
  const mx = clamp(Math.floor(x * personMask.width), 0, personMask.width - 1)
  const my = clamp(Math.floor(y * personMask.height), 0, personMask.height - 1)
  return personMask.data[my * personMask.width + mx] ?? 0
}

function findWaist(mask: PersonMask): Waist | null {
  let minY = mask.height, maxY = 0, count = 0
  for (let y = 0; y < mask.height; y += 2) for (let x = 0; x < mask.width; x += 2) {
    if (mask.data[y * mask.width + x] < .57) continue
    minY = Math.min(minY, y); maxY = Math.max(maxY, y)
    count++
  }
  if (count < mask.width * mask.height * .008 || maxY - minY < mask.height * .32) return null
  const rowSpan = (row: number) => {
    let left = mask.width, right = -1
    for (let y = Math.max(0, row - 2); y <= Math.min(mask.height - 1, row + 2); y++) {
      for (let x = 0; x < mask.width; x++) {
        if (mask.data[y * mask.width + x] < .57) continue
        left = Math.min(left, x)
        right = Math.max(right, x)
      }
    }
    return { left, right }
  }
  const row = Math.round(minY + (maxY - minY) * .63)
  const shoulderRow = Math.round(minY + (maxY - minY) * .28)
  const span = rowSpan(row)
  if (span.right - span.left < mask.width * .08) return null
  const center = modelPoint({ x: (span.left + span.right) / (2 * mask.width), y: row / mask.height })
  const shoulderSpan = rowSpan(shoulderRow)
  const shoulder = shoulderSpan.right > shoulderSpan.left
    ? modelPoint({ x: (shoulderSpan.left + shoulderSpan.right) / (2 * mask.width), y: shoulderRow / mask.height })
    : { x: center.x, y: center.y - 1 }
  const angle = clamp(-Math.atan2(center.x - shoulder.x, center.y - shoulder.y), -.42, .42)
  const { scale } = cameraGeometry()
  return { ...center, width: (span.right - span.left) / mask.width * video.videoWidth * scale, angle, at: mask.at }
}

function updateMask(next: Omit<PersonMask, 'at'>) {
  const current: PersonMask = { ...next, at: performance.now() }
  personMask = current
  const measured = findWaist(current)
  if (measured) {
    waist = waist && current.at - waist.at < 600
      ? { x: waist.x * .55 + measured.x * .45, y: waist.y * .55 + measured.y * .45, width: waist.width * .55 + measured.width * .45, angle: waist.angle * .7 + measured.angle * .3, at: current.at }
      : measured
  } else waist = null

  if (maskCanvas.width !== next.width || maskCanvas.height !== next.height) {
    maskCanvas.width = next.width
    maskCanvas.height = next.height
  }
  const pixels = maskCtx.createImageData(next.width, next.height)
  for (let i = 0; i < next.data.length; i++) {
    pixels.data[i * 4 + 3] = Math.round(clamp((next.data[i] - .35) * 3, 0, 1) * 255)
  }
  maskCtx.putImageData(pixels, 0, 0)
  app.classList.toggle('body-visible', !!waist)
}

function handleVision(result: VisionResult) {
  const now = performance.now()
  if (result.fingers !== undefined) {
    fingers = result.fingers.map(modelPoint)
    fingersAt = now
  }
  if (result.mask) updateMask(result.mask)
}

async function startWorkerVision() {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return false
  let candidate: Worker | null = null
  try {
    candidate = new Worker(new URL('./donut.worker.ts', import.meta.url), { type: 'module' })
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('Donut worker timed out')), 20000)
      candidate!.onmessage = event => {
        if (event.data?.type !== 'ready' && event.data?.type !== 'error') return
        window.clearTimeout(timer)
        event.data.type === 'ready' ? resolve() : reject(new Error(event.data.message))
      }
      candidate!.onerror = event => { window.clearTimeout(timer); reject(event) }
      candidate!.postMessage({ type: 'init' })
    })
    worker = candidate
    candidate.onmessage = (event: MessageEvent<VisionResult | { type: 'error'; message: string }>) => {
      busy = false
      if (event.data.type === 'error') void workerFailed(event.data.message)
      else handleVision(event.data)
    }
    candidate.onerror = event => { void workerFailed(event.message) }
    return true
  } catch (error) {
    console.warn('Donut worker setup failed:', error)
    candidate?.terminate()
    return false
  }
}

async function startMainVision() {
  const { FilesetResolver, HandLandmarker, ImageSegmenter } = await import('@mediapipe/tasks-vision')
  const vision = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}wasm`)
  const base = `${import.meta.env.BASE_URL}models/`
  handModel = await HandLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: `${base}hand_landmarker.task`, delegate: 'CPU' }, canvas: document.createElement('canvas'), runningMode: 'VIDEO', numHands: 2,
  })
  segmenter = await ImageSegmenter.createFromOptions(vision, {
    baseOptions: { modelAssetPath: `${base}selfie_segmenter.tflite`, delegate: 'CPU' }, canvas: document.createElement('canvas'), runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false,
  })
}

async function workerFailed(error: unknown) {
  if (!worker) return
  console.warn('Donut worker failed, using main thread:', error)
  worker.terminate()
  worker = null
  busy = false
  setStatus('사람과 손 인식을 다시 준비하고 있어요')
  try { await startMainVision(); setStatus('몸을 도넛 가운데에 맞춰 보세요') }
  catch (cause) { console.error('Donut vision fallback failed:', cause); setStatus('사람·손 인식을 시작하지 못했어요', true) }
}

function processVision(now: number) {
  if (!running || document.hidden || !video.videoWidth || video.currentTime === lastVideoTime) return
  if (worker) {
    if (busy || now - lastCaptureAt < 85) return
    lastCaptureAt = now
    lastVideoTime = video.currentTime
    const scale = Math.min(1, 640 / video.videoWidth, 480 / video.videoHeight)
    const captureWidth = Math.max(1, Math.round(video.videoWidth * scale))
    const captureHeight = Math.max(1, Math.round(video.videoHeight * scale))
    if (captureCanvas.width !== captureWidth || captureCanvas.height !== captureHeight) {
      captureCanvas.width = captureWidth; captureCanvas.height = captureHeight
    }
    captureCtx.drawImage(video, 0, 0, captureWidth, captureHeight)
    const active = worker
    busy = true
    void createImageBitmap(captureCanvas).then(bitmap => {
      if (worker !== active) { bitmap.close(); busy = false; return }
      try { active.postMessage({ type: 'frame', bitmap, timestamp: now }, [bitmap]) }
      catch (error) { bitmap.close(); void workerFailed(error) }
    }).catch(error => { void workerFailed(error) })
  } else if (handModel || segmenter) {
    lastVideoTime = video.currentTime
    if (handModel && now - lastHandAt > 95) {
      lastHandAt = now
      fingers = handModel.detectForVideo(video, now).landmarks.flatMap(points => [4, 8, 12, 16, 20].map(index => modelPoint(points[index])))
      fingersAt = now
    } else if (segmenter && now - lastMaskAt > 170) {
      lastMaskAt = now
      segmenter.segmentForVideo(video, now, result => {
        const masks = result.confidenceMasks
        const person = masks?.[masks.length - 1]
        if (person) updateMask({ data: new Float32Array(person.getAsFloat32Array()), width: person.width, height: person.height })
      })
    }
  }
}

function spawnDonut(extraAbove = 0) {
  const radius = clamp(width * .15, 70, 115)
  const flavor = (nextId - 1) % FLAVORS.length
  donuts.push({
    id: nextId++, flavor, mode: 'falling',
    x: clamp((waist?.x ?? width * .5) + random(-width * .22, width * .22), radius, width - radius),
    y: -radius - 20 + extraAbove, radius, flat: 1, angle: 0, velocity: random(58, 83), phase: random(0, Math.PI * 2),
    bites: new Float32Array(BITE_SECTORS), surface: sprites[flavor], lastBiteAt: 0,
  })
}

function updateDonuts(dt: number, now: number) {
  if (now >= nextSpawnAt && donuts.length < 6) {
    spawnDonut()
    nextSpawnAt = now + 1700
  }
  const currentWaist = waist && now - waist.at < 650 ? waist : null
  app.classList.toggle('body-visible', !!currentWaist)
  for (const donut of donuts) {
    if (donut.mode === 'falling') {
      donut.y += donut.velocity * dt
      donut.x += Math.sin(now * .0012 + donut.phase) * 4 * dt
      donut.flat += (1 - donut.flat) * Math.min(1, dt * 3)
      donut.angle += (0 - donut.angle) * Math.min(1, dt * 3)
      if (currentWaist && attachedId === null && donut.y > currentWaist.y - donut.radius * 2 && donut.y < currentWaist.y + donut.radius) {
        donut.x += (currentWaist.x - donut.x) * Math.min(1, dt * 1.3)
        if (Math.abs(donut.y - currentWaist.y) < donut.radius * .38 && Math.abs(donut.x - currentWaist.x) < Math.max(donut.radius * .7, currentWaist.width * .4) && maskAt({ x: donut.x, y: donut.y }) > .55) {
          donut.mode = 'waist'
          attachedId = donut.id
          setStatus('도넛이 허리에 걸렸어요 · 손으로 원을 따라 만져 보세요')
        }
      }
    } else if (currentWaist) {
      const targetRadius = clamp(currentWaist.width * 1.06, 115, Math.min(width * .42, 260))
      const ease = Math.min(1, dt * 5)
      donut.x += (currentWaist.x - donut.x) * ease
      donut.y += (currentWaist.y - donut.y) * ease
      donut.radius += (targetRadius - donut.radius) * ease
      donut.flat += (.46 - donut.flat) * ease
      donut.angle += (currentWaist.angle - donut.angle) * ease
    } else {
      donut.mode = 'falling'
      donut.velocity = 75
      if (attachedId === donut.id) attachedId = null
    }
  }
  for (let i = donuts.length - 1; i >= 0; i--) if (donuts[i].y - donuts[i].radius > height + 30) donuts.splice(i, 1)
}

function makeCrumbs(donut: Donut, point: Point, angle: number) {
  const color = FLAVORS[donut.flavor].icing
  for (let i = 0; i < 6; i++) crumbs.push({
    x: point.x, y: point.y,
    vx: Math.cos(angle) * random(25, 80) + random(-35, 35), vy: Math.sin(angle) * random(25, 80) - random(20, 65),
    life: random(.4, .8), color,
  })
  if (crumbs.length > 140) crumbs.splice(0, crumbs.length - 140)
}

function donutContact(donut: Donut, point: Point) {
  const dx = point.x - donut.x, dy = point.y - donut.y
  const cosine = Math.cos(donut.angle), sine = Math.sin(donut.angle)
  const localX = dx * cosine + dy * sine
  const localY = (-dx * sine + dy * cosine) / donut.flat
  return { distance: Math.hypot(localX, localY), angle: Math.atan2(localY, localX) }
}

function bite(donut: Donut, point: Point, now: number) {
  if (donut.mode !== 'waist' || now - donut.lastBiteAt < 110) return
  const { distance, angle } = donutContact(donut, point)
  if (distance < donut.radius * (DONUT_INNER / DONUT_OUTER) * .8 || distance > donut.radius * 1.14) return
  donut.lastBiteAt = now
  const sector = Math.round((angle + Math.PI * 2) / (Math.PI * 2) * BITE_SECTORS) % BITE_SECTORS
  donut.bites[sector] = clamp(donut.bites[sector] + .4, 0, 1)
  donut.bites[(sector + 1) % BITE_SECTORS] = clamp(donut.bites[(sector + 1) % BITE_SECTORS] + .16, 0, 1)
  donut.bites[(sector + BITE_SECTORS - 1) % BITE_SECTORS] = clamp(donut.bites[(sector + BITE_SECTORS - 1) % BITE_SECTORS] + .16, 0, 1)
  donut.surface = makeEatenSprite(sprites[donut.flavor], donut.bites)
  makeCrumbs(donut, point, angle)

  const remaining = donut.bites.reduce((sum, depth) => {
    const edge = DONUT_INNER + depth * (DONUT_OUTER - DONUT_INNER + 12)
    return sum + Math.max(0, (DONUT_OUTER ** 2 - edge ** 2) / (DONUT_OUTER ** 2 - DONUT_INNER ** 2))
  }, 0) / BITE_SECTORS
  if (remaining < .075) {
    completed.push(donut.flavor)
    donuts.splice(donuts.indexOf(donut), 1)
    if (attachedId === donut.id) attachedId = null
    setStatus(`${FLAVORS[donut.flavor].name} 완성 · 오른쪽에 쌓였어요 (${completed.length}개)`)
    nextSpawnAt = Math.min(nextSpawnAt, now + 450)
  }
}

function touchDonuts(points: Point[], now: number) {
  for (const donut of [...donuts].reverse()) {
    if (donut.mode !== 'waist') continue
    const point = points.find(candidate => {
      const { distance } = donutContact(donut, candidate)
      return distance >= donut.radius * .34 && distance <= donut.radius * 1.14
    })
    if (point) bite(donut, point, now)
  }
}

function drawDonut(target: CanvasRenderingContext2D, donut: Donut, part: 'back' | 'front' | 'full') {
  const { x, y, radius, surface } = donut
  target.save()
  target.translate(x, y)
  target.rotate(donut.angle)
  target.scale(1, donut.flat)
  if (part === 'full') target.drawImage(surface, -radius, -radius, radius * 2, radius * 2)
  else if (part === 'back') target.drawImage(surface, 0, 0, 320, 160, -radius, -radius, radius * 2, radius)
  else target.drawImage(surface, 0, 160, 320, 160, -radius, 0, radius * 2, radius)
  target.restore()
}

function drawWaistBack(now: number) {
  backCtx.clearRect(0, 0, width, height)
  if (!waist || now - waist.at > 650) return
  for (const donut of donuts) if (donut.mode === 'waist') drawDonut(backCtx, donut, 'back')
  if (maskCanvas.width && video.videoWidth) {
    const { scale, left, top } = cameraGeometry()
    backCtx.save()
    backCtx.globalCompositeOperation = 'destination-out'
    backCtx.translate(width, 0)
    backCtx.scale(-1, 1)
    backCtx.drawImage(maskCanvas, left, top, video.videoWidth * scale, video.videoHeight * scale)
    backCtx.restore()
  }
  ctx.drawImage(backCanvas, 0, 0)
}

function drawStack() {
  const x = width - (width < 560 ? 51 : 70)
  const bottom = height - (width < 560 ? 115 : 108)
  const visible = completed.slice(-Math.max(1, Math.min(10, Math.floor((height - 215) / 29))))
  ctx.save()
  ctx.textAlign = 'center'
  ctx.fillStyle = '#fff'
  ctx.font = '800 11px Arial, sans-serif'
  ctx.fillText('COLLECTED', x, Math.max(112, bottom - visible.length * 29 - 24))
  ctx.font = '900 19px Arial, sans-serif'
  ctx.fillText(String(completed.length).padStart(2, '0'), x, Math.max(132, bottom - visible.length * 29 - 5))
  visible.forEach((flavor, index) => {
    const y = bottom - index * 29
    ctx.fillStyle = 'rgba(23,10,16,.38)'
    ctx.beginPath(); ctx.ellipse(x + 2, y + 10, 35, 8, 0, 0, Math.PI * 2); ctx.fill()
    ctx.drawImage(sprites[flavor], x - 34, y - 22, 68, 56)
  })
  ctx.restore()
}

function drawCrumbs(dt: number) {
  for (let i = crumbs.length - 1; i >= 0; i--) {
    const crumb = crumbs[i]
    crumb.x += crumb.vx * dt
    crumb.y += crumb.vy * dt
    crumb.vy += 160 * dt
    crumb.life -= dt
    if (crumb.life <= 0) { crumbs.splice(i, 1); continue }
    ctx.globalAlpha = clamp(crumb.life * 1.8, 0, 1)
    ctx.fillStyle = crumb.color
    ctx.beginPath(); ctx.arc(crumb.x, crumb.y, 2.5, 0, Math.PI * 2); ctx.fill()
  }
  ctx.globalAlpha = 1
}

function frame(now: number) {
  requestAnimationFrame(frame)
  if (document.hidden || now - lastFrameAt < 1000 / 45) return
  const dt = clamp((now - lastFrameAt) / 1000, 0, .06)
  lastFrameAt = now
  try { processVision(now) } catch (error) {
    console.error('Donut vision failed:', error)
    try { handModel?.close() } catch (closeError) { console.warn('Hand model cleanup failed:', closeError) }
    try { segmenter?.close() } catch (closeError) { console.warn('Segmenter cleanup failed:', closeError) }
    handModel = null; segmenter = null
    setStatus('사람·손 인식 오류가 발생했어요', true)
  }
  updateDonuts(dt, now)
  const touches = [...(now - fingersAt < 350 ? fingers : []), ...(pointer ? [pointer] : [])]
  if (touches.length) touchDonuts(touches, now)
  ctx.clearRect(0, 0, width, height)
  drawWaistBack(now)
  for (const donut of donuts) if (donut.mode === 'falling') drawDonut(ctx, donut, 'full')
  for (const donut of donuts) if (donut.mode === 'waist') drawDonut(ctx, donut, 'front')
  drawCrumbs(dt)
  drawStack()
  if (pointer) {
    ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 2
    ctx.beginPath(); ctx.arc(pointer.x, pointer.y, 9, 0, Math.PI * 2); ctx.stroke(); ctx.restore()
  }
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
    setStatus('사람과 손 인식 모델을 준비하고 있어요')
    if (!await startWorkerVision()) await startMainVision()
    setStatus('몸을 도넛 가운데에 맞춰 보세요')
  } catch (error) {
    console.error('Donut camera startup failed:', error)
    setStatus(error instanceof DOMException && error.name === 'NotAllowedError' ? '카메라 권한을 허용해 주세요' : '카메라 또는 인식 모델을 시작하지 못했어요', true)
    stream?.getTracks().forEach(track => track.stop()); stream = null
    worker?.terminate(); worker = null
    handModel?.close(); handModel = null
    segmenter?.close(); segmenter = null
    video.srcObject = null
    running = false
    app.classList.remove('camera-running', 'body-visible')
    startButton.disabled = false
    startButton.textContent = '다시 시도'
  } finally { loading = false }
}

function pointerPoint(event: PointerEvent): Point {
  const bounds = app.getBoundingClientRect()
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
}
app.addEventListener('pointerdown', event => {
  if ((event.target as HTMLElement).closest('button, a')) return
  pointer = pointerPoint(event)
  app.setPointerCapture(event.pointerId)
  touchDonuts([pointer], performance.now())
})
app.addEventListener('pointermove', event => { if (pointer) pointer = pointerPoint(event) })
for (const name of ['pointerup', 'pointercancel'] as const) app.addEventListener(name, () => { pointer = null })
startButton.addEventListener('click', startCamera)
window.addEventListener('pagehide', () => { stream?.getTracks().forEach(track => track.stop()); worker?.terminate(); handModel?.close(); segmenter?.close() })
document.addEventListener('visibilitychange', () => {
  if (!stream) return
  for (const track of stream.getVideoTracks()) track.enabled = !document.hidden
  if (document.hidden) { video.pause(); fingers = []; pointer = null }
  else if (running) { lastVideoTime = -1; void video.play().catch(error => setStatus(`카메라를 다시 시작하지 못했어요: ${String(error)}`, true)) }
})
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(app)
else window.addEventListener('resize', resize)
resize()
spawnDonut()
spawnDonut(-190)
spawnDonut(-380)
nextSpawnAt = performance.now() + 2200
requestAnimationFrame(frame)
