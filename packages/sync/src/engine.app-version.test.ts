import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine, type ApiLike } from './engine'
import type { AppVersionInfo } from '@mandalika/api'
import { MAX_ATTEMPTS, OUTBOX_KEY } from './outbox'
import * as queueReportModule from './queueReport'
import { controllableKV } from './testFixtures/controllableKV'

beforeEach(() => { vi.stubGlobal('navigator', { onLine: true }) })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const versionOk = { data: { version: 0, dataManifest: {} } }

async function pollPath(appVersion?: () => AppVersionInfo | null) {
  const request = vi.fn().mockResolvedValue(versionOk)
  const { kv } = controllableKV()
  const engine = new SyncEngine({ request: request as unknown as ApiLike['request'] }, {}, kv, { actor: null, appVersion })
  await engine.checkVersion()
  return {
    path: request.mock.calls[0][1] as string,
    deviceId: encodeURIComponent((engine as unknown as { deviceId: string }).deviceId),
  }
}

describe('version poll reports the app version', () => {
  it('no getter adds no version params', async () => {
    const { path, deviceId } = await pollPath()
    expect(path).toBe(`/api/v1/sync/version?deviceId=${deviceId}&queueCount=0`)
  })

  it('getter returning null adds no version params', async () => {
    const { path, deviceId } = await pollPath(() => null)
    expect(path).toBe(`/api/v1/sync/version?deviceId=${deviceId}&queueCount=0`)
  })

  it('adds both params, URL-encoded', async () => {
    const { path, deviceId } = await pollPath(() => ({ appVersion: '2.29.0', nativeVersionCode: 14 }))
    expect(path).toBe(`/api/v1/sync/version?deviceId=${deviceId}&appVersion=2.29.0&nativeVersionCode=14&queueCount=0`)
    const odd = await pollPath(() => ({ appVersion: 'a b&c' }))
    expect(odd.path).toContain('&appVersion=a%20b%26c')
  })

  it('only the present field is added', async () => {
    const a = await pollPath(() => ({ appVersion: 'builtin' }))
    expect(a.path).toBe(`/api/v1/sync/version?deviceId=${a.deviceId}&appVersion=builtin&queueCount=0`)
    const b = await pollPath(() => ({ nativeVersionCode: 7 }))
    expect(b.path).toBe(`/api/v1/sync/version?deviceId=${b.deviceId}&nativeVersionCode=7&queueCount=0`)
  })

  it('a throwing getter still polls without version params', async () => {
    const { path, deviceId } = await pollPath(() => { throw new Error('boom') })
    expect(path).toBe(`/api/v1/sync/version?deviceId=${deviceId}&queueCount=0`)
  })
})

const T0 = Date.parse('2026-10-19T08:00:00Z')
type Item = { idempotencyKey: string }
type Result = { status: string; retryable?: boolean; error?: string; code?: string }

function make(opts: { seed?: Record<string, string>; onReconcile?: () => void } = {}) {
  const s = {
    batch: (() => ({ status: 'ok' })) as () => Result,
    batchGate: null as Promise<void> | null,
    versionHangs: false,
    inboundBusy: false,
  }
  const request = vi.fn(async (_method: string, path: string, body?: { items: Item[] }) => {
    if (path.includes('/sync/version')) {
      if (s.versionHangs) await new Promise(() => {})
      return versionOk
    }
    if (path.includes('/sync/inbound')) {
      if (s.inboundBusy) throw Object.assign(new Error('busy'), { status: 429, kind: 'http', retryAfterMs: 30_000 })
      return { data: [] }
    }
    if (s.batchGate) await s.batchGate
    return { data: { processed: body!.items.length, version: 0, results: body!.items.map((i) => ({ idempotencyKey: i.idempotencyKey, ...s.batch() })) } }
  })
  const { kv } = controllableKV(opts.seed)
  const engine = new SyncEngine({ request: request as unknown as ApiLike['request'] }, { onReconcile: opts.onReconcile }, kv, { actor: null })
  const paths = (part: string) => request.mock.calls.map((c) => c[1] as string).filter((p) => p.includes(part))
  const base = `/api/v1/sync/version?deviceId=${encodeURIComponent(engine.deviceId)}`
  return { s, engine, request, base, polls: () => paths('/sync/version'), batches: () => paths('/sync/batch') }
}

/** Queue a sale without the enqueue-time flush. */
async function queue(engine: SyncEngine) {
  vi.stubGlobal('navigator', { onLine: false })
  await engine.enqueue('order', { total: 1 })
  vi.stubGlobal('navigator', { onLine: true })
}

