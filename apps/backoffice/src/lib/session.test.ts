import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient, type User } from '@mandalika/api'
import { api as appApi, authStore as appStore } from '../api'
import { createSession, SESSION_KEY, SIGNED_OUT_KEY, type SessionPhase } from './session'

const REFRESH_PATH = '/api/v1/auth/refresh'
const LOGOUT_PATH = '/api/v1/auth/logout'
const OLD_REFRESH = 'mandalika.backoffice.refresh'
const OLD_DATE = 'mandalika.backoffice.loginDate'

type Trouble = 'network' | 'timeout' | 'no-data' | number

const userOf = (id: string, role = 'admin'): User => ({ id, email: `${id}@b.c`, displayName: id, role, permissions: [] }) as unknown as User
const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

/** The auth rules of the server: one live key per sign-in, its direct predecessor gets the same answer again. */
function fakeServer() {
  const families: { user: string; keys: string[]; ended: boolean }[] = []
  const access = new Set<string>()
  const calls: { path: string; refresh?: string }[] = []
  let serial = 0
  const familyOf = (key: string) => families.find((f) => f.keys.includes(key))
  const issue = () => {
    const token = `access-${++serial}`
    access.add(token)
    return token
  }
  const signIn = (user: string) => {
    const key = `${user}-key-${++serial}`
    families.push({ user, keys: [key], ended: false })
    return key
  }
  const server = {
    calls,
    /** Applies to the next refresh calls, one entry each. */
    trouble: [] as Trouble[],
    logoutTrouble: [] as number[],
    /** The role of a user, where it is not admin. */
    roles: {} as Record<string, string>,
    retryAfter: undefined as number | undefined,
    /** When set, a refresh is decided at once but answered only after this resolves. */
    hold: null as Promise<void> | null,
    signIn,
    expireAccess: () => access.clear(),
    of: (path: string) => calls.filter((c) => c.path === path),
    ended: (key: string) => familyOf(key)?.ended ?? false,
    async fetch(url: string, init: RequestInit): Promise<Response> {
      const path = new URL(url).pathname
      const body = init.body ? (JSON.parse(String(init.body)) as { refresh?: string; email?: string; password?: string }) : {}
      calls.push({ path, refresh: body.refresh })
      if (path === '/api/v1/auth/login') {
        if (body.password !== 'right') return answer(401, { error: 'invalid credentials' })
        const user = String(body.email).split('@')[0]!
        return answer(200, { data: { access: issue(), refresh: signIn(user), user: userOf(user, server.roles[user]) } })
      }
      if (path === LOGOUT_PATH) {
        const status = server.logoutTrouble.shift()
        if (status !== undefined) return answer(status, { error: 'later' }, server.retryAfter ? { 'Retry-After': String(server.retryAfter) } : {})
        const f = familyOf(body.refresh ?? '')
        if (f) f.ended = true
        return answer(200, { data: { ok: true } })
      }
      if (path === REFRESH_PATH) {
        const trouble = server.trouble.shift()
        if (trouble === 'network') throw new TypeError('fetch failed')
        if (trouble === 'timeout') {
          return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
        }
        if (trouble === 'no-data') return answer(200, {})
        if (trouble !== undefined) {
          const failed = answer(trouble, { error: 'later' }, server.retryAfter ? { 'Retry-After': String(server.retryAfter) } : {})
          if (server.hold) await server.hold
          return failed
        }
        const key = body.refresh ?? ''
        const f = familyOf(key)
        const at = f ? f.keys.indexOf(key) : -1
        let res = answer(401, { error: 'refresh rejected' })
        if (f && !f.ended && at >= f.keys.length - 2) {
          if (at === f.keys.length - 1) f.keys.push(`${f.user}-key-${++serial}`)
          res = answer(200, { data: { access: issue(), refresh: f.keys.at(-1), user: userOf(f.user, server.roles[f.user]) } })
        }
        if (server.hold) await server.hold
        return res
      }
      const token = String((init.headers as Record<string, string>).Authorization ?? '').replace('Bearer ', '')
      return access.has(token) ? answer(200, { data: [] }) : answer(401, { error: 'unauthorized' })
    },
  }
  return server
}

function memory() {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
}

let server: ReturnType<typeof fakeServer>
let shared: ReturnType<typeof memory>
let day: string

