import './clock.css'
import type { FaceLandmarker } from '@mediapipe/tasks-vision'
import { gazeHour, readFace, type FaceResult, type Point } from './clock-gaze'

type VisionMessage = FaceResult | { type: 'error'; message: string }
type Pose = { x: number; y: number; radius: number }
type Task = { hour: number; text: string }
type Flight = {
  text: string
  period: number
  start: Point
  startedAt: number
  destination: { hour: number; from: Point; to: Point; startedAt: number } | null
}

const words = ['TWELVE', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN', 'ELEVEN']
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main class="clock-app" id="clock-app" aria-label="얼굴 시계 카메라 예제">
    <video class="clock-video" id="clock-camera" autoplay muted playsinline aria-hidden="true"></video>
    <div class="clock-vignette" aria-hidden="true"></div>
    <canvas class="clock-canvas" id="clock-canvas" aria-label="얼굴을 따라 움직이는 시계"></canvas>
    <header class="clock-header">
      <nav class="clock-nav" aria-label="카메라 예제">
        <a href="./snow.html">Snow</a><a href="./rubber.html">고무 인간</a><a href="./minecraft.html">MineCraft</a><a href="./face.html">FACE</a><a href="./donut.html">Donut Drop</a><a href="./silhouette.html">실루엣</a>
      </nav>
      <div class="clock-title"><span>INTERACTIVE CAMERA / 04</span><h1>FACE CLOCK</h1></div>
    </header>
    <div class="clock-intro" id="clock-intro">
      <div class="clock-intro-card">
        <span class="clock-kicker">TIME FOLLOWS YOU</span>
        <h2>당신의 얼굴이<br>시계의 중심이 됩니다.</h2>
        <p>카메라를 켜고 얼굴을 비춰 주세요. 코를 중심으로 초록빛 숫자와 현재 시간의 바늘이 함께 움직입니다.</p>
        <button id="clock-start" type="button">카메라 시작 <span aria-hidden="true">↗</span></button>
        <small>카메라 영상과 얼굴 인식은 이 기기에서 처리됩니다.</small>
      </div>
    </div>
    <div class="clock-find" id="clock-find" aria-hidden="true"><div class="clock-find-frame"></div><span>얼굴을 화면에 맞춰 주세요</span></div>
    <footer class="clock-footer">
      <div class="clock-footer-top">
        <div class="clock-status" id="clock-status" role="status"><span class="clock-status-dot"></span><span id="clock-status-text">카메라를 시작해 주세요</span></div>
        <div class="clock-readout" aria-label="현재 시간"><span>LOCAL TIME</span><time id="clock-time">--:--:--</time></div>
      </div>
      <div class="clock-planner">
        <form class="clock-task-form" id="clock-task-form">
          <input id="clock-task" aria-label="할 일" aria-describedby="clock-task-feedback" placeholder="할 일을 쓰고 Enter" maxlength="120" autocomplete="off" enterkeyhint="send" required>
          <select id="clock-period" aria-label="오전 또는 오후"><option value="0">오전</option><option value="12">오후</option></select>
          <button id="clock-send" type="submit">보내기</button>
        </form>
        <div class="clock-planner-tools">
          <button id="clock-calibrate" type="button" disabled>시선 보정</button>
          <details class="clock-schedule">
            <summary id="clock-schedule-summary">오늘 시간표</summary>
            <div class="clock-schedule-panel">
              <p id="clock-schedule-empty">아직 등록한 할 일이 없어요.</p>
              <ul id="clock-task-list" aria-label="오늘 할 일"></ul>
            </div>
          </details>
        </div>
        <p id="clock-task-feedback" class="clock-task-feedback" role="status">할 일을 쓴 뒤 원하는 시계 숫자를 바라보고 Enter를 누르세요.</p>
      </div>
    </footer>
  </main>
`

const app = document.querySelector<HTMLElement>('#clock-app')!
const video = document.querySelector<HTMLVideoElement>('#clock-camera')!
const canvas = document.querySelector<HTMLCanvasElement>('#clock-canvas')!
const ctx = canvas.getContext('2d')!
const startButton = document.querySelector<HTMLButtonElement>('#clock-start')!
const statusText = document.querySelector<HTMLElement>('#clock-status-text')!
const status = document.querySelector<HTMLElement>('#clock-status')!
const timeText = document.querySelector<HTMLTimeElement>('#clock-time')!
const taskForm = document.querySelector<HTMLFormElement>('#clock-task-form')!
const taskInput = document.querySelector<HTMLInputElement>('#clock-task')!
const periodSelect = document.querySelector<HTMLSelectElement>('#clock-period')!
const sendButton = document.querySelector<HTMLButtonElement>('#clock-send')!
const calibrateButton = document.querySelector<HTMLButtonElement>('#clock-calibrate')!
const taskFeedback = document.querySelector<HTMLElement>('#clock-task-feedback')!
const taskList = document.querySelector<HTMLUListElement>('#clock-task-list')!
const emptySchedule = document.querySelector<HTMLElement>('#clock-schedule-empty')!
const scheduleSummary = document.querySelector<HTMLElement>('#clock-schedule-summary')!
const captureCanvas = document.createElement('canvas')
const captureCtx = captureCanvas.getContext('2d', { alpha: false })!

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')
const eyeTravelMs = 240
const clockTravelMs = 480
const freshGazeMs = 450
let width = 1, height = 1, dpr = 1
let stream: MediaStream | null = null
let worker: Worker | null = null
let faceModel: FaceLandmarker | null = null
let busy = false, running = false, loading = false
let lastCaptureAt = 0, lastVideoTime = -1, lastFaceAt = 0, lastShownSecond = -1
let target: Pose | null = null
let displayed: Pose | null = null
let hasFace = false
let eyes: Point | null = null
let lastGazeAt = -Infinity
let neutralGaze: Point = { x: 0, y: 0 }
let candidateHour: number | null = null
let candidateSince = 0
let candidateFrames = 0
let calibration: { startedAt: number; samples: Point[] } | null = null
let flight: Flight | null = null
let scheduleKey = ''
let tasks: Task[] = []
const tasksByHour = new Map<number, Task[]>()

periodSelect.value = new Date().getHours() < 12 ? '0' : '12'

function formatHour(hour: number) {
  return `${String(hour).padStart(2, '0')}:00`
}

function showSchedule() {
  tasksByHour.clear()
  taskList.replaceChildren()
  for (const task of [...tasks].sort((a, b) => a.hour - b.hour)) {
    const group = tasksByHour.get(task.hour) ?? []
    group.push(task)
    tasksByHour.set(task.hour, group)
    const item = document.createElement('li')
    const time = document.createElement('time')
    time.dateTime = time.textContent = formatHour(task.hour)
    const label = document.createElement('span')
    label.textContent = task.text
    item.append(time, label)
    taskList.append(item)
  }
  emptySchedule.hidden = tasks.length > 0
  scheduleSummary.textContent = tasks.length ? `오늘 시간표 (${tasks.length})` : '오늘 시간표'
}

function loadSchedule(date: Date) {
  const key = `face-clock.schedule.${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
  if (scheduleKey === key) return
  scheduleKey = key
  tasks = []
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(stored)) {
      tasks = stored.filter(task => task && Number.isInteger(task.hour) && task.hour >= 0 && task.hour < 24 && typeof task.text === 'string')
    }
  } catch (error) {
    console.warn('Face Clock could not load today’s schedule:', error)
  }
  showSchedule()
}

