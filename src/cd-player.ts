import './cd-player.css'
import { authorizeSpotify, disconnectSpotify, hasSpotifySession, readSpotifyCallback, readSpotifyClientId, spotifySession } from './spotify'

type Session = NonNullable<Awaited<ReturnType<typeof spotifySession>>>

const cd = document.querySelector<HTMLElement>('.cd-player')!
const toggle = document.querySelector<HTMLButtonElement>('#cd-toggle')!
const caption = document.querySelector<HTMLElement>('#cd-caption')!
const panel = document.querySelector<HTMLElement>('#cd-panel')!
const status = document.querySelector<HTMLElement>('#cd-status')!
const connectControls = document.querySelector<HTMLElement>('#cd-connect-controls')!
const connect = document.querySelector<HTMLButtonElement>('#cd-connect')!
const loopback = document.querySelector<HTMLAnchorElement>('#cd-local-link')!
const disconnect = document.querySelector<HTMLButtonElement>('#cd-disconnect')!
const library = document.querySelector<HTMLElement>('#cd-library')!
const playlists = document.querySelector<HTMLSelectElement>('#cd-playlists')!
const playlistLink = document.querySelector<HTMLAnchorElement>('#cd-playlist-link')!
const play = document.querySelector<HTMLButtonElement>('#cd-play')!
const pause = document.querySelector<HTMLButtonElement>('#cd-pause')!
const next = document.querySelector<HTMLButtonElement>('#cd-next')!
const more = document.querySelector<HTMLButtonElement>('#cd-more')!
const retry = document.querySelector<HTMLButtonElement>('#cd-retry')!
const track = document.querySelector<HTMLElement>('#cd-track')!
const trackLink = document.querySelector<HTMLAnchorElement>('#cd-track-link')!
const artist = document.querySelector<HTMLElement>('#cd-artist')!
const cover = document.querySelector<HTMLImageElement>('#cd-cover')!
const explicit = document.querySelector<HTMLElement>('#cd-explicit')!

let session: Session | null = null
let player: Spotify.Player | null = null
let playback: Spotify.PlaybackState | null = null
let deviceId: string | null = null
let nextOffset: number | null = 0
let trackUri: string | undefined
let sdkRequest: Promise<typeof Spotify> | undefined
let readyTimer: number | undefined
let retryAction: (() => Promise<void>) | undefined
let connecting = false
let loadingLibrary = false
let playbackPending = false

function setPanel(open: boolean) {
  panel.hidden = !open
  toggle.setAttribute('aria-expanded', String(open))
}

function showStatus(text: string) {
  if (status.textContent !== text) status.textContent = text
}

function messageFor(error: unknown, fallback: string) {
  return error instanceof Error && error.name === 'Error' ? error.message : fallback
}

function updateControls() {
  const playing = Boolean(playback && !playback.paused)
  const ready = Boolean(player && deviceId && !playbackPending)
  cd.toggleAttribute('data-playing', playing)
  caption.textContent = playing ? '재생 중' : session ? '내 플레이리스트' : 'Spotify 연결'
  playlists.disabled = !playlists.length
  play.disabled = !ready || !playlists.value
  pause.disabled = !ready || !playback
  pause.textContent = playback?.paused ? '재개' : '일시정지'
  next.disabled = !ready || !playback || Boolean(playback.disallows?.skipping_next)
  more.hidden = nextOffset === null || !playlists.length
  more.disabled = loadingLibrary
  playlistLink.hidden = !playlists.value
  if (playlists.value) playlistLink.href = `https://open.spotify.com/playlist/${playlists.value}`
  else playlistLink.removeAttribute('href')
}

function showTrack(state: Spotify.PlaybackState | null) {
  const current = state?.track_window?.current_track
  if (trackUri === current?.uri) return
  trackUri = current?.uri
  explicit.hidden = true
  track.hidden = !current
  if (!current) {
    cover.removeAttribute('src')
    cover.hidden = true
    trackLink.textContent = ''
    trackLink.removeAttribute('href')
    artist.textContent = ''
    return
  }

  trackLink.textContent = current.name
  artist.textContent = current.artists?.map(item => item.name).join(', ') || current.album?.name || ''
  const ids = /^spotify:(track|episode):([a-z\d]+)$/i.exec(current.uri)
  if (ids) trackLink.href = `https://open.spotify.com/${ids[1]}/${ids[2]}`
  else trackLink.removeAttribute('href')
  const artwork = current.album?.images?.[0]?.url
  cover.hidden = !artwork || !/^https:\/\/[\w.-]+\.(?:scdn\.co|spotifycdn\.com)\//i.test(artwork)
  if (!cover.hidden && artwork) cover.src = artwork
  else cover.removeAttribute('src')

  if (ids && session) {
    const uri = current.uri
    void session.isExplicit(ids[1] === 'episode' ? 'episodes' : 'tracks', ids[2]).then(flag => {
      if (trackUri === uri) explicit.hidden = !flag
    }).catch(() => {})
  }
}

