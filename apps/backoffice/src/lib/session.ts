import { ApiError, type Api, type AuthData, type User } from '@mandalika/api'
import type { authStore } from '../api'
import { ALLOWED_ROLES, applyRefreshedSession } from './sessionRefresh'

/** The signed-in session, shared by all tabs of this browser. */
export const SESSION_KEY = 'mandalika.backoffice.session'
/** Written by "Keluar" only: tells the other tabs of the same user to sign out. */
export const SIGNED_OUT_KEY = 'mandalika.backoffice.signedOut'
// A copy for tabs that still run the previous version; read only when there is no record.
const OLD_REFRESH_KEY = 'mandalika.backoffice.refresh'
const OLD_DATE_KEY = 'mandalika.backoffice.loginDate'

export const RESUME_TIMEOUT_MS = 15_000
const RETRY_STEPS_MS = [5_000, 10_000, 20_000, 30_000]
const MAX_SERVER_PAUSE_MS = 60_000
const END_RETRY_MS = 10_000
const END_RETRIES = 2

/** `waiting`: a stored session that the server has not judged yet. */
export type SessionPhase = 'loading' | 'waiting' | 'ready'

interface SessionRecord {
  /** null = read from the old keys, which do not say whose session it is. */
  userId: string | null
  refresh: string
  /** The sign-in day; a renewal keeps it. */
  loginDate: string
}

export interface SessionDeps {
  store: typeof authStore
  api: Pick<Api, 'login' | 'refresh' | 'logout'>
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
  today: () => string
  setUser: (u: User | null) => void
  setPhase: (p: SessionPhase) => void
  clearCaches: () => void
}

/** Only a 401 from the server ends a session; no answer, 429 and 5xx say nothing about it. */
const isRefused = (e: unknown) => e instanceof ApiError && e.kind === 'http' && e.status === 401
const serverPauseOf = (e: unknown) => Math.min((e instanceof ApiError ? e.retryAfterMs : 0) ?? 0, MAX_SERVER_PAUSE_MS)