/** One browser tab: its own memory, the real API client, the shared storage. */
function tab() {
  const store: typeof appStore = {
    access: null, refresh: null, outletId: null, userId: null,
    onUnauthorized: null, onTokens: null, offerRefresh: null,
  }
  const client = createClient({
    baseUrl: 'http://api.test',
    getToken: () => store.access,
    getRefresh: () => (store.offerRefresh ? store.offerRefresh() : store.refresh),
    onTokens: (d) => store.onTokens?.(d),
    onUnauthorized: () => store.onUnauthorized?.(),
  })
  const seen = { user: null as User | null, phase: 'loading' as SessionPhase, writes: 0, cleared: 0 }
  const storage = {
    getItem: shared.getItem,
    setItem: (k: string, v: string) => { seen.writes++; shared.setItem(k, v) },
    removeItem: (k: string) => { seen.writes++; shared.removeItem(k) },
  }
  const session = createSession({
    store, api: client, storage,
    today: () => day,
    setUser: (u) => { seen.user = u },
    setPhase: (p) => { seen.phase = p },
    clearCaches: () => { seen.cleared++ },
  })
  return {
    store, session, seen,
    stop: undefined as undefined | (() => void),
    start() { this.stop = session.start(); return settle() },
    login: (user: string, password = 'right') => session.login(`${user}@b.c`, password),
    /** An ordinary request; resolves to false when it fails. */
    request: () => client.listOutlets().then(() => true, () => false),
  }
}

/** Lets every answered request run to its end. */
const settle = () => vi.advanceTimersByTimeAsync(0)
const record = () => JSON.parse(shared.getItem(SESSION_KEY) ?? 'null') as { userId: string; refresh: string; loginDate: string } | null
const signOutEvent = () => ({ key: SIGNED_OUT_KEY, newValue: shared.getItem(SIGNED_OUT_KEY) })

/** Holds the answers to refresh calls until the returned function runs. */
function holdRefresh() {
  let release!: () => void
  server.hold = new Promise<void>((resolve) => { release = resolve })
  return () => { server.hold = null; release() }
}

/** Renews this tab's key once, the way an expired access token does. */
async function renew(t: ReturnType<typeof tab>) {
  server.expireAccess()
  expect(await t.request()).toBe(true)
}

/** Tab A signed in as u1, tab B opened after it. */
async function twoTabs() {
  const a = tab()
  await a.start()
  await a.login('u1')
  const b = tab()
  await b.start()
  return { a, b }
}