function setStatus(message: string, error = false) {
  statusText.textContent = message
  status.classList.toggle('error', error)
}

function resize() {
  const rect = app.getBoundingClientRect()
  width = Math.max(1, rect.width)
  height = Math.max(1, rect.height)
  dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4_000_000 / (width * height)))
  canvas.width = Math.round(width * dpr)
  canvas.height = Math.round(height * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
}

function modelPoint(point: Point): Point {
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight)
  const left = (width - video.videoWidth * scale) / 2
  const top = (height - video.videoHeight * scale) / 2
  return { x: width - (point.x * video.videoWidth * scale + left), y: point.y * video.videoHeight * scale + top }
}

function handleFace(result: FaceResult) {
  if (document.hidden) return
  const face = result.face
  if (!face || !video.videoWidth) {
    updateGaze(null, performance.now())
    if (hasFace) { hasFace = false; setStatus('얼굴을 화면에 맞춰 주세요') }
    return
  }
  const nose = modelPoint(face.nose)
  const left = modelPoint(face.left)
  const right = modelPoint(face.right)
  const top = modelPoint(face.top)
  const bottom = modelPoint(face.bottom)
  const faceWidth = Math.hypot(left.x - right.x, left.y - right.y)
  const faceHeight = Math.hypot(top.x - bottom.x, top.y - bottom.y)
  target = { x: nose.x, y: nose.y, radius: clamp(Math.max(faceWidth * .84, faceHeight * .60), 105, Math.min(width, height) * .43) }
  if (!displayed || performance.now() - lastFaceAt > 900) displayed = { ...target }
  lastFaceAt = performance.now()
  if (!hasFace) { hasFace = true; setStatus('얼굴 시계가 움직이고 있어요') }
  if (face.gaze) eyes = face.gaze.origin
  updateGaze(face.gaze?.offset ?? null, lastFaceAt)
}