function stopPlayer() {
  window.clearTimeout(readyTimer)
  const active = player
  player = null
  deviceId = null
  playback = null
  active?.disconnect()
  showTrack(null)
  updateControls()
}

function loadSdk() {
  if (window.Spotify?.Player) return Promise.resolve(window.Spotify)
  sdkRequest ??= new Promise<typeof Spotify>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://sdk.scdn.co/spotify-player.js'
    const fail = () => {
      window.clearTimeout(timeout)
      script.remove()
      reject(new Error('Spotify 플레이어를 불러오지 못했어요. 다시 연결해 주세요.'))
    }
    const timeout = window.setTimeout(fail, 15_000)
    window.onSpotifyWebPlaybackSDKReady = () => {
      window.clearTimeout(timeout)
      resolve(window.Spotify)
    }
    script.addEventListener('error', fail, { once: true })
    document.head.append(script)
  }).catch(error => {
    sdkRequest = undefined
    throw error
  })
  return sdkRequest
}

async function startPlayer() {
  const linked = session
  if (!linked) return
  stopPlayer()
  retry.hidden = true
  showStatus('Spotify 재생 기기를 연결하는 중이에요…')

  const fail = (error: string) => {
    stopPlayer()
    showStatus(error)
    retryAction = startPlayer
    retry.hidden = false
  }

  try {
    const sdk = await loadSdk()
    if (session !== linked) return
    const current = new sdk.Player({
      name: 'Snow CD 플레이어',
      getOAuthToken(callback) {
        void linked.accessToken().then(callback).catch(error => {
          if (player === current) fail(messageFor(error, 'Spotify에 다시 연결해 주세요.'))
        })
      },
      volume: 0.5,
    })
    player = current
    current.addListener('ready', ({ device_id }) => {
      if (player !== current) return
      window.clearTimeout(readyTimer)
      deviceId = device_id
      showStatus('플레이리스트를 골라 재생하세요.')
      updateControls()
    })
    current.addListener('not_ready', () => {
      if (player === current) fail('Spotify 재생 기기 연결이 끊겼어요. 다시 연결해 주세요.')
    })
    current.addListener('player_state_changed', state => {
      if (player !== current) return
      playback = state
      showTrack(state)
      updateControls()
    })
    current.addListener('account_error', () => {
      if (player === current) fail('브라우저 재생에는 Spotify Premium 계정이 필요해요.')
    })
    current.addListener('initialization_error', () => {
      if (player === current) fail('이 브라우저에서 Spotify 재생 기기를 시작할 수 없어요. Spotify에서 목록을 열 수 있습니다.')
    })
    current.addListener('authentication_error', () => {
      if (player === current) fail('Spotify 재생 권한을 확인하지 못했어요. 연결을 해제한 뒤 다시 로그인해 주세요.')
    })
    current.addListener('playback_error', () => {
      if (player === current) showStatus('Spotify가 이 곡을 재생하지 못했어요. 다른 목록을 선택해 보세요.')
    })
    current.addListener('autoplay_failed', () => {
      if (player === current) showStatus('브라우저가 재생을 멈췄어요. 재생 버튼을 다시 눌러 주세요.')
    })
    const failure = '재생 기기를 연결하지 못했어요. 다시 연결해 주세요.'
    readyTimer = window.setTimeout(() => { if (player === current) fail(failure) }, 18_000)
    if (!await current.connect() && player === current) fail(failure)
  } catch (error) {
    if (session === linked) fail(messageFor(error, 'Spotify 재생 기기를 연결하지 못했어요.'))
  }
}

