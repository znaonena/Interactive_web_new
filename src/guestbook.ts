import '@fontsource/nanum-pen-script/400.css'
import './guestbook.css'
import { createClient } from '@supabase/supabase-js'
import type { SupabaseClient } from '@supabase/supabase-js'

type Entry = { id: string; name: string; message: string; created_at: string }
type Draft = Pick<Entry, 'id' | 'name' | 'message'>
type Database = {
  public: {
    Tables: {
      guestbook_entries: { Row: Entry; Insert: Draft; Update: never; Relationships: [] }
    }
    Views: Record<never, never>
    Functions: Record<never, never>
  }
}

const TABLE = 'guestbook_entries'
const PAGE_SIZE = 18
const CONFIG_URL = new URL('./guestbook-config.json', window.location.href)
const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })

const form = document.querySelector<HTMLFormElement>('#guestbook-form')!
const fields = document.querySelector<HTMLFieldSetElement>('#composer-fields')!
const author = document.querySelector<HTMLInputElement>('#author')!
const message = document.querySelector<HTMLTextAreaElement>('#message')!
const submit = document.querySelector<HTMLButtonElement>('#submit-note')!
const formStatus = document.querySelector<HTMLParagraphElement>('#form-status')!
const boardStatus = document.querySelector<HTMLParagraphElement>('#board-status')!
const notes = document.querySelector<HTMLUListElement>('#notes')!
const reload = document.querySelector<HTMLButtonElement>('#reload-notes')!
const older = document.querySelector<HTMLButtonElement>('#older-notes')!

