import './minecraft.css'
import * as THREE from 'three'
import type { ImageSegmenter } from '@mediapipe/tasks-vision'

type Mask = { data: Float32Array; width: number; height: number; at: number }
type VisionMessage = { type: 'result'; mask: Omit<Mask, 'at'> | null } | { type: 'error'; message: string }

const swordUrl = `${import.meta.env.BASE_URL}minecraft/diamond_sword.png`
document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main class="mc-app" id="mc-app" aria-label="MineCraft 카메라 예제">
    <video id="mc-camera" autoplay muted playsinline aria-hidden="true"></video>
    <canvas id="mc-hit" aria-hidden="true"></canvas>
    <div class="mc-world-shade" aria-hidden="true"></div>
    <div id="mc-weapon" aria-hidden="true"><img class="mc-sword-fallback" src="${swordUrl}" alt=""></div>
    <nav class="mc-nav" aria-label="카메라 예제"><a href="./snow.html">← Snow</a><a href="./rubber.html">고무 인간</a><a href="./clock.html">Face Clock</a><a href="./face.html">FACE</a><a href="./donut.html">Donut Drop</a><a href="./silhouette.html">실루엣</a></nav>
    <div class="mc-crosshair" aria-label="화면 중앙 조준점"><span></span><span></span></div>
    <div class="mc-hud" aria-label="게임 상태와 인벤토리">
      <div class="mc-vitals"><div class="mc-hearts" id="mc-hearts" role="progressbar" aria-label="체력" aria-valuemin="0" aria-valuemax="10" aria-valuenow="10">${'<span>♥</span>'.repeat(10)}</div><div class="mc-hunger" aria-hidden="true">${'<span>◆</span>'.repeat(10)}</div></div>
      <div class="mc-hotbar" role="group" aria-label="인벤토리 단축바">
        ${Array.from({ length: 9 }, (_, i) => `<div class="mc-slot ${i === 0 ? 'selected' : ''}" aria-label="${i === 0 ? '선택된 다이아몬드 검' : `빈 슬롯 ${i + 1}`}" ${i === 0 ? 'aria-current="true"' : ''}>${i === 0 ? `<img src="${swordUrl}" alt="다이아몬드 검">` : ''}</div>`).join('')}
      </div>
    </div>
    <div class="mc-intro" id="mc-intro"><div class="mc-intro-card"><span class="mc-eyebrow">INTERACTIVE CAMERA / 03</span><h1>MineCraft</h1><p>카메라 속 사람에게 조준점을 맞추고 스페이스바를 누르거나 화면을 터치해 검을 휘둘러 보세요.</p><button id="mc-start" type="button">카메라 시작</button><small>카메라 영상과 사람 인식은 이 기기 안에서 처리됩니다.</small></div></div>
    <div class="mc-status" id="mc-status" role="status" aria-live="polite">카메라를 시작해 주세요</div>
  </main>