/** The session of one tab: kept in step with the other tabs through the shared storage. */
export function createSession(deps: SessionDeps) {
  const { store, api, storage, today, setUser, setPhase, clearCaches } = deps
  let loginDate = ''
  /** Keys handed to the client since its last verdict. More than one = unclear which one was judged. */
  let offered = new Set<string>()
  let seenSignOut = storage.getItem(SIGNED_OUT_KEY)
  let timer: ReturnType<typeof setTimeout> | undefined
  let tries = 0
  let waiting = false
  let run = 0

  function read(): SessionRecord | null {
    try {
      const r = JSON.parse(storage.getItem(SESSION_KEY) ?? 'null') as SessionRecord | null
      if (r && typeof r.refresh === 'string' && r.refresh) return r
    } catch {
      // Unreadable: treat as absent.
    }
    const refresh = storage.getItem(OLD_REFRESH_KEY)
    return refresh ? { userId: null, refresh, loginDate: storage.getItem(OLD_DATE_KEY) ?? '' } : null
  }
  function write(r: SessionRecord) {
    storage.setItem(SESSION_KEY, JSON.stringify(r))
    storage.setItem(OLD_REFRESH_KEY, r.refresh)
    storage.setItem(OLD_DATE_KEY, r.loginDate)
  }
  function removeAll() {
    for (const k of [SESSION_KEY, OLD_REFRESH_KEY, OLD_DATE_KEY]) storage.removeItem(k)
  }
  /** Removes the stored session only where it still holds exactly this key. */
  function removeKey(key: string) {
    const r = read()
    if (r && r.userId !== null && r.refresh === key) storage.removeItem(SESSION_KEY)
    if (storage.getItem(OLD_REFRESH_KEY) === key) {
      storage.removeItem(OLD_REFRESH_KEY)
      storage.removeItem(OLD_DATE_KEY)
    }
  }
  /** Saves a renewed key only over the key it came from, or where nothing is stored. */
  function saveOver(key: string | null, next: SessionRecord) {
    const r = read()
    if (!r || r.userId === null || r.refresh === key) write(next)
  }

  /** This tab's key, after taking over a newer one that another tab stored for the same user. */
  function currentKey(): string | null {
    if (store.refresh === null) return null
    const r = read()
    if (r && r.userId !== null && r.userId === store.userId) {
      store.refresh = r.refresh
      loginDate = r.loginDate
    }
    return store.refresh
  }
  function offerRefresh(): string | null {
    const key = currentKey()
    if (key) offered.add(key)
    return key
  }
  function takeOffered() {
    const keys = [...offered]
    offered = new Set()
    return { any: keys.length > 0, key: keys.length === 1 ? keys[0]! : null }
  }

  /** Whether `raw`, a sign-out signal, ends this tab; by default the one stored last. */
  function signedOutElsewhere(raw = storage.getItem(SIGNED_OUT_KEY)): boolean {
    if (raw === null || raw === seenSignOut || store.refresh === null) return false
    let userId: string | null = null
    try {
      userId = (JSON.parse(raw) as { userId?: string | null } | null)?.userId ?? null
    } catch {
      // Unreadable: applies to everyone.
    }
    return userId === null || store.userId === null || userId === store.userId
  }

  function stopRetry() {
    clearTimeout(timer)
    waiting = false
    tries = 0
    run++
  }
  /** Ends the session in this tab only: its memory, never the shared storage. */
  function leave() {
    stopRetry()
    store.access = null
    store.refresh = null
    store.userId = null
    loginDate = ''
    offered = new Set()
    clearCaches()
    setUser(null)
    setPhase('ready')
  }
  function endOnServer(key: string, left = END_RETRIES) {
    api.logout(key).catch((e: unknown) => {
      if (left > 0) setTimeout(() => endOnServer(key, left - 1), Math.max(END_RETRY_MS, serverPauseOf(e)))
    })
  }

  function onTokens(d: AuthData) {
    const { any, key } = takeOffered()
    if (signedOutElsewhere()) return leave()
    if (!any) return // the session ended while this refresh was running
    applyRefreshedSession(d, {
      store,
      persist: (refresh) => saveOver(key, { userId: d.user.id, refresh, loginDate }),
      setUser,
      clear: () => {
        if (key) removeKey(key)
        leave()
      },
    })
  }
  /** Also called for a refused password: then no key was offered and nothing changes. */
  function onUnauthorized() {
    const { any, key } = takeOffered()
    if (!any || store.refresh === null) return
    // Unclear which key was refused, or another tab stored a newer one: the next request decides.
    if (key === null || currentKey() !== key) return
    removeKey(key)
    leave()
  }

  /** Signs in with the stored session: at page load, and again while the server gives no verdict. */
  async function resume(): Promise<void> {
    clearTimeout(timer)
    const mine = ++run
    // Second round: another tab may have stored a newer key while the first was refused.
    for (let round = 0; round < 2; round++) {
      const r = read()
      if (!r) break
      // Day-bound: a session from an earlier calendar day is ended.
      if (r.loginDate !== today()) {
        endOnServer(r.refresh)
        removeKey(r.refresh)
        continue
      }
      store.refresh = r.refresh
      store.userId = r.userId
      loginDate = r.loginDate
      try {
        const d = await api.refresh(r.refresh, { timeoutMs: RESUME_TIMEOUT_MS })
        const allowed = ALLOWED_ROLES.has(d.user.role)
        if (mine !== run) return
        if (signedOutElsewhere()) break
        if (!allowed) {
          removeKey(r.refresh)
          break
        }
        saveOver(r.refresh, { userId: d.user.id, refresh: d.refresh, loginDate })
        store.access = d.access
        store.refresh = d.refresh
        store.userId = d.user.id
        stopRetry()
        setUser(d.user)
        setPhase('ready')
        return
      } catch (e) {
        if (mine !== run) return
        if (!isRefused(e)) {
          // Slow steps: the server limits renewals per address, and many tabs may share one.
          const step = RETRY_STEPS_MS[Math.min(tries++, RETRY_STEPS_MS.length - 1)]!
          waiting = true
          setPhase('waiting')
          timer = setTimeout(() => void resume(), Math.max(step, serverPauseOf(e)))
          return
        }
        removeKey(r.refresh)
      }
    }
    leave()
  }

  async function login(email: string, password: string): Promise<void> {
    const d = await api.login(email, password)
    if (!ALLOWED_ROLES.has(d.user.role)) throw new Error('Akun ini akun kasir. Masuk lewat aplikasi POS.')
    stopRetry()
    offered = new Set()
    seenSignOut = storage.getItem(SIGNED_OUT_KEY)
    store.access = d.access
    store.refresh = d.refresh
    store.userId = d.user.id
    loginDate = today()
    const before = read()
    write({ userId: d.user.id, refresh: d.refresh, loginDate })
    // A stored session that this sign-in replaces (same user, or an earlier day) is ended on the server.
    if (before && (before.userId === d.user.id || before.loginDate !== loginDate)) endOnServer(before.refresh)
    clearCaches()
    setUser(d.user)
  }

  function logout() {
    const key = currentKey()
    if (key === null) return leave() // signed out already, for example by a second click
    const userId = store.userId
    endOnServer(key)
    const r = read()
    // With only the old keys this tab does not know its user, so its signal is for everyone: a session that another tab
    // stored meanwhile ends too, or a reload would sign in again.
    if (userId === null && r && r.refresh !== key) endOnServer(r.refresh)
    if (!r || r.userId === null || userId === null || r.userId === userId) removeAll()
    seenSignOut = JSON.stringify({ userId, at: Date.now() })
    storage.setItem(SIGNED_OUT_KEY, seenSignOut)
    leave()
  }

  /** On focus: a sign-out this tab missed, or a session from an earlier day. */
  function check() {
    if (signedOutElsewhere()) return leave()
    const key = currentKey()
    if (!key || loginDate === today()) return
    endOnServer(key)
    removeKey(key)
    leave()
  }
  function onStorage(e: { key: string | null; newValue: string | null }) {
    // A new key of this user is taken over at once: by the time it is needed, another person's session may stand there.
    if (e.key === SESSION_KEY) currentKey()
    // The event's own value: a later sign-out, by anyone, may have replaced the stored one already.
    if (e.key === SIGNED_OUT_KEY && signedOutElsewhere(e.newValue)) leave()
  }
  function onOnline() {
    if (waiting) void resume()
  }

  /** Follows what happens outside this tab. Returns the function that stops listening. */
  function listen(win: Pick<Window, 'addEventListener' | 'removeEventListener'>, doc: Pick<Document, 'addEventListener' | 'removeEventListener' | 'visibilityState'>) {
    // A tab that stays open across midnight, or slept through a sign-out, checks when it is looked at again. Hiding or
    // leaving the page is no such look: a failed request to end a session would not be tried again.
    const onVisibility = () => { if (doc.visibilityState !== 'hidden') check() }
    win.addEventListener('focus', check)
    doc.addEventListener('visibilitychange', onVisibility)
    win.addEventListener('pageshow', check)
    win.addEventListener('storage', onStorage)
    win.addEventListener('online', onOnline)
    return () => {
      win.removeEventListener('focus', check)
      doc.removeEventListener('visibilitychange', onVisibility)
      win.removeEventListener('pageshow', check)
      win.removeEventListener('storage', onStorage)
      win.removeEventListener('online', onOnline)
    }
  }

  /** Connects the API client to this session and resumes it. Returns the disconnect function. */
  function start() {
    store.offerRefresh = offerRefresh
    store.onTokens = onTokens
    store.onUnauthorized = onUnauthorized
    seenSignOut = storage.getItem(SIGNED_OUT_KEY)
    void resume()
    return () => {
      stopRetry()
      store.offerRefresh = null
      store.onTokens = null
      store.onUnauthorized = null
    }
  }

  return { start, listen, resume, login, logout, check, onStorage, onOnline, currentKey }
}