function updateGaze(offset: Point | null, now: number) {
  if (offset) lastGazeAt = now
  if (calibration) {
    if (offset && now - calibration.startedAt >= 450) calibration.samples.push(offset)
    if (calibration.samples.length === 6) {
      const median = (axis: keyof Point) => {
        const sorted = calibration!.samples.map(sample => sample[axis]).sort((a, b) => a - b)
        return (sorted[2] + sorted[3]) / 2
      }
      neutralGaze = { x: median('x'), y: median('y') }
      calibration = null
      taskFeedback.textContent = '시선 보정 완료. 원하는 숫자를 바라보고 할 일을 보내세요.'
    }
    offset = null
  }
  const next = offset ? gazeHour(offset, neutralGaze) : null
  if (next !== candidateHour || now - candidateSince > 450 && candidateFrames < 3) {
    candidateHour = next
    candidateSince = now
    candidateFrames = 0
  }
  if (next !== null) candidateFrames++
}

function selectedHour(now: number) {
  if (now - lastGazeAt > freshGazeMs || candidateFrames < 3 || now - candidateSince < 150) return null
  return candidateHour
}

function sendTask(event: SubmitEvent) {
  event.preventDefault()
  const text = taskInput.value.trim()
  if (!text || flight) return
  if (calibration) {
    taskFeedback.textContent = '보정 중이에요. 가운데 핑크색 점을 바라봐 주세요.'
    return
  }
  const now = performance.now()
  if (!running || !eyes || now - lastGazeAt > freshGazeMs) {
    taskFeedback.textContent = running ? '양쪽 눈이 화면에 보이면 다시 보내 주세요.' : '카메라를 켠 뒤 할 일을 보내 주세요.'
    return
  }
  const rect = taskInput.getBoundingClientRect()
  const appRect = app.getBoundingClientRect()
  flight = {
    text,
    period: Number(periodSelect.value),
    start: { x: rect.left - appRect.left + rect.width / 2, y: rect.top - appRect.top + rect.height / 2 },
    startedAt: now,
    destination: null,
  }
  taskInput.value = ''
  taskInput.readOnly = true
  sendButton.disabled = true
  taskFeedback.textContent = '원하는 시계 숫자를 잠깐 바라봐 주세요. Esc로 취소할 수 있어요.'
}

function finishFlight(message: string, restoreInput = false) {
  if (restoreInput && flight) taskInput.value = flight.text
  flight = null
  taskInput.readOnly = false
  sendButton.disabled = false
  taskFeedback.textContent = message
}

function saveTask(hour: number, text: string) {
  loadSchedule(new Date())
  tasks.push({ hour, text })
  showSchedule()
  try {
    localStorage.setItem(scheduleKey, JSON.stringify(tasks))
    finishFlight(`${formatHour(hour)}에 할 일을 추가했어요.`)
  } catch {
    finishFlight(`${formatHour(hour)}에 추가했어요. 브라우저 저장소를 사용할 수 없어 새로고침하면 사라져요.`)
  }
}

function taskAnchor(pose: Pose, hour: number): Point {
  const angle = hour * Math.PI / 6
  const inset = Math.min(72, pose.radius * .40 + 12)
  return {
    x: clamp(pose.x + Math.sin(angle) * pose.radius, inset, width - inset),
    y: clamp(pose.y - Math.cos(angle) * pose.radius + 22, 12, height - 12),
  }
}