beforeEach(() => {
  vi.useFakeTimers()
  server = fakeServer()
  shared = memory()
  day = '2026-03-10'
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => server.fetch(url, init))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('several tabs', () => {
  it('an idle tab takes over the key another tab renewed twice', async () => {
    const { a, b } = await twoTabs()
    await renew(a)
    await renew(a)
    const newest = record()!.refresh
    const before = server.of(REFRESH_PATH).length
    await renew(b)
    expect(server.of(REFRESH_PATH).slice(before).map((c) => c.refresh)).toEqual([newest])
    expect(b.seen.user?.id).toBe('u1')
    const again = tab()
    await again.start()
    expect(again.seen.user?.id).toBe('u1')
  })

  it('a refused old key leaves a newer stored key alone', async () => {
    const { b } = await twoTabs()
    server.expireAccess()
    server.trouble = [401]
    const release = holdRefresh()
    const pending = b.request()
    await settle()
    const newer = server.signIn('u1')
    shared.setItem(SESSION_KEY, JSON.stringify({ userId: 'u1', refresh: newer, loginDate: day }))
    release()
    expect(await pending).toBe(false)
    expect(b.seen.user?.id).toBe('u1')
    expect(record()!.refresh).toBe(newer)
    expect(await b.request()).toBe(true)
  })

  it('a second request joining a refused refresh does not end the session', async () => {
    const { b } = await twoTabs()
    server.expireAccess()
    server.trouble = [401]
    const release = holdRefresh()
    const first = b.request()
    await settle()
    const newer = server.signIn('u1')
    shared.setItem(SESSION_KEY, JSON.stringify({ userId: 'u1', refresh: newer, loginDate: day }))
    const second = b.request()
    await settle()
    release()
    await Promise.all([first, second])
    expect(b.seen.user?.id).toBe('u1')
    expect(await b.request()).toBe(true)
  })

  it('a renewal with two keys in doubt leaves the record, and the next renewal catches up', async () => {
    const { b } = await twoTabs()
    server.expireAccess()
    const release = holdRefresh()
    const first = b.request()
    await settle()
    const newer = server.signIn('u1')
    shared.setItem(SESSION_KEY, JSON.stringify({ userId: 'u1', refresh: newer, loginDate: day }))
    const second = b.request()
    await settle()
    release()
    await Promise.all([first, second])
    expect(record()!.refresh).toBe(newer)
    await renew(b)
    expect(record()!.refresh).not.toBe(newer)
    expect(b.store.refresh).toBe(record()!.refresh)
  })

  it('a wrong password changes nothing in another tab', async () => {
    const a = tab()
    await a.start()
    const b = tab()
    await b.start()
    await a.login('u1')
    const before = shared.getItem(SESSION_KEY)
    await expect(b.login('u2', 'wrong')).rejects.toThrow()
    expect(shared.getItem(SESSION_KEY)).toBe(before)
    await renew(a)
    expect(a.seen.user?.id).toBe('u1')
  })

  it('a renewed key keeps the sign-in day', async () => {
    const { a } = await twoTabs()
    day = '2026-03-11'
    await renew(a)
    expect(record()!.loginDate).toBe('2026-03-10')
    a.session.check()
    expect(a.seen.user).toBeNull()
  })

  it('a late answer does not overwrite a newer key', async () => {
    const { a } = await twoTabs()
    server.expireAccess()
    const release = holdRefresh()
    const pending = a.request()
    await settle()
    const newer = server.signIn('u1')
    shared.setItem(SESSION_KEY, JSON.stringify({ userId: 'u1', refresh: newer, loginDate: day }))
    release()
    await pending
    expect(record()!.refresh).toBe(newer)
  })

  it("another user's session is never taken over or overwritten", async () => {
    const { a } = await twoTabs()
    await renew(a) // tab A is up to date before the other person signs in
    const own = a.store.refresh
    const b = tab()
    await b.start()
    await b.login('u2')
    const theirs = shared.getItem(SESSION_KEY)
    const before = server.of(REFRESH_PATH).length
    await renew(a)
    expect(server.of(REFRESH_PATH)[before]!.refresh).toBe(own)
    expect(a.store.userId).toBe('u1')
    expect(a.seen.user?.id).toBe('u1')
    expect(shared.getItem(SESSION_KEY)).toBe(theirs)
  })
})

describe('three tabs and two people', () => {
  it('a tab takes over the key of a new sign-in when it is stored, not only when it needs it', async () => {
    const [a, b, c] = [tab(), tab(), tab()]
    for (const t of [a, b, c]) await t.start()
    await a.login('u1')
    await b.login('u1') // ends the session of tab A on the server
    a.session.onStorage({ key: SESSION_KEY, newValue: shared.getItem(SESSION_KEY) })
    await c.login('u2')
    await renew(a)
    expect(a.seen.user?.id).toBe('u1')
    expect(record()?.userId).toBe('u2')
  })

  it('a second Keluar in a tab that has left already does not touch another person', async () => {
    const { a } = await twoTabs()
    const other = tab()
    await other.start()
    await other.login('u2')
    const theirs = shared.getItem(SESSION_KEY)!
    a.session.logout()
    const signal = shared.getItem(SIGNED_OUT_KEY)
    await vi.advanceTimersByTimeAsync(1) // a second signal would carry another time
    a.session.logout()
    await settle()
    expect(shared.getItem(SIGNED_OUT_KEY)).toBe(signal)
    expect(shared.getItem(SESSION_KEY)).toBe(theirs)
    expect(server.ended(JSON.parse(theirs).refresh)).toBe(false)
    other.session.onStorage(signOutEvent())
    expect(other.seen.user?.id).toBe('u2')
  })
})

describe('signing out', () => {
  it('Keluar ends the other tabs of the same user', async () => {
    const { a, b } = await twoTabs()
    a.session.logout()
    await settle()
    const writes = b.seen.writes
    b.session.onStorage(signOutEvent())
    expect(b.seen.user).toBeNull()
    expect(b.seen.phase).toBe('ready')
    expect(b.store.refresh).toBeNull()
    expect(b.seen.writes).toBe(writes)
    expect(server.of(LOGOUT_PATH)).toHaveLength(1)
    expect(record()).toBeNull()
    expect(shared.getItem(OLD_REFRESH)).toBeNull()
  })

  it("Keluar does not end another user's tab or session", async () => {
    const { a } = await twoTabs()
    const own = a.store.refresh!
    const b = tab()
    await b.start()
    await b.login('u2')
    const theirs = shared.getItem(SESSION_KEY)
    a.session.logout()
    await settle()
    b.session.onStorage(signOutEvent())
    b.session.check()
    expect(b.seen.user?.id).toBe('u2')
    expect(shared.getItem(SESSION_KEY)).toBe(theirs)
    expect(server.of(LOGOUT_PATH).map((c) => c.refresh)).toEqual([own])
    expect(server.ended(JSON.parse(theirs!).refresh)).toBe(false)
  })

  it('removing the record is not a sign-out', async () => {
    const { b } = await twoTabs()
    shared.removeItem(SESSION_KEY)
    b.session.onStorage({ key: SESSION_KEY, newValue: null })
    b.session.onStorage({ key: null, newValue: null })
    b.session.onStorage({ key: SIGNED_OUT_KEY, newValue: null })
    expect(b.seen.user?.id).toBe('u1')
  })

  it('removing the signal is not a sign-out either, in a tab that has seen one', async () => {
    const { a, b } = await twoTabs()
    a.session.logout()
    b.session.onStorage(signOutEvent())
    await b.login('u1')
    shared.removeItem(SIGNED_OUT_KEY)
    b.session.onStorage({ key: SIGNED_OUT_KEY, newValue: null })
    expect(b.seen.user?.id).toBe('u1')
  })

  it('Keluar removes the old keys also when the record is gone', async () => {
    const { a } = await twoTabs()
    shared.removeItem(SESSION_KEY)
    a.session.logout()
    expect([OLD_REFRESH, OLD_DATE].map((k) => shared.getItem(k))).toEqual([null, null])
  })

  it('a sign-out heard late still counts after another person signed out', async () => {
    const { a, b } = await twoTabs()
    a.session.logout()
    const first = signOutEvent()
    const other = tab()
    await other.start()
    await other.login('u2')
    other.session.logout()
    await settle()
    b.session.onStorage(first)
    expect(b.seen.user).toBeNull()
  })

  it('a missed sign-out is found on focus', async () => {
    const { a, b } = await twoTabs()
    a.session.logout()
    await settle()
    b.session.check()
    expect(b.seen.user).toBeNull()
  })

  it.each([['the same tab', 'a'], ['another tab', 'b']] as const)('a refresh answered after Keluar in %s is ignored', async (_, where) => {
    const tabs = await twoTabs()
    server.expireAccess()
    const release = holdRefresh()
    const pending = tabs.a.request()
    await settle()
    tabs[where].session.logout()
    release()
    await pending
    expect(tabs.a.seen.user).toBeNull()
    expect(tabs.a.store.refresh).toBeNull()
    expect(record()).toBeNull()
    expect(shared.getItem(OLD_REFRESH)).toBeNull()
  })

  it.each(['u1', 'u2'])('a refresh of the ended session does not touch a new sign-in as %s', async (next) => {
    const { a } = await twoTabs()
    server.expireAccess()
    const release = holdRefresh()
    const pending = a.request()
    await settle()
    a.session.logout()
    await a.login(next)
    const fresh = shared.getItem(SESSION_KEY)
    const key = a.store.refresh
    release()
    await pending
    expect(shared.getItem(SESSION_KEY)).toBe(fresh)
    expect(a.store.refresh).toBe(key)
    expect(a.seen.user?.id).toBe(next)
  })

  it('Keluar while waiting with only the old keys signs out every tab', async () => {
    const other = tab()
    await other.start()
    await other.login('u2')
    const signedIn = shared.getItem(SESSION_KEY)!
    shared.removeItem(SESSION_KEY)
    server.trouble = [503]
    const waiting = tab()
    await waiting.start()
    expect(waiting.seen.phase).toBe('waiting')
    shared.setItem(SESSION_KEY, signedIn)
    waiting.session.logout()
    other.session.onStorage(signOutEvent())
    expect(other.seen.user).toBeNull()
  })

  it('Keluar while waiting with only the old keys ends the session another tab stored meanwhile', async () => {
    const oldKey = server.signIn('u1')
    shared.setItem(OLD_REFRESH, oldKey)
    shared.setItem(OLD_DATE, day)
    server.trouble = [503]
    const waiting = tab()
    await waiting.start()
    expect(waiting.seen.phase).toBe('waiting')
    const other = tab()
    await other.start()
    await other.login('u2')
    const newKey = record()!.refresh
    waiting.session.logout()
    await settle()
    expect([SESSION_KEY, OLD_REFRESH, OLD_DATE].map((k) => shared.getItem(k))).toEqual([null, null, null])
    expect([server.ended(oldKey), server.ended(newKey)]).toEqual([true, true])
    const reloaded = tab()
    await reloaded.start()
    expect(reloaded.seen).toMatchObject({ user: null, phase: 'ready' })
  })
})

/** A stored session of u1 from today, as the last visit left it. */
function stored(loginDate = day) {
  const key = server.signIn('u1')
  shared.setItem(SESSION_KEY, JSON.stringify({ userId: 'u1', refresh: key, loginDate }))
  return key
}

describe('signing in over a stored session', () => {
  it('ends the earlier session of the same user, and the other tab goes on with the new key', async () => {
    const a = tab()
    await a.start()
    const b = tab()
    await b.start()
    await a.login('u1')
    const first = a.store.refresh!
    await b.login('u1')
    await settle()
    expect(server.of(LOGOUT_PATH).map((c) => c.refresh)).toEqual([first])
    await renew(a)
    expect(a.seen.user?.id).toBe('u1')
    expect(server.ended(a.store.refresh!)).toBe(false)
  })

  it('ends a session from an earlier day, whoever it belongs to', async () => {
    const t = tab()
    await t.start()
    const key = stored('2026-03-09')
    await t.login('u2')
    await settle()
    expect(server.of(LOGOUT_PATH).map((c) => c.refresh)).toEqual([key])
  })

  it("leaves today's session of another user alone", async () => {
    const t = tab()
    await t.start()
    stored()
    await t.login('u2')
    await settle()
    expect(server.of(LOGOUT_PATH)).toHaveLength(0)
  })

  it("leaves today's session in the old keys alone: it does not say whose it is", async () => {
    const t = tab()
    await t.start()
    shared.setItem(OLD_REFRESH, server.signIn('u1'))
    shared.setItem(OLD_DATE, day)
    await t.login('u1')
    await settle()
    expect(server.of(LOGOUT_PATH)).toHaveLength(0)
  })
})

describe('page load', () => {
  it.each<[string, Trouble]>([
    ['no network', 'network'], ['a timeout', 'timeout'], ['429', 429], ['500', 500], ['503', 503], ['403', 403], ['200 without data', 'no-data'],
  ])('a reload without a verdict (%s) keeps the session', async (_, trouble) => {
    stored()
    const before = shared.getItem(SESSION_KEY)
    server.trouble = [trouble]
    const t = tab()
    await t.start()
    if (trouble === 'timeout') await vi.advanceTimersByTimeAsync(15_000)
    expect(t.seen.phase).toBe('waiting')
    expect(t.seen.user).toBeNull()
    expect(shared.getItem(SESSION_KEY)).toBe(before)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(t.seen.phase).toBe('ready')
    expect(t.seen.user?.id).toBe('u1')
  })

  it('a refused key at reload shows the sign-in screen', async () => {
    stored()
    server.trouble = [401]
    const t = tab()
    await t.start()
    expect(t.seen.phase).toBe('ready')
    expect(t.seen.user).toBeNull()
    expect(record()).toBeNull()
  })

  it('a reload tries a newer key before giving up', async () => {
    stored()
    server.trouble = [401]
    const release = holdRefresh()
    const t = tab()
    await t.start()
    const newer = server.signIn('u1')
    shared.setItem(SESSION_KEY, JSON.stringify({ userId: 'u1', refresh: newer, loginDate: day }))
    release()
    await settle()
    expect(t.seen.user?.id).toBe('u1')
    expect(server.of(REFRESH_PATH).at(-1)!.refresh).toBe(newer)
  })

  it('retries slow down and respect Retry-After', async () => {
    stored()
    server.trouble = [503, 503, 503, 503, 503, 503]
    const t = tab()
    await t.start()
    let calls = 1
    for (const wait of [5_000, 10_000, 20_000, 30_000, 30_000]) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(server.of(REFRESH_PATH)).toHaveLength(calls)
      if (wait === 30_000 && calls === 5) server.retryAfter = 45
      await vi.advanceTimersByTimeAsync(1)
      expect(server.of(REFRESH_PATH)).toHaveLength(++calls)
    }
    await vi.advanceTimersByTimeAsync(44_999)
    expect(server.of(REFRESH_PATH)).toHaveLength(calls)
    await vi.advanceTimersByTimeAsync(1)
    expect(t.seen.user?.id).toBe('u1')
  })

  it('tries again at once when the browser is back online', async () => {
    stored()
    server.trouble = ['network']
    const t = tab()
    await t.start()
    t.session.onOnline()
    await settle()
    expect(t.seen.user?.id).toBe('u1')
  })

  it('Keluar while a retry is still running stays signed out', async () => {
    stored()
    server.trouble = ['network']
    const t = tab()
    await t.start()
    const release = holdRefresh()
    const retry = t.session.resume()
    await settle()
    t.session.logout()
    release()
    await retry
    expect(t.seen.user).toBeNull()
    expect(t.seen.phase).toBe('ready')
    expect(t.store.refresh).toBeNull()
    expect(record()).toBeNull()
  })

  it('a session from an earlier day is ended on the server at reload', async () => {
    const key = stored('2026-03-09')
    const t = tab()
    await t.start()
    expect(server.of(LOGOUT_PATH).map((c) => c.refresh)).toEqual([key])
    expect(server.of(REFRESH_PATH)).toHaveLength(0)
    expect(record()).toBeNull()
    expect(t.seen.phase).toBe('ready')
    expect(t.seen.user).toBeNull()
  })

  it("an old record does not hide today's session in the old keys", async () => {
    const yesterday = stored('2026-03-09')
    const todays = server.signIn('u1')
    shared.setItem(OLD_REFRESH, todays)
    shared.setItem(OLD_DATE, day)
    const t = tab()
    await t.start()
    expect(t.seen.user?.id).toBe('u1')
    expect(server.of(LOGOUT_PATH).map((c) => c.refresh)).toEqual([yesterday])
    expect(server.of(REFRESH_PATH).map((c) => c.refresh)).toEqual([todays])
  })

  it.each([429, 503])('ending a session is tried again after %i, three times at most', async (status) => {
    stored('2026-03-09')
    server.logoutTrouble = [status, status, status, status]
    await tab().start()
    expect(server.of(LOGOUT_PATH)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(server.of(LOGOUT_PATH)).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(server.of(LOGOUT_PATH)).toHaveLength(3)
  })

  it("a tab from yesterday adopts today's session of the same user", async () => {
    const { a } = await twoTabs()
    day = '2026-03-11'
    const other = tab()
    await other.start()
    await other.login('u1')
    const logouts = server.of(LOGOUT_PATH).length
    a.session.check()
    expect(a.seen.user?.id).toBe('u1')
    expect(a.store.refresh).toBe(other.store.refresh)
    expect(server.of(LOGOUT_PATH)).toHaveLength(logouts)
  })

  it('the old keys are read once and kept as a copy', async () => {
    const key = server.signIn('u1')
    shared.setItem(OLD_REFRESH, key)
    shared.setItem(OLD_DATE, day)
    const t = tab()
    await t.start()
    expect(t.seen.user?.id).toBe('u1')
    expect(record()).toMatchObject({ userId: 'u1', loginDate: day })
    await renew(t)
    expect(record()!.refresh).not.toBe(key)
    expect(shared.getItem(OLD_REFRESH)).toBe(record()!.refresh)
    expect(shared.getItem(OLD_DATE)).toBe(day)
  })

  it('an old key without a date is ended', async () => {
    const key = server.signIn('u1')
    shared.setItem(OLD_REFRESH, key)
    const t = tab()
    await t.start()
    expect(server.of(LOGOUT_PATH).map((c) => c.refresh)).toEqual([key])
    expect(t.seen.user).toBeNull()
    expect(shared.getItem(OLD_REFRESH)).toBeNull()
  })

  it('start, stop, start leaves one working session', async () => {
    stored()
    const release = holdRefresh()
    const t = tab()
    await t.start()
    t.stop!()
    await t.start()
    release()
    await settle()
    expect(t.seen.phase).toBe('ready')
    expect(t.seen.user?.id).toBe('u1')
    expect(t.store.refresh).toBe(record()!.refresh)
    await renew(t)
  })

  it('currentKey returns the key another tab renewed', async () => {
    const { a, b } = await twoTabs()
    await renew(a)
    expect(b.session.currentKey()).toBe(a.store.refresh)
  })
})

describe('the app client', () => {
  it('renews with the offered key', async () => {
    const key = server.signIn('u1')
    appStore.refresh = 'stale'
    appStore.offerRefresh = () => key
    appStore.onTokens = (d) => { appStore.access = d.access }
    try {
      await appApi.listOutlets()
    } finally {
      appStore.refresh = null
      appStore.offerRefresh = null
      appStore.onTokens = null
      appStore.access = null
    }
    expect(server.of(REFRESH_PATH).map((c) => c.refresh)).toEqual([key])
  })
})

describe('roles', () => {
  it('a cashier account cannot sign in, and nothing is stored', async () => {
    server.roles.u1 = 'cashier'
    const t = tab()
    await t.start()
    await expect(t.login('u1')).rejects.toThrow('akun kasir')
    expect(shared.map.size).toBe(0)
    expect(t.seen.user).toBeNull()
    expect(t.store.refresh).toBeNull()
  })

  it('a reload that finds a cashier role shows the sign-in screen and drops the session', async () => {
    stored()
    server.roles.u1 = 'cashier'
    const t = tab()
    await t.start()
    expect(t.seen.phase).toBe('ready')
    expect(t.seen.user).toBeNull()
    expect(record()).toBeNull()
  })

  it('a renewal that finds a cashier role signs out and drops the session', async () => {
    const { a } = await twoTabs()
    server.roles.u1 = 'cashier'
    server.expireAccess()
    await a.request()
    expect(a.seen.user).toBeNull()
    expect(record()).toBeNull()
    expect(shared.getItem(OLD_REFRESH)).toBeNull()
  })
})

describe('what a tab keeps and follows', () => {
  it('a tab left open past midnight ends its session on the server and removes it', async () => {
    const { a } = await twoTabs()
    const key = a.session.currentKey()
    day = '2026-03-11'
    a.session.check()
    await settle()
    expect(server.of(LOGOUT_PATH).map((c) => c.refresh)).toEqual([key])
    expect(record()).toBeNull()
    expect(shared.getItem(OLD_REFRESH)).toBeNull()
    expect(a.seen.user).toBeNull()
  })

  it('signing out drops the access token and the cached lists, here and in the other tab', async () => {
    const { a, b } = await twoTabs()
    await renew(a)
    await renew(b)
    const before = { a: a.seen.cleared, b: b.seen.cleared }
    a.session.logout()
    b.session.onStorage(signOutEvent())
    expect([a.store.access, b.store.access]).toEqual([null, null])
    expect([a.seen.cleared, b.seen.cleared]).toEqual([before.a + 1, before.b + 1])
  })

  it('signing in drops the cached lists', async () => {
    const t = tab()
    await t.start()
    const before = t.seen.cleared
    await t.login('u1')
    expect(t.seen.cleared).toBe(before + 1)
  })

  it('a sign-out from before this sign-in does not end it', async () => {
    const a = tab()
    await a.start()
    const b = tab()
    await b.start()
    await a.login('u1')
    a.session.logout()
    await b.login('u1')
    b.session.check()
    expect(b.seen.user?.id).toBe('u1')
  })

  it('only the sign-out signal signs out', async () => {
    const { a, b } = await twoTabs()
    a.session.logout()
    b.session.onStorage({ ...signOutEvent(), key: SESSION_KEY })
    expect(b.seen.user?.id).toBe('u1')
  })

  it('a renewal stores the session again when the storage was emptied', async () => {
    const { a } = await twoTabs()
    shared.map.clear()
    await renew(a)
    expect(record()).toMatchObject({ userId: 'u1', refresh: a.store.refresh, loginDate: day })
  })

  it('a reload answered after Keluar in another tab stays signed out', async () => {
    const a = tab()
    await a.start()
    await a.login('u1')
    const release = holdRefresh()
    const t = tab()
    await t.start()
    a.session.logout()
    release()
    await settle()
    expect(t.seen.user).toBeNull()
    expect(t.seen.phase).toBe('ready')
    expect(record()).toBeNull()
  })

  it('a retry that fails after Keluar does not bring the waiting screen back', async () => {
    stored()
    server.trouble = ['network', 503]
    const t = tab()
    await t.start()
    const release = holdRefresh()
    const retry = t.session.resume()
    await settle()
    t.session.logout()
    release()
    await retry
    expect(t.seen.phase).toBe('ready')
    await vi.advanceTimersByTimeAsync(600_000)
    expect(server.of(REFRESH_PATH)).toHaveLength(2)
  })

  it('after a recovered outage the retries start over', async () => {
    stored()
    server.trouble = ['network']
    const t = tab()
    await t.start()
    await vi.advanceTimersByTimeAsync(5_000)
    t.session.onOnline()
    await settle()
    expect(server.of(REFRESH_PATH)).toHaveLength(2)
    server.trouble = [503]
    await t.session.resume()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(server.of(REFRESH_PATH)).toHaveLength(4)
  })

  it("ending a session waits as long as the server's Retry-After says", async () => {
    stored('2026-03-09')
    server.logoutTrouble = [429]
    server.retryAfter = 45
    await tab().start()
    await vi.advanceTimersByTimeAsync(44_999)
    expect(server.of(LOGOUT_PATH)).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(server.of(LOGOUT_PATH)).toHaveLength(2)
  })

  it('a stopped session is no longer connected to the client', async () => {
    stored()
    const t = tab()
    await t.start()
    t.stop!()
    expect([t.store.offerRefresh, t.store.onTokens, t.store.onUnauthorized]).toEqual([null, null, null])
  })
})

describe('what the tab listens to', () => {
  const page = () => ({ win: new EventTarget(), doc: new EventTarget() })
  const listen = (t: ReturnType<typeof tab>, { win, doc }: ReturnType<typeof page>) =>
    t.session.listen(win as unknown as Window, doc as unknown as Document)

  it.each([['focus', 'win'], ['pageshow', 'win'], ['visibilitychange', 'doc']] as const)('%s finds a missed sign-out', async (name, on) => {
    const { a, b } = await twoTabs()
    const target = page()
    const unlisten = listen(b, target)
    a.session.logout()
    target[on].dispatchEvent(new Event(name))
    expect(b.seen.user).toBeNull()
    await b.login('u1')
    unlisten()
    b.session.logout()
    await b.login('u1')
    const c = tab()
    await c.start()
    await vi.advanceTimersByTimeAsync(1) // a signal of its own: it carries the time
    c.session.logout()
    target[on].dispatchEvent(new Event(name))
    expect(b.seen.user?.id).toBe('u1')
  })

  it("leaving the page does not touch yesterday's session: the request would be lost, the next page ends it", async () => {
    const t = tab()
    await t.start()
    await t.login('u1')
    const target = page()
    const doc = Object.assign(target.doc, { visibilityState: 'hidden' })
    listen(t, target)
    day = '2027-01-01'
    doc.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(server.of(LOGOUT_PATH)).toHaveLength(0)
    expect(record()?.userId).toBe('u1')
    doc.visibilityState = 'visible'
    doc.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(server.of(LOGOUT_PATH)).toHaveLength(1)
    expect(record()).toBeNull()
  })

  it('a storage event carries the sign-out', async () => {
    const { a, b } = await twoTabs()
    const target = page()
    listen(b, target)
    a.session.logout()
    target.win.dispatchEvent(Object.assign(new Event('storage'), signOutEvent()))
    expect(b.seen.user).toBeNull()
  })

  it('after it stopped listening, storage and online events do nothing', async () => {
    const { a, b } = await twoTabs()
    server.trouble = ['network']
    const waiting = tab()
    await waiting.start()
    const target = page()
    for (const t of [b, waiting]) listen(t, target)()
    const asked = server.of(REFRESH_PATH).length
    target.win.dispatchEvent(new Event('online'))
    await settle()
    expect(server.of(REFRESH_PATH)).toHaveLength(asked)
    a.session.logout()
    target.win.dispatchEvent(Object.assign(new Event('storage'), signOutEvent()))
    expect(b.seen.user?.id).toBe('u1')
  })

  it('online tries a waiting session at once', async () => {
    stored()
    server.trouble = ['network']
    const t = tab()
    await t.start()
    const target = page()
    listen(t, target)
    target.win.dispatchEvent(new Event('online'))
    await settle()
    expect(t.seen.user?.id).toBe('u1')
  })
})