async function connect() {
  const response = await fetch(CONFIG_URL, { cache: 'no-cache' })
  if (!response.ok) throw new Error(`설정 파일을 읽을 수 없습니다 (${response.status}).`)

  const config = await response.json()
  if (typeof config.supabaseUrl !== 'string' || typeof config.supabasePublishableKey !== 'string') {
    throw new Error('Supabase 설정 파일의 키 이름과 값 형식을 확인해 주세요.')
  }

  const projectUrl = config.supabaseUrl.trim()
  const key = config.supabasePublishableKey.trim()
  if (!projectUrl || !key) return null

  const url = new URL(projectUrl)
  if (url.protocol !== 'https:' || url.username || url.password || !/^sb_publishable_[\w-]+$/.test(key)) {
    throw new Error('Supabase Project URL과 Publishable key가 필요합니다.')
  }

  return createClient<Database>(url.href, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}

function setFormStatus(text: string, error = false) {
  formStatus.textContent = text
  formStatus.toggleAttribute('data-error', error)
}

function makeNote(entry: Entry, animate: boolean) {
  const note = document.createElement('li')
  note.className = animate ? 'note note-arriving' : 'note'
  note.dataset.color = String(parseInt(entry.id[0], 16) % 4)
  note.dataset.id = entry.id

  const text = document.createElement('p')
  text.className = 'note-message'
  text.textContent = entry.message

  const signature = document.createElement('div')
  const name = document.createElement('strong')
  name.className = 'note-author'
  name.textContent = entry.name

  const date = document.createElement('time')
  date.className = 'note-date'
  date.dateTime = entry.created_at
  date.textContent = dateFormat.format(new Date(entry.created_at))

  signature.append(name, date)
  note.append(text, signature)
  return note
}

function startGuestbook(client: SupabaseClient<Database>) {
  const entries = new Map<string, { entry: Entry; note: HTMLLIElement }>()
  let cursor: Entry | undefined
  let latestEntryId: string | undefined
  let hasLoaded = false
  let latestRequest = 0
  let loadingLatest = false
  let loadingOlder = false
  let latestFailed = false
  let olderFailed = false
  let liveAvailable = true
  let draft: Draft | undefined

  function updateBoard() {
    if (latestFailed) boardStatus.textContent = '방명록을 불러오지 못했어요. 다시 시도해 주세요.'
    else if (olderFailed) boardStatus.textContent = '이전 방명록을 불러오지 못했어요. 다시 시도해 주세요.'
    else if (!hasLoaded && !entries.size) boardStatus.textContent = '방명록을 불러오는 중이에요.'
    else if (!entries.size) boardStatus.textContent = '아직 붙은 메모가 없어요. 첫 방명록을 남겨 주세요.'
    else boardStatus.textContent = ''

    reload.hidden = !latestFailed && liveAvailable
    reload.disabled = loadingLatest
    older.hidden = !cursor
    older.disabled = loadingOlder || loadingLatest
    older.textContent = loadingOlder ? '불러오는 중…' : '이전 방명록 더 보기'
  }

  function showEntry(entry: Entry, animate = false) {
    const existing = entries.get(entry.id)
    if (existing) return existing.note

    // Keep the order stable when the initial query, the insert response, and Realtime overlap.
    const entryTime = Date.parse(entry.created_at)
    const next = Array.from(notes.children).find(child => {
      const current = entries.get(child.getAttribute('data-id')!)!.entry
      const difference = entryTime - Date.parse(current.created_at)
      return difference > 0 || (difference === 0 && entry.id > current.id)
    })

    const note = makeNote(entry, animate)
    notes.insertBefore(note, next ?? null)
    entries.set(entry.id, { entry, note })
    return note
  }

  function queryPage() {
    return client.from(TABLE)
      .select('*')
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(PAGE_SIZE + 1)
      .abortSignal(AbortSignal.timeout(15_000))
  }

  function showPage(page: Entry[], updateCursor = true) {
    const visible = page.slice(0, PAGE_SIZE)
    visible.forEach(entry => showEntry(entry))
    if (updateCursor) cursor = page.length > PAGE_SIZE ? visible.at(-1) : undefined
  }

  async function loadLatest() {
    const request = ++latestRequest
    loadingLatest = true
    latestFailed = false
    updateBoard()

    try {
      const { data, error } = await queryPage()
      if (request !== latestRequest) return
      if (error) throw error
      const overlaps = data.some(entry => entry.id === latestEntryId)
      showPage(data, !overlaps)
      latestEntryId = data[0]?.id
      hasLoaded = true
      olderFailed = false
    } catch (error) {
      if (request !== latestRequest) return
      latestFailed = true
      console.error('방명록 조회 실패', error)
    } finally {
      if (request === latestRequest) {
        loadingLatest = false
        updateBoard()
      }
    }
  }

  async function loadOlder() {
    if (!cursor || loadingLatest || loadingOlder) return

    const { created_at: date, id } = cursor
    const request = latestRequest
    loadingOlder = true
    olderFailed = false
    updateBoard()

    try {
      const { data, error } = await queryPage()
        .or(`created_at.lt.${date},and(created_at.eq.${date},id.lt.${id})`)
      if (request !== latestRequest) return
      if (error) throw error
      showPage(data)
    } catch (error) {
      if (request !== latestRequest) return
      olderFailed = true
      console.error('이전 방명록 조회 실패', error)
    } finally {
      loadingOlder = false
      updateBoard()
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault()
    if (submit.disabled) return

    const name = author.value.trim()
    const text = message.value.trim()
    if (!name || !text) {
      setFormStatus('이름과 하고 싶은 말을 모두 입력해 주세요.', true)
      const invalidField = !name ? author : message
      invalidField.focus()
      return
    }

    // Retain the same ID when retrying an unchanged note after a connection failure.
    if (draft?.name !== name || draft?.message !== text) draft = { id: crypto.randomUUID(), name, message: text }
    const pending = draft
    submit.disabled = true
    author.readOnly = message.readOnly = true
    setFormStatus('칠판에 메모를 붙이는 중이에요…')

    try {
      let result = await client.from(TABLE).insert(pending).select()
        .abortSignal(AbortSignal.timeout(15_000)).single()

      if (result.error?.code === '23505') {
        // The first request may have reached the database even if its response was lost.
        result = await client.from(TABLE).select().eq('id', pending.id)
          .eq('name', name).eq('message', text).abortSignal(AbortSignal.timeout(15_000)).single()
      }

      const entry = entries.get(pending.id)?.entry ?? result.data
      if (!entry) throw result.error ?? new Error('작성한 메모를 확인할 수 없습니다.')

      const note = showEntry(entry, true)
      draft = undefined
      form.reset()
      setFormStatus('메모를 칠판에 붙였어요.')
      updateBoard()
      if (note.getBoundingClientRect().bottom > window.innerHeight) {
        const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
        note.scrollIntoView({ block: 'start', behavior })
      }
    } catch (error) {
      console.error('방명록 작성 실패', error)
      setFormStatus('메모를 저장하지 못했어요. 잠시 후 다시 시도해 주세요.', true)
    } finally {
      submit.disabled = false
      author.readOnly = message.readOnly = false
    }
  })

  reload.addEventListener('click', loadLatest)
  older.addEventListener('click', loadOlder)
  fields.disabled = false
  void loadLatest()

  client.channel('guestbook', { config: { postgres_changes_options: { wait: true } } })
    .on<Entry>('postgres_changes', { event: 'INSERT', schema: 'public', table: TABLE }, ({ new: entry }) => {
      showEntry(entry, true)
      updateBoard()
    })
    .subscribe(status => {
      liveAvailable = status === 'SUBSCRIBED'
      if (liveAvailable) void loadLatest()
      else updateBoard()
    })

  function refreshWithoutRealtime() {
    if (!liveAvailable && !loadingLatest && !document.hidden) void loadLatest()
  }
  window.addEventListener('online', refreshWithoutRealtime)
  document.addEventListener('visibilitychange', refreshWithoutRealtime)
  window.setInterval(refreshWithoutRealtime, 30_000)
}

connect().then(client => {
  if (client) {
    startGuestbook(client)
    return
  }

  setFormStatus('Supabase 연결 설정을 완료하면 메모를 작성할 수 있어요.')
  boardStatus.textContent = 'Supabase 프로젝트 주소와 공개 키가 필요해요.'
}).catch(error => {
  console.error('방명록 연결 실패', error)
  const notice = '방명록 연결 설정을 확인해 주세요.'
  setFormStatus(notice, true)
  boardStatus.textContent = '방명록에 연결할 수 없어요.'
})