describe('version poll reports the data that has not been sent', () => {
  it('two waiting items send their count and the age of the oldest', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(T0)
    const { engine, base, polls } = make()
    await queue(engine)
    vi.setSystemTime(T0 + 60_000)
    await queue(engine)
    vi.setSystemTime(T0 + 90_000)
    await engine.checkVersion()
    expect(polls()).toEqual([`${base}&queueCount=2&queueAgeSec=90`])
  })

  it('a parked item is not counted', async () => {
    const { s, engine, base, polls } = make()
    s.batch = () => ({ status: 'error', retryable: false, error: 'ditolak' })
    await queue(engine)
    for (let i = 0; i < MAX_ATTEMPTS; i++) await engine.flushNow()
    expect(engine.outbox.deadLettered()).toHaveLength(1)
    await engine.checkVersion()
    expect(polls()).toEqual([`${base}&queueCount=0`])
  })

  it('a report that fails leaves the poll as it was', async () => {
    vi.spyOn(queueReportModule, 'queueReport').mockImplementation(() => { throw new Error('boom') })
    const { engine, base, polls } = make()
    await engine.checkVersion()
    expect(polls()).toEqual([base])
  })

  it('an unreadable stored queue is reported as unknown while nothing waits, and as a count once something does', async () => {
    const { engine, base, polls } = make({ seed: { [OUTBOX_KEY]: 'not json' } })
    expect(engine.outboxCorruption()).not.toBeNull()
    await engine.checkVersion()
    expect(polls()).toEqual([`${base}&queueCount=unknown`])
    await queue(engine)
    await engine.checkVersion()
    expect(polls()[1]).toMatch(/&queueCount=1&queueAgeSec=\d+$/)
  })
})

describe('a queue that empties after it was reported is reported at once', () => {
  it('polls exactly once more, and each item is posted once', async () => {
    const { engine, request, base, polls, batches } = make()
    await queue(engine)
    await queue(engine)
    await engine.checkVersion()
    await engine.flushNow()
    expect(polls()).toEqual([expect.stringContaining('&queueCount=2&'), `${base}&queueCount=0`])
    await engine.flushNow()
    expect(polls()).toHaveLength(2)
    expect(batches()).toHaveLength(1)
    const posted = request.mock.calls.find((c) => (c[1] as string).includes('/sync/batch'))![2]
    expect(posted!.items).toHaveLength(2)
  })

  it('no extra poll when the last poll reported nothing', async () => {
    const { engine, polls } = make()
    await engine.checkVersion()
    await queue(engine)
    await engine.flushNow()
    expect(polls()).toHaveLength(1)
  })

  it.each([
    ['as none waiting', undefined, '&queueCount=0'],
    ['as unknown', { [OUTBOX_KEY]: 'not json' }, '&queueCount=unknown'],
  ])('once the empty queue is reported %s, a later send adds no poll', async (_name, seed, reported) => {
    const { engine, base, polls, batches } = make({ seed })
    await queue(engine)
    await engine.checkVersion()
    await engine.flushNow()
    expect(polls()[1]).toBe(`${base}${reported}`)
    await queue(engine)
    await engine.flushNow()
    expect(batches()).toHaveLength(2)
    expect(polls()).toHaveLength(2)
  })

  it('no extra poll while an item still waits', async () => {
    const { s, engine, polls } = make()
    s.batch = () => ({ status: 'error', retryable: true, error: 'coba lagi' })
    await queue(engine)
    await engine.checkVersion()
    await engine.flushNow()
    expect(engine.pendingCount()).toBe(1)
    expect(polls()).toHaveLength(1)
  })

  it('a server pause also holds the extra poll', async () => {
    let release!: () => void
    const { s, engine, polls } = make()
    s.batchGate = new Promise<void>((r) => { release = r })
    await queue(engine)
    await engine.checkVersion()
    const flushing = engine.flushNow()
    s.inboundBusy = true
    await engine.pollInbound()
    release()
    await flushing
    expect(engine.pendingCount()).toBe(0)
    expect(polls()).toHaveLength(1)
  })

  it('a retired engine does not poll', async () => {
    const holder: { engine?: SyncEngine } = {}
    const made = make({ onReconcile: () => holder.engine!.dispose() })
    holder.engine = made.engine
    await queue(made.engine)
    await made.engine.checkVersion()
    await made.engine.flushNow()
    expect(made.engine.pendingCount()).toBe(0)
    expect(made.polls()).toHaveLength(1)
  })

  it('the flush does not wait for the extra poll', async () => {
    const { s, engine, polls } = make()
    await queue(engine)
    await engine.checkVersion()
    s.versionHangs = true
    await expect(engine.flushNow()).resolves.toMatchObject({ processed: 1 })
    expect(polls()).toHaveLength(2)
  })
})
