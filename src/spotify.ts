const siteRoot = new URL(import.meta.env.BASE_URL, location.href)
const authorizationKey = `snow.spotify.authorization:${siteRoot.pathname}`
const sessionKey = `snow.spotify.session:${siteRoot.pathname}`
const scopes = [
  'streaming', 'user-read-email', 'user-read-private',
  'playlist-read-private', 'playlist-read-collaborative', 'user-modify-playback-state',
]

type Authorization = { state: string; verifier: string; clientId: string; createdAt: number }
type Tokens = { access: string; refresh: string; expiresAt: number }
type Session = Tokens & { clientId: string }
type Playlist = { id: string; name: string }
type PlaylistPage = { items: Array<Playlist | null>; next: string | null }

function readStorage<T>(key: string): T | null {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export async function readSpotifyClientId() {
  const url = new URL('spotify-config.json', siteRoot)
  const response = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error('Spotify 설정을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.')
  const config = await response.json()
  const clientId = typeof config.clientId === 'string' ? config.clientId.trim() : ''
  if (clientId && !/^[a-f\d]{32}$/i.test(clientId)) throw new Error('Spotify 앱의 Client ID를 확인해 주세요.')
  return clientId
}

export async function authorizeSpotify(clientId: string) {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)))
  const state = base64Url(crypto.getRandomValues(new Uint8Array(24)))
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const attempt: Authorization = { verifier, state, clientId, createdAt: Date.now() }
  sessionStorage.setItem(authorizationKey, JSON.stringify(attempt))

  const url = new URL('https://accounts.spotify.com/authorize')
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: siteRoot.href,
    code_challenge_method: 'S256',
    code_challenge: base64Url(new Uint8Array(hash)),
    state,
    scope: scopes.join(' '),
  }).toString()
  location.assign(url)
}

export function readSpotifyCallback() {
  const url = new URL(location.href)
  const params = url.searchParams
  if (!params.has('state') || (!params.has('code') && !params.has('error'))) return null

  const callback = { code: params.get('code'), state: params.get('state'), error: params.get('error') }
  for (const key of ['code', 'state', 'error', 'error_description']) params.delete(key)
  history.replaceState(history.state, '', url)
  return callback
}

async function requestTokens(fields: Record<string, string>, previousRefresh?: string): Promise<Tokens> {
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    body: new URLSearchParams(fields),
    signal: AbortSignal.timeout(12_000),
  })
  if (response.status === 400 || response.status === 401) {
    sessionStorage.removeItem(sessionKey)
    throw new Error('Spotify 연결이 만료됐거나 앱 설정이 바뀌었어요. 다시 연결해 주세요.')
  }
  if (!response.ok) throw new Error('Spotify에서 로그인 정보를 받지 못했어요. 다시 시도해 주세요.')

  const result = await response.json()
  const refresh = result.refresh_token ?? previousRefresh
  if (typeof result.access_token !== 'string' || typeof refresh !== 'string' || !Number.isFinite(result.expires_in)) {
    throw new Error('Spotify 로그인 응답을 확인할 수 없어요. 다시 연결해 주세요.')
  }
  return { access: result.access_token, refresh, expiresAt: Date.now() + result.expires_in * 1000 }
}

export function hasSpotifySession() {
  return Boolean(readStorage<Session>(sessionKey)?.refresh)
}

export function disconnectSpotify() {
  sessionStorage.removeItem(authorizationKey)
  sessionStorage.removeItem(sessionKey)
}

export async function spotifySession(clientId: string, callback: ReturnType<typeof readSpotifyCallback>) {
  let tokens = readStorage<Session>(sessionKey)
  if (callback) {
    const attempt = readStorage<Authorization>(authorizationKey)
    sessionStorage.removeItem(authorizationKey)
    if (!attempt || callback.state !== attempt.state || attempt.clientId !== clientId || Date.now() - attempt.createdAt > 900_000) {
      throw new Error('Spotify 연결 요청을 확인할 수 없어요. 다시 연결해 주세요.')
    }
    if (callback.error === 'access_denied') throw new Error('Spotify 연결을 취소했어요.')
    if (!callback.code || callback.error) throw new Error('Spotify 로그인을 마치지 못했어요. 다시 연결해 주세요.')

    const received = await requestTokens({
      grant_type: 'authorization_code', client_id: clientId, code: callback.code,
      redirect_uri: siteRoot.href, code_verifier: attempt.verifier,
    })
    tokens = { ...received, clientId }
    sessionStorage.setItem(sessionKey, JSON.stringify(tokens))
  }

  if (!tokens?.refresh || tokens.clientId !== clientId) return null

  let current = tokens
  let refreshing: Promise<string> | undefined
  let disconnected = false

  async function accessToken(rejected?: string) {
    if (disconnected) throw new Error('Spotify에 다시 연결해 주세요.')
    if (current.access && current.access !== rejected && current.expiresAt - Date.now() > 60_000) return current.access

    refreshing ??= requestTokens({ grant_type: 'refresh_token', client_id: clientId, refresh_token: current.refresh }, current.refresh)
      .then(updated => {
        if (disconnected) throw new Error('Spotify에 다시 연결해 주세요.')
        current = { ...updated, clientId }
        sessionStorage.setItem(sessionKey, JSON.stringify(current))
        return current.access
      })
      .finally(() => { refreshing = undefined })
    return refreshing
  }

  async function request(path: string, init: RequestInit = {}) {
    const url = new URL(`https://api.spotify.com/v1/${path}`)
    const send = (token: string) => {
      if (disconnected) throw new Error('Spotify에 다시 연결해 주세요.')
      const headers = new Headers(init.headers)
      headers.set('Authorization', `Bearer ${token}`)
      return fetch(url, { ...init, headers, redirect: 'error', signal: AbortSignal.timeout(12_000) })
    }
    const token = await accessToken()
    let response = await send(token)
    if (response.status === 401) response = await send(await accessToken(token))
    if (response.status === 403) throw new Error('Spotify Premium 계정과 앱에 등록된 사용자 권한을 확인해 주세요.')
    if (response.status === 429) throw new Error('Spotify 요청이 많아요. 잠시 후 다시 시도해 주세요.')
    return response
  }

  return {
    accessToken,
    async playlists(offset: number) {
      const response = await request(`me/playlists?limit=24&offset=${offset}`)
      if (!response.ok) throw new Error('플레이리스트를 불러오지 못했어요. Spotify에 다시 연결해 주세요.')
      const data = await response.json() as PlaylistPage
      const items = data.items.filter((item): item is Playlist => Boolean(item && /^[a-z\d]+$/i.test(item.id) && typeof item.name === 'string'))
      return { items, nextOffset: data.next && data.items.length ? offset + data.items.length : null }
    },
    async play(playlistId: string, deviceId: string) {
      const response = await request(`me/player/play?device_id=${encodeURIComponent(deviceId)}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ context_uri: `spotify:playlist:${playlistId}` }),
      })
      if (!response.ok) throw new Error('재생을 시작하지 못했어요. CD 플레이어를 다시 연결해 보세요.')
    },
    async isExplicit(type: 'tracks' | 'episodes', trackId: string) {
      const response = await request(`${type}/${encodeURIComponent(trackId)}`)
      return response.ok && (await response.json()).explicit === true
    },
    disconnect() {
      disconnected = true
      disconnectSpotify()
    },
  }
}