`

const app = document.querySelector<HTMLElement>('#mc-app')!
const video = document.querySelector<HTMLVideoElement>('#mc-camera')!
const weaponHost = document.querySelector<HTMLElement>('#mc-weapon')!
const hitCanvas = document.querySelector<HTMLCanvasElement>('#mc-hit')!
const hitCtx = hitCanvas.getContext('2d')!
const startButton = document.querySelector<HTMLButtonElement>('#mc-start')!
const status = document.querySelector<HTMLElement>('#mc-status')!
const hearts = document.querySelector<HTMLElement>('#mc-hearts')!
const heartIcons = Array.from(hearts.querySelectorAll<HTMLSpanElement>('span'))
const captureCanvas = document.createElement('canvas')
const captureCtx = captureCanvas.getContext('2d', { alpha: false })!
const maskCanvas = document.createElement('canvas')
const maskCtx = maskCanvas.getContext('2d')!

let width = 1, height = 1, dpr = 1
let stream: MediaStream | null = null
let segmenter: ImageSegmenter | null = null
let worker: Worker | null = null
let busy = false, loading = false, running = false
let lastMaskAt = 0, lastVideoTime = -1, lastFrameAt = performance.now()
let mask: Mask | null = null
let swingStartedAt = -1000, hitStartedAt = -1000
const SWING_MS = 420
const HIT_MS = 390
const MAX_HEARTS = 10
const HEAL_MS = 5000
let health = MAX_HEARTS
let healTimer: number | null = null
let renderer: THREE.WebGLRenderer | null = null
let scene: THREE.Scene | null = null
let camera: THREE.OrthographicCamera | null = null
let weaponPivot: THREE.Group | null = null
let swordReady = false

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
function setHealth(next: number) {
  health = clamp(next, 0, MAX_HEARTS)
  heartIcons.forEach((icon, index) => icon.classList.toggle('empty', index >= health))
  hearts.setAttribute('aria-valuenow', String(health))
  if (health === MAX_HEARTS && healTimer !== null) {
    window.clearInterval(healTimer)
    healTimer = null
  }
}
function takeDamage() {
  if (health === 0) return
  setHealth(health - 1)
  if (healTimer === null) healTimer = window.setInterval(() => setHealth(health + 1), HEAL_MS)
}
function setStatus(message: string, error = false) {
  status.textContent = message
  status.classList.toggle('error', error)
  status.classList.toggle('ready', message.startsWith('준비 완료'))
}
function resize() {
  const rect = app.getBoundingClientRect()
  width = Math.max(1, Math.round(rect.width))
  height = Math.max(1, Math.round(rect.height))
  dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(4_000_000 / (width * height)))
  hitCanvas.width = Math.round(width * dpr)
  hitCanvas.height = Math.round(height * dpr)
  hitCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
  if (renderer && camera) {
    const viewWidth = 9 * width / height
    camera.left = -viewWidth / 2
    camera.right = viewWidth / 2
    camera.top = 4.5
    camera.bottom = -4.5
    camera.updateProjectionMatrix()
    renderer.setPixelRatio(dpr)
    renderer.setSize(width, height, false)
    if (weaponPivot) {
      weaponPivot.position.set(viewWidth * .34, -2.9, 0)
      weaponPivot.scale.setScalar(Math.min(.30, viewWidth * .04))
    }
  }
}

function addFace(positions: number[], colors: number[], points: number[][], rgb: number[], shade: number) {
  const order = [0, 1, 2, 0, 2, 3]
  for (const index of order) {
    positions.push(...points[index])
    colors.push(rgb[0] * shade, rgb[1] * shade, rgb[2] * shade)
  }
}
function makeVoxelSword(image: HTMLImageElement): THREE.BufferGeometry {
  const source = document.createElement('canvas')
  source.width = image.naturalWidth
  source.height = image.naturalHeight
  const context = source.getContext('2d', { willReadFrequently: true })!
  context.drawImage(image, 0, 0)
  const pixels = context.getImageData(0, 0, source.width, source.height).data
  const colorAt = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= source.width || y >= source.height) return null
    const i = (y * source.width + x) * 4
    return pixels[i + 3] > 20 ? [pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255] : null
  }
  const positions: number[] = [], colors: number[] = []
  for (let row = 0; row < source.height; row++) for (let col = 0; col < source.width; col++) {
    const rgb = colorAt(col, row)
    if (!rgb) continue
    const x = col - source.width / 2, y = source.height / 2 - row - 1
    const z = .18
    addFace(positions, colors, [[x,y, z], [x+1,y,z], [x+1,y+1,z], [x,y+1,z]], rgb, 1)
    addFace(positions, colors, [[x+1,y,-z], [x,y,-z], [x,y+1,-z], [x+1,y+1,-z]], rgb, .58)
    if (!colorAt(col, row - 1)) addFace(positions, colors, [[x,y+1,-z], [x,y+1,z], [x+1,y+1,z], [x+1,y+1,-z]], rgb, .77)
    if (!colorAt(col, row + 1)) addFace(positions, colors, [[x+1,y,-z], [x+1,y,z], [x,y,z], [x,y,-z]], rgb, .48)
    if (!colorAt(col - 1, row)) addFace(positions, colors, [[x,y,-z], [x,y,z], [x,y+1,z], [x,y+1,-z]], rgb, .64)
    if (!colorAt(col + 1, row)) addFace(positions, colors, [[x+1,y+1,-z], [x+1,y+1,z], [x+1,y,z], [x+1,y,-z]], rgb, .72)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geometry.computeVertexNormals()
  return geometry
}

function initWeapon(image: HTMLImageElement) {
  try {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: false, powerPreference: 'low-power' })
    renderer.setClearColor(0, 0)
    renderer.domElement.className = 'mc-weapon-canvas'
    weaponHost.append(renderer.domElement)
    scene = new THREE.Scene()
    camera = new THREE.OrthographicCamera(-8, 8, 4.5, -4.5, .1, 100)
    camera.position.set(0, 0, 20)
    camera.lookAt(0, 0, 0)
    weaponPivot = new THREE.Group()
    scene.add(weaponPivot)
    const sword = new THREE.Mesh(makeVoxelSword(image), new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))
    sword.position.set(-4.8, 4.9, 0)
    sword.rotation.y = -.25
    sword.rotation.z = Math.PI / 2
    weaponPivot.add(sword)

    // Block shaped arm and fist meet the sword handle at the pivot.
    const sleeve = new THREE.Mesh(new THREE.BoxGeometry(5.5, 4.3, 3.5), [
      new THREE.MeshBasicMaterial({ color: '#1d696d' }), new THREE.MeshBasicMaterial({ color: '#155358' }),
      new THREE.MeshBasicMaterial({ color: '#2a898b' }), new THREE.MeshBasicMaterial({ color: '#174950' }),
      new THREE.MeshBasicMaterial({ color: '#277d7b' }), new THREE.MeshBasicMaterial({ color: '#15464a' }),
    ])
    sleeve.position.set(2.8, -3.3, -.8)
    sleeve.rotation.z = -.44
    weaponPivot.add(sleeve)
    const fist = new THREE.Mesh(new THREE.BoxGeometry(2.25, 2.1, 2.7), new THREE.MeshBasicMaterial({ color: '#aa8061' }))
    fist.position.set(.45, -.55, .1)
    fist.rotation.z = -.32
    weaponPivot.add(fist)
    // The grip is in front of the hand, as in the first person game view.
    sword.position.z = 1.55
    swordReady = true
    weaponHost.classList.add('mc-3d-ready')
    resize()
  } catch (error) {
    console.warn('3D rendering unavailable:', error)
    renderer?.dispose()
    renderer = null
  }
}

function loadWeapon() {
  const image = new Image()
  image.onload = () => initWeapon(image)
  image.src = swordUrl
}
function cameraGeometry() {
  const scale = Math.max(width / video.videoWidth, height / video.videoHeight)
  return { scale, left: (width - video.videoWidth * scale) / 2, top: (height - video.videoHeight * scale) / 2 }
}
function maskAtCenter() {
  if (!mask || !video.videoWidth || performance.now() - mask.at > 600) return 0
  const { scale, left, top } = cameraGeometry()
  const sourceX = (width / 2 - left) / scale
  const sourceY = (height / 2 - top) / scale
  const mx = clamp(Math.floor(sourceX / video.videoWidth * mask.width), 0, mask.width - 1)
  const my = clamp(Math.floor(sourceY / video.videoHeight * mask.height), 0, mask.height - 1)
  return mask.data[my * mask.width + mx] || 0
}
function updateMask(next: Omit<Mask, 'at'> | null) {
  if (!next) return
  mask = { ...next, at: performance.now() }
  if (maskCanvas.width !== next.width || maskCanvas.height !== next.height) {
    maskCanvas.width = next.width
    maskCanvas.height = next.height
  }
  const pixels = maskCtx.createImageData(next.width, next.height)
  for (let i = 0; i < next.data.length; i++) {
    const alpha = clamp((next.data[i] - .35) * 2.7, 0, 1)
    const p = i * 4
    pixels.data[p] = 239
    pixels.data[p + 1] = 35
    pixels.data[p + 2] = 42
    pixels.data[p + 3] = Math.round(alpha * 255)
  }
  maskCtx.putImageData(pixels, 0, 0)
}
function workerFailed(error: unknown) {
  console.warn('Segmentation worker unavailable; using main thread:', error)
  worker?.terminate()
  worker = null
  busy = false
  void startMainVision().then(() => setStatus('준비 완료 · 화면을 터치해 공격하세요')).catch(cause => {
    console.error('HumanSeg failed:', cause)
    setStatus('사람 인식에 실패했어요 · 검은 계속 휘두를 수 있어요', true)
  })
}
async function startWorkerVision() {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return false
  let candidate: Worker | null = null
  try {
    candidate = new Worker(new URL('./person-segmentation.worker.ts', import.meta.url), { type: 'module' })
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('Segmentation worker timed out')), 15000)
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
      if (event.data.type === 'error') workerFailed(event.data.message)
      else updateMask(event.data.mask)
    }
    candidate.onerror = event => workerFailed(event.message)
    return true
  } catch (error) { candidate?.terminate(); console.warn('Worker setup failed:', error); return false }
}
async function startMainVision() {
  const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision')
  const vision = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}wasm`)
  segmenter = await ImageSegmenter.createFromOptions(vision, {
    baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}models/selfie_segmenter.tflite`, delegate: 'CPU' },
    runningMode: 'VIDEO', outputConfidenceMasks: true, outputCategoryMask: false,
  })
}
async function startVision() { if (!await startWorkerVision()) await startMainVision() }
function processVision(now: number) {
  if (!running || !video.videoWidth || now - lastMaskAt < 110 || video.currentTime === lastVideoTime) return
  if (worker) {
    if (busy) return
    busy = true
    lastMaskAt = now
    lastVideoTime = video.currentTime
    const targetWidth = Math.min(480, video.videoWidth)
    const targetHeight = Math.round(video.videoHeight * targetWidth / video.videoWidth)
    if (captureCanvas.width !== targetWidth || captureCanvas.height !== targetHeight) {
      captureCanvas.width = targetWidth
      captureCanvas.height = targetHeight
    }
    captureCtx.drawImage(video, 0, 0, targetWidth, targetHeight)
    const currentWorker = worker
    void createImageBitmap(captureCanvas).then(bitmap => {
      if (currentWorker !== worker) { bitmap.close(); busy = false; return }
      try { currentWorker.postMessage({ type: 'frame', bitmap, timestamp: now }, [bitmap]) }
      catch (error) { bitmap.close(); workerFailed(error) }
    }).catch(workerFailed)
  } else if (segmenter) {
    lastMaskAt = now
    lastVideoTime = video.currentTime
    segmenter.segmentForVideo(video, now, result => {
      const masks = result.confidenceMasks
      const person = masks?.[masks.length - 1]
      if (person) updateMask({ data: new Float32Array(person.getAsFloat32Array()), width: person.width, height: person.height })
    })
  }
}
function attack() {
  if (!running) return
  const now = performance.now()
  if (now - swingStartedAt < SWING_MS) return
  swingStartedAt = now
  if (maskAtCenter() > .55) {
    hitStartedAt = now
    takeDamage()
  }
}
function drawHit(now: number) {
  hitCtx.clearRect(0, 0, width, height)
  const progress = (now - hitStartedAt) / HIT_MS
  if (progress < 0 || progress >= 1 || !mask || !video.videoWidth) return
  const pulse = Math.pow(1 - progress, .7) * (.7 + .3 * Math.abs(Math.cos(progress * Math.PI * 2)))
  const { scale, left, top } = cameraGeometry()
  hitCtx.save()
  hitCtx.globalAlpha = pulse * .82
  hitCtx.translate(width, 0)
  hitCtx.scale(-1, 1)
  hitCtx.drawImage(maskCanvas, left, top, video.videoWidth * scale, video.videoHeight * scale)
  hitCtx.restore()
}
function drawWeapon(now: number) {
  if (!swordReady || !renderer || !scene || !camera || !weaponPivot) return
  const elapsed = now - swingStartedAt
  const t = clamp(elapsed / SWING_MS, 0, 1)
  const swing = elapsed >= 0 && elapsed < SWING_MS ? Math.sin(Math.sqrt(t) * Math.PI) : 0
  const recoil = elapsed >= 0 && elapsed < SWING_MS ? Math.sin(t * t * Math.PI) : 0
  const viewWidth = 9 * width / height
  const idle = Math.sin(now * .0027) * .04
  weaponPivot.position.set(viewWidth * .34 - recoil * viewWidth * .13, -2.9 + idle + swing * 2.9, swing * 1.2)
  weaponPivot.rotation.set(-swing * .58, swing * .56, swing * .75)
  renderer.render(scene, camera)
}
function frame(now: number) {
  requestAnimationFrame(frame)
  if (document.hidden || now - lastFrameAt < 1000 / 45) return
  lastFrameAt = now
  try { processVision(now) } catch (error) {
    console.error('HumanSeg processing failed:', error)
    segmenter?.close()
    segmenter = null
    setStatus('사람 인식 오류 · 검은 계속 휘두를 수 있어요', true)
  }
  drawHit(now)
  drawWeapon(now)
}
async function startCamera() {
  if (loading || running) return
  if (!navigator.mediaDevices?.getUserMedia) { setStatus('카메라를 사용할 수 없는 브라우저입니다', true); return }
  loading = true
  startButton.disabled = true
  startButton.textContent = '준비 중...'
  setStatus('카메라를 연결하고 있어요')
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } } })
    video.srcObject = stream
    await video.play()
    running = true
    app.classList.add('camera-running')
    setStatus('HumanSeg 모델을 준비하고 있어요')
    try { await startVision(); setStatus('준비 완료 · 화면을 터치해 공격하세요') }
    catch (error) { console.error('HumanSeg startup failed:', error); setStatus('사람 인식에 실패했어요 · 검은 계속 휘두를 수 있어요', true) }
  } catch (error) {
    console.error('Camera startup failed:', error)
    setStatus(error instanceof DOMException && error.name === 'NotAllowedError' ? '카메라 권한을 허용해 주세요' : '카메라를 시작하지 못했어요', true)
    stream?.getTracks().forEach(track => track.stop())
    stream = null
    video.srcObject = null
    running = false
    app.classList.remove('camera-running')
    startButton.disabled = false
    startButton.textContent = '다시 시도'
  } finally { loading = false }
}

startButton.addEventListener('click', startCamera)
app.addEventListener('pointerdown', event => {
  if ((event.target as HTMLElement).closest('button, a')) return
  attack()
})
window.addEventListener('keydown', event => { if (event.code === 'Space' && running) { event.preventDefault(); if (!event.repeat) attack() } })
window.addEventListener('pagehide', () => { stream?.getTracks().forEach(track => track.stop()); worker?.terminate(); segmenter?.close(); renderer?.dispose(); if (healTimer !== null) window.clearInterval(healTimer) })
document.addEventListener('visibilitychange', () => {
  if (!stream) return
  for (const track of stream.getVideoTracks()) track.enabled = !document.hidden
  if (document.hidden) video.pause()
  else if (running) void video.play().catch(error => setStatus(`카메라를 다시 시작하지 못했어요: ${String(error)}`, true))
})
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(app)
else window.addEventListener('resize', resize)
resize()
loadWeapon()
requestAnimationFrame(frame)