function drawTaskLabel(text: string, point: Point, maxWidth: number, flying = false) {
  const chars = Array.from(text)
  const label = chars.length > 14 ? `${chars.slice(0, 13).join('')}…` : text
  ctx.save()
  ctx.font = '600 12px system-ui, sans-serif'
  const labelWidth = Math.min(maxWidth, ctx.measureText(label).width) + 14
  ctx.beginPath()
  ctx.roundRect(point.x - labelWidth / 2, point.y - 10, labelWidth, 20, 10)
  ctx.fillStyle = flying ? '#c6ffd1' : 'rgba(8,37,27,.93)'
  ctx.fill()
  ctx.strokeStyle = '#9ceca9'
  ctx.stroke()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = flying ? '#112b1c' : '#e6ffeb'
  ctx.fillText(label, point.x, point.y, maxWidth)
  ctx.restore()
}

function drawScheduledTasks(pose: Pose) {
  const period = Number(periodSelect.value)
  for (let hour = 0; hour < 12; hour++) {
    const group = tasksByHour.get(period + hour)
    if (!group?.length) continue
    const suffix = group.length > 1 ? ` +${group.length - 1}` : ''
    const label = suffix ? `${Array.from(group[0].text).slice(0, 8).join('')}${suffix}` : group[0].text
    drawTaskLabel(label, taskAnchor(pose, hour), Math.min(110, pose.radius * .63))
  }
}

function interpolate(from: Point, to: Point, progress: number): Point {
  const eased = 1 - (1 - clamp(progress, 0, 1)) ** 2
  return { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased }
}

function drawFlight(now: number, pose: Pose | null) {
  if (!flight) return
  const elapsed = now - flight.startedAt
  const travel = reducedMotion.matches ? 0 : eyeTravelMs
  if (flight.destination) {
    const { hour, from, to, startedAt } = flight.destination
    const progress = reducedMotion.matches ? 1 : (now - startedAt) / clockTravelMs
    if (progress >= 1) saveTask(flight.period + hour, flight.text)
    else drawTaskLabel(flight.text, interpolate(from, pose ? taskAnchor(pose, hour) : to, progress), 146, true)
    return
  }
  if (elapsed > 7000) {
    finishFlight('시선을 읽지 못했어요. 숫자를 바라보며 다시 보내거나 시선을 보정해 보세요.', true)
    return
  }
  if (!pose || !eyes) return
  const eye = modelPoint(eyes)
  const hour = selectedHour(now)
  if (hour !== null && elapsed >= travel && lastGazeAt >= flight.startedAt) {
    flight.destination = { hour, from: eye, to: taskAnchor(pose, hour), startedAt: now }
  }
  if (!reducedMotion.matches) drawTaskLabel(flight.text, interpolate(flight.start, eye, elapsed / eyeTravelMs), 146, true)
}

async function startWorkerVision() {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return false
  let candidate: Worker | null = null
  try {
    candidate = new Worker(new URL('./clock.worker.ts', import.meta.url), { type: 'module' })
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Face worker timed out')), 20000)
      candidate!.onmessage = event => {
        if (event.data?.type !== 'ready' && event.data?.type !== 'error') return
        window.clearTimeout(timeout)
        event.data.type === 'ready' ? resolve() : reject(new Error(event.data.message))
      }
      candidate!.onerror = event => { window.clearTimeout(timeout); reject(event) }
      candidate!.postMessage({ type: 'init' })
    })
    worker = candidate
    candidate.onmessage = (event: MessageEvent<VisionMessage>) => {
      busy = false
      if (event.data.type === 'error') void workerFailed(event.data.message)
      else handleFace(event.data)
    }
    candidate.onerror = event => { void workerFailed(event.message) }
    return true
  } catch (error) {
    console.warn('Face Clock worker setup failed:', error)
    candidate?.terminate()
    return false
  }
}

async function startMainVision() {
  const { FilesetResolver, FaceLandmarker } = await import('@mediapipe/tasks-vision')
  const vision = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}wasm`)
  faceModel = await FaceLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}models/face_landmarker.task`, delegate: 'CPU' },
    runningMode: 'VIDEO',
    numFaces: 1,
  })
}