async function loadPlaylists() {
  const linked = session
  if (!linked || nextOffset === null || loadingLibrary) return
  loadingLibrary = true
  retry.hidden = true
  updateControls()
  showStatus('플레이리스트를 불러오는 중이에요…')

  try {
    const firstPage = nextOffset === 0
    const page = await linked.playlists(nextOffset)
    if (linked !== session) return
    nextOffset = page.nextOffset
    const loaded = new Set(Array.from(playlists.options, option => option.value))
    for (const item of page.items) if (!loaded.has(item.id)) playlists.add(new Option(item.name, item.id))
    showStatus(playlists.length ? '플레이리스트를 골라 재생하세요.' : 'Spotify에 저장된 플레이리스트가 없어요.')
    if (firstPage && playlists.length) void startPlayer()
  } catch (error) {
    if (linked !== session) return
    showStatus(messageFor(error, '플레이리스트를 불러오지 못했어요. 다시 시도해 주세요.'))
    retryAction = loadPlaylists
    retry.hidden = false
  } finally {
    if (linked === session) {
      loadingLibrary = false
      updateControls()
    }
  }
}

async function openSpotify(interactive: boolean, callback: ReturnType<typeof readSpotifyCallback> = null) {
  if (connecting || session) return
  connecting = true
  connectControls.hidden = true
  connect.disabled = true
  showStatus('Spotify 연결을 준비하는 중이에요…')

  try {
    const clientId = await readSpotifyClientId()
    if (!clientId) {
      showStatus('Spotify 앱 연결 설정을 기다리고 있어요.')
      return
    }
    if (location.hostname === 'localhost') {
      const url = new URL(location.href)
      url.hostname = '127.0.0.1'
      loopback.href = url.href
      loopback.hidden = false
      showStatus('로컬 Spotify 로그인은 127.0.0.1에서 시작해 주세요.')
      return
    }
    const linked = await spotifySession(clientId, callback)
    if (!linked) {
      if (interactive) await authorizeSpotify(clientId)
      else showStatus('Spotify에 연결하면 내 플레이리스트를 볼 수 있어요.')
      return
    }
    session = linked
    disconnect.hidden = false
    library.hidden = false
    await loadPlaylists()
  } catch (error) {
    showStatus(messageFor(error, 'Spotify에 연결하지 못했어요. 다시 시도해 주세요.'))
  } finally {
    connecting = false
    connect.disabled = false
    connectControls.hidden = Boolean(session)
    updateControls()
  }
}

async function control(action: (current: Spotify.Player, linked: Session, target: string) => Promise<void>) {
  const current = player
  const linked = session
  const target = deviceId
  if (!current || !linked || !target || playbackPending) return
  playbackPending = true
  updateControls()

  try {
    await action(current, linked, target)
    if (player === current) showStatus('')
  } catch (error) {
    if (player === current) showStatus(messageFor(error, '재생을 제어하지 못했어요. 다시 시도해 주세요.'))
  } finally {
    playbackPending = false
    updateControls()
  }
}

toggle.addEventListener('click', () => {
  const open = panel.hasAttribute('hidden')
  setPanel(open)
  if (open && !session) void openSpotify(true)
})
connect.addEventListener('click', () => void openSpotify(true))
disconnect.addEventListener('click', () => {
  if (session) session.disconnect()
  else disconnectSpotify()
  session = null
  stopPlayer()
  playlists.replaceChildren()
  nextOffset = 0
  loadingLibrary = false
  library.hidden = true
  disconnect.hidden = true
  connectControls.hidden = false
  showStatus('Spotify 연결을 해제했어요.')
  connect.focus()
  updateControls()
})
playlists.addEventListener('change', updateControls)
more.addEventListener('click', () => void loadPlaylists())
retry.addEventListener('click', () => void retryAction?.())
play.addEventListener('click', () => {
  const playlistId = playlists.value
  if (!playlistId) return
  void control(async (current, linked, target) => {
    await current.activateElement()
    await linked.play(playlistId, target)
  })
})
pause.addEventListener('click', () => {
  void control(async current => {
    if (playback?.paused) await current.activateElement()
    await current.togglePlay()
  })
})
next.addEventListener('click', () => void control(current => current.nextTrack()))
window.addEventListener('pagehide', stopPlayer)
window.addEventListener('pageshow', event => { if (event.persisted && session && playlists.length) void startPlayer() })

const callback = readSpotifyCallback()
if (callback || hasSpotifySession()) {
  setPanel(true)
  void openSpotify(false, callback)
}