async function workerFailed(error: unknown) {
  if (!worker) return
  console.warn('Face Clock worker failed:', error)
  worker.terminate()
  worker = null
  busy = false
  setStatus('얼굴 추적을 다시 준비하고 있어요')
  try { await startMainVision(); setStatus('얼굴을 화면에 맞춰 주세요') }
  catch (cause) { console.error('Face Clock fallback failed:', cause); setStatus('얼굴 인식을 시작하지 못했어요', true) }
}

function captureFrame(now: number) {
  if (!running || document.hidden || !video.videoWidth || now - lastCaptureAt < 90 || video.currentTime === lastVideoTime || (worker && busy) || (!worker && !faceModel)) return
  lastCaptureAt = now
  lastVideoTime = video.currentTime
  const scale = Math.min(1, 640 / video.videoWidth, 480 / video.videoHeight)
  const frameWidth = Math.max(1, Math.round(video.videoWidth * scale))
  const frameHeight = Math.max(1, Math.round(video.videoHeight * scale))
  if (captureCanvas.width !== frameWidth || captureCanvas.height !== frameHeight) { captureCanvas.width = frameWidth; captureCanvas.height = frameHeight }
  captureCtx.drawImage(video, 0, 0, frameWidth, frameHeight)
  if (worker) {
    const activeWorker = worker
    busy = true
    void createImageBitmap(captureCanvas).then(bitmap => {
      if (worker !== activeWorker) { bitmap.close(); busy = false; return }
      try { activeWorker.postMessage({ type: 'frame', bitmap, timestamp: now }, [bitmap]) }
      catch (error) { bitmap.close(); void workerFailed(error) }
    }).catch(error => { void workerFailed(error) })
  } else if (faceModel) {
    try {
      const points = faceModel.detectForVideo(captureCanvas, now).faceLandmarks[0]
      handleFace(readFace(points, frameWidth / frameHeight))
    } catch (error) { console.error('Face Clock detection failed:', error); faceModel = null; setStatus('얼굴을 인식하지 못했어요', true) }
  }
}

function drawHand(angle: number, length: number, tail: number, width: number, color: string, shadow = false) {
  ctx.save()
  ctx.rotate(angle)
  ctx.beginPath()
  ctx.moveTo(0, tail)
  ctx.lineTo(0, -length)
  ctx.lineCap = 'round'
  ctx.lineWidth = width
  ctx.strokeStyle = color
  if (shadow) { ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 3 }
  ctx.stroke()
  ctx.restore()
}

function drawClock(pose: Pose, time: Date, highlightedHour: number | null) {
  const { x, y, radius } = pose
  const second = time.getSeconds() + time.getMilliseconds() / 1000
  const minute = time.getMinutes() + second / 60
  const hour = time.getHours() % 12 + minute / 60
  ctx.save()
  ctx.translate(x, y)

  ctx.beginPath()
  ctx.arc(0, 0, radius * 1.09, 0, Math.PI * 2)
  ctx.strokeStyle = 'rgba(106,235,129,.24)'
  ctx.lineWidth = 1
  ctx.stroke()
  for (let i = 0; i < 60; i++) {
    const angle = i * Math.PI / 30
    const outer = radius * 1.09
    const inner = radius * (i % 5 === 0 ? 1.045 : 1.07)
    ctx.beginPath()
    ctx.moveTo(Math.sin(angle) * inner, -Math.cos(angle) * inner)
    ctx.lineTo(Math.sin(angle) * outer, -Math.cos(angle) * outer)
    ctx.strokeStyle = i % 5 === 0 ? 'rgba(125,247,146,.55)' : 'rgba(125,247,146,.2)'
    ctx.lineWidth = i % 5 === 0 ? 1.5 : 1
    ctx.stroke()
  }

  const fontSize = clamp(radius * .13, 17, 27)
  ctx.font = `${fontSize}px Gulim, 굴림, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#83ef92'
  ctx.shadowColor = 'rgba(70,245,103,.75)'
  ctx.shadowBlur = 13
  words.forEach((word, index) => {
    const angle = index * Math.PI / 6
    ctx.fillStyle = index === highlightedHour ? '#f0fff1' : '#83ef92'
    ctx.shadowBlur = index === highlightedHour ? 22 : 13
    ctx.fillText(word, Math.sin(angle) * radius, -Math.cos(angle) * radius)
  })
  ctx.shadowBlur = 0

  // The hands all originate at the tracked nose. The pink hub marks their shared pivot.
  drawHand(hour * Math.PI / 6, radius * .49, radius * .09, Math.max(6, radius * .045), '#969e9b', true)
  drawHand(minute * Math.PI / 30, radius * .72, radius * .11, Math.max(5, radius * .032), '#070b0a', true)
  drawHand(second * Math.PI / 30, radius * .84, radius * .17, Math.max(2.5, radius * .013), '#ef454b', true)
  ctx.beginPath()
  ctx.arc(0, 0, Math.max(8, radius * .052), 0, Math.PI * 2)
  ctx.fillStyle = '#ff8fc3'
  ctx.shadowColor = 'rgba(255,111,190,.9)'
  ctx.shadowBlur = 18
  ctx.fill()
  ctx.shadowBlur = 0
  ctx.beginPath()
  ctx.arc(0, 0, Math.max(2, radius * .015), 0, Math.PI * 2)
  ctx.fillStyle = '#fff0f7'
  ctx.fill()
  ctx.restore()
}

function frame(now: number) {
  requestAnimationFrame(frame)
  const time = new Date()
  if (time.getSeconds() !== lastShownSecond) {
    lastShownSecond = time.getSeconds()
    loadSchedule(time)
    timeText.textContent = [time.getHours(), time.getMinutes(), time.getSeconds()].map(value => String(value).padStart(2, '0')).join(':')
    timeText.dateTime = time.toISOString()
  }
  captureFrame(now)
  if (calibration && now - calibration.startedAt > 3500) {
    calibration = null
    taskFeedback.textContent = '보정하려면 양쪽 눈을 화면에 비추고 다시 시도해 주세요.'
  }
  calibrateButton.disabled = !running || !!calibration || !!flight || now - lastGazeAt > freshGazeMs
  ctx.clearRect(0, 0, width, height)
  const visible = running && !!target && now - lastFaceAt < 650
  app.classList.toggle('face-visible', visible)
  if (visible && target && displayed) {
    const easing = .22
    displayed.x += (target.x - displayed.x) * easing
    displayed.y += (target.y - displayed.y) * easing
    displayed.radius += (target.radius - displayed.radius) * easing
    drawClock(displayed, time, selectedHour(now))
    drawScheduledTasks(displayed)
  }
  drawFlight(now, visible ? displayed : null)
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
    console.error('Face Clock startup failed:', error)
    setStatus(error instanceof DOMException && error.name === 'NotAllowedError' ? '카메라 권한을 허용해 주세요' : '카메라 또는 얼굴 인식을 시작하지 못했어요', true)
    stream?.getTracks().forEach(track => track.stop())
    stream = null
    worker?.terminate()
    worker = null
    video.srcObject = null
    running = false
    app.classList.remove('camera-running')
    startButton.disabled = false
    startButton.innerHTML = '다시 시도 <span aria-hidden="true">↗</span>'
  } finally { loading = false }
}

startButton.addEventListener('click', startCamera)
taskForm.addEventListener('submit', sendTask)
taskInput.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault()
})
calibrateButton.addEventListener('click', () => {
  calibration = { startedAt: performance.now(), samples: [] }
  taskFeedback.textContent = '보정 중이에요. 가운데 핑크색 점을 바라봐 주세요.'
  updateGaze(null, performance.now())
})
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && flight && !flight.destination) {
    finishFlight('전송을 취소했어요. 입력한 할 일은 그대로 남아 있어요.', true)
  }
})
window.addEventListener('pagehide', () => { stream?.getTracks().forEach(track => track.stop()); worker?.terminate() })
document.addEventListener('visibilitychange', () => {
  if (!stream) return
  for (const track of stream.getVideoTracks()) track.enabled = !document.hidden
  if (document.hidden) {
    video.pause()
    lastGazeAt = -Infinity
    updateGaze(null, performance.now())
  }
  else if (running) { lastVideoTime = -1; void video.play().catch(error => setStatus(`카메라를 다시 시작하지 못했어요: ${String(error)}`, true)) }
})
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(app)
else window.addEventListener('resize', resize)
resize()
requestAnimationFrame(frame)
