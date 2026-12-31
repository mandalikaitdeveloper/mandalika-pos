import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type B = { id: string; version: string; status: string }
const h = vi.hoisted(() => ({
  native: true,
  next: null as null | { id: string; version: string; status: string },
  current: { bundle: { id: 'A', version: '2.3.0', status: 'success' } },
  reload: vi.fn(async () => {}),
  setMultiDelay: vi.fn(async () => {}),
  cancelDelay: vi.fn(async () => {}),
  set: vi.fn(async () => {}),
  getNextBundle: vi.fn(),
  currentFn: vi.fn(),
  getFailedUpdate: vi.fn(),
  addListener: vi.fn(async () => ({ remove: async () => {} })),
  store: new Map<string, string>(),
  storageBroken: false,
}))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => h.native } }))
vi.mock('@capgo/capacitor-updater', () => ({
  CapacitorUpdater: {
    getNextBundle: h.getNextBundle,
    current: h.currentFn,
    reload: h.reload,
    setMultiDelay: h.setMultiDelay,
    cancelDelay: h.cancelDelay,
    set: h.set,
    getFailedUpdate: h.getFailedUpdate,
    addListener: h.addListener,
  },
}))

const queued = (over: Partial<B> = {}): B => ({ id: 'B', version: '2.4.0', status: 'pending', ...over })

beforeEach(() => {
  h.native = true
  h.next = queued()
  h.current = { bundle: { id: 'A', version: '2.3.0', status: 'success' } }
  h.store.clear()
  h.storageBroken = false
  h.reload.mockReset().mockResolvedValue(undefined)
  h.setMultiDelay.mockReset().mockResolvedValue(undefined)
  h.cancelDelay.mockClear()
  h.set.mockClear()
  h.getNextBundle.mockReset().mockImplementation(async () => h.next)
  h.currentFn.mockReset().mockImplementation(async () => h.current)
  h.getFailedUpdate.mockReset().mockResolvedValue(null)
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => {
      if (h.storageBroken) throw new Error('blocked')
      return h.store.get(k) ?? null
    },
    setItem: (k: string, v: string) => {
      if (h.storageBroken) throw new Error('blocked')
      h.store.set(k, v)
    },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const run = async () => {
  const { startupOta } = await import('./otaUpdate')
  vi.useFakeTimers()
  const p = startupOta()
  await vi.advanceTimersByTimeAsync(10_000)
  await p
}

describe('decideColdApply (pure)', () => {
  const dec = async (o: Parameters<typeof import('./otaUpdate').decideColdApply>[0]) => (await import('./otaUpdate')).decideColdApply(o)
  it('applies a pending bundle over a confirmed current one', async () => {
    expect(await dec({ next: { id: 'B', status: 'pending' }, current: { id: 'A', status: 'success' }, triedId: null })).toBe('apply')
  })
  it.each([
    ['nothing queued', { next: null, current: { id: 'A', status: 'success' }, triedId: null }, 'none'],
    ['builtin queued', { next: { id: 'builtin', status: 'success' }, current: { id: 'A', status: 'success' }, triedId: null }, 'builtin'],
    ['errored bundle', { next: { id: 'B', status: 'error' }, current: { id: 'A', status: 'success' }, triedId: null }, 'unusable'],
    ['still downloading', { next: { id: 'B', status: 'downloading' }, current: { id: 'A', status: 'success' }, triedId: null }, 'unusable'],
    ['queued is the running bundle', { next: { id: 'A', status: 'pending' }, current: { id: 'A', status: 'success' }, triedId: null }, 'same'],
    ['current not yet confirmed', { next: { id: 'B', status: 'pending' }, current: { id: 'A', status: 'pending' }, triedId: null }, 'current-unconfirmed'],
    ['apply already tried for this id', { next: { id: 'B', status: 'pending' }, current: { id: 'A', status: 'success' }, triedId: 'B' }, 'already-tried'],
  ] as const)('%s -> %s', async (_n, o, want) => {
    expect(await dec(o as never)).toBe(want)
  })
  it('treats the builtin current bundle as confirmed', async () => {
    expect(await dec({ next: { id: 'B', status: 'pending' }, current: { id: 'builtin', status: 'success' }, triedId: null })).toBe('apply')
  })
  it('a tried marker for another id does not block', async () => {
    expect(await dec({ next: { id: 'C', status: 'pending' }, current: { id: 'A', status: 'success' }, triedId: 'B' })).toBe('apply')
  })
})

describe('startupOta (cold-start apply)', () => {
  it('arms the kill delay first, then applies a queued bundle once via reload() only', async () => {
    const order: string[] = []
    h.setMultiDelay.mockImplementation(async () => { order.push('arm') })
    h.reload.mockImplementation(async () => { order.push('reload') })
    await run()
    expect(order).toEqual(['arm', 'reload'])
    expect(h.setMultiDelay).toHaveBeenCalledWith({ delayConditions: [{ kind: 'kill' }] })
    expect(h.cancelDelay).not.toHaveBeenCalled()
    expect(h.set).not.toHaveBeenCalled()
  })
  it('writes the per-bundle marker BEFORE reloading', async () => {
    let markerAtReload: string | null = null
    h.reload.mockImplementation(async () => { markerAtReload = h.store.get('mandalika.pos.otaColdApplyTried') ?? null })
    await run()
    expect(markerAtReload).toBe('B')
  })
  it('does not loop: a second boot with the same bundle still queued (failed apply) does not reload again', async () => {
    await run()
    await run()
    expect(h.reload).toHaveBeenCalledTimes(1)
    expect(h.setMultiDelay).toHaveBeenCalledTimes(2) // still armed on every boot
  })
  it('applies a newer bundle even after an earlier one was tried', async () => {
    await run()
    h.next = queued({ id: 'C', version: '2.5.0' })
    await run()
    expect(h.reload).toHaveBeenCalledTimes(2)
  })
  it.each([
    ['nothing queued', () => { h.next = null }],
    ['builtin queued', () => { h.next = queued({ id: 'builtin', status: 'success' }) }],
    ['errored bundle (Capgo marked it failed)', () => { h.next = queued({ status: 'error' }) }],
    ['queued id equals the running id', () => { h.next = queued({ id: 'A' }) }],
    ['current bundle unconfirmed (freshly applied, no notifyAppReady yet)', () => { h.current = { bundle: { id: 'A', version: '2.3.0', status: 'pending' } } }],
    ['storage unavailable (loop guard impossible)', () => { h.storageBroken = true }],
  ])('skips the apply but still arms: %s', async (_n, setup) => {
    setup()
    await run()
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.setMultiDelay).toHaveBeenCalledTimes(1)
  })
  it('a failing reload still waits for the dying page before boot continues, and the marker stays', async () => {
    h.reload.mockRejectedValue(new Error('Reload failed after applying pending bundle'))
    const { startupOta } = await import('./otaUpdate')
    vi.useFakeTimers()
    let done = false
    void startupOta().then(() => { done = true })
    await vi.advanceTimersByTimeAsync(1500)
    expect(done).toBe(false) // a native failure re-loads the WebView: do not start storage hydrate yet
    await vi.advanceTimersByTimeAsync(2000)
    expect(done).toBe(true)
    expect(h.reload).toHaveBeenCalledTimes(1)
    expect(h.store.get('mandalika.pos.otaColdApplyTried')).toBe('B')
  })
  it('swallows plugin errors and still resolves', async () => {
    h.getNextBundle.mockRejectedValue(new Error('no plugin method'))
    await expect(run()).resolves.toBeUndefined()
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.setMultiDelay).toHaveBeenCalledTimes(1)
  })
  it('never hangs boot when the plugin never answers', async () => {
    h.getNextBundle.mockImplementation(() => new Promise(() => {}))
    h.setMultiDelay.mockImplementation(() => new Promise(() => {}))
    const { startupOta } = await import('./otaUpdate')
    vi.useFakeTimers()
    let done = false
    void startupOta().then(() => { done = true })
    await vi.advanceTimersByTimeAsync(3500)
    expect(done).toBe(true)
    expect(h.reload).not.toHaveBeenCalled()
  })
  it('waits for the reload to take effect instead of continuing at once, but not forever', async () => {
    h.reload.mockImplementation(() => new Promise(() => {})) // WebView never replaced
    const { startupOta } = await import('./otaUpdate')
    vi.useFakeTimers()
    let done = false
    void startupOta().then(() => { done = true })
    await vi.advanceTimersByTimeAsync(5000)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(4000)
    expect(done).toBe(true)
  })
  it('is a silent no-op off-device', async () => {
    h.native = false
    const { startupOta } = await import('./otaUpdate')
    await expect(startupOta()).resolves.toBeUndefined()
    expect(h.setMultiDelay).not.toHaveBeenCalled()
    expect(h.getNextBundle).not.toHaveBeenCalled()
    expect(h.reload).not.toHaveBeenCalled()
  })
})

describe('a version that failed to start is not applied again', () => {
  const FAILED_KEY = 'mandalika.pos.otaFailedBundles'
  const failed = (version = '2.4.0', checksum = 'sum-1') => ({ bundle: { id: 'gone', version, checksum, status: 'error' } })
  const copy = (over: Partial<B & { checksum: string }> = {}) => ({ ...queued({ id: 'B2' }), checksum: 'sum-1', ...over })
  const stored = () => JSON.parse(h.store.get(FAILED_KEY) ?? '[]')

  it('decides failed-before by version and checksum, whatever the bundle id', async () => {
    const { decideColdApply } = await import('./otaUpdate')
    const current = { id: 'A', status: 'success' }
    const list = [{ version: '2.4.0', checksum: 'sum-1' }]
    const next = { id: 'B2', status: 'pending', version: '2.4.0', checksum: 'sum-1' }
    expect(decideColdApply({ next, current, triedId: 'B', failed: list })).toBe('failed-before')
    expect(decideColdApply({ next: { ...next, version: '2.4.1' }, current, triedId: 'B', failed: list })).toBe('apply')
    expect(decideColdApply({ next: { ...next, checksum: 'sum-2' }, current, triedId: 'B', failed: list })).toBe('apply')
  })
  it('remembers the failed bundle and does not reload into the same version under a new id', async () => {
    h.getFailedUpdate.mockResolvedValueOnce(failed())
    h.next = copy()
    await run()
    await run() // the plugin reports a failed bundle once: the stored list has to carry it
    expect(h.reload).not.toHaveBeenCalled()
    expect(stored()).toEqual([{ version: '2.4.0', checksum: 'sum-1' }])
  })
  it('waits for a report that is slower than the queue before deciding', async () => {
    h.getFailedUpdate.mockImplementation(() => new Promise((r) => setTimeout(() => r(failed()), 500)))
    h.next = copy()
    await run()
    expect(h.reload).not.toHaveBeenCalled()
  })
  it('stores the failed bundle before it looks at the queue decision', async () => {
    h.getFailedUpdate.mockResolvedValueOnce(failed())
    h.next = copy({ version: '2.5.0' })
    let atReload: unknown
    h.reload.mockImplementation(async () => { atReload = stored() })
    await run()
    expect(atReload).toEqual([{ version: '2.4.0', checksum: 'sum-1' }])
  })
  it.each([
    ['a higher version', { version: '2.5.0' }],
    ['the same number with another checksum', { checksum: 'sum-2' }],
  ])('applies %s as always', async (_n, over) => {
    h.getFailedUpdate.mockResolvedValueOnce(failed())
    h.next = copy(over)
    await run()
    expect(h.reload).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['reports nothing', () => h.getFailedUpdate.mockResolvedValue(undefined)],
    ['answers without a bundle', () => h.getFailedUpdate.mockResolvedValue({})],
    ['rejects', () => h.getFailedUpdate.mockRejectedValue(new Error('older app'))],
    ['throws', () => h.getFailedUpdate.mockImplementation(() => { throw new Error('no such method') })],
    ['never answers', () => h.getFailedUpdate.mockImplementation(() => new Promise(() => {}))],
    ['left a broken list behind', () => h.store.set(FAILED_KEY, '{oops')],
  ])('applies the queued bundle as before when the updater %s', async (_n, setup) => {
    setup()
    await run()
    expect(h.reload).toHaveBeenCalledTimes(1)
  })
  it('adds no time to the start when the updater never answers anything', async () => {
    h.getNextBundle.mockImplementation(() => new Promise(() => {}))
    h.setMultiDelay.mockImplementation(() => new Promise(() => {}))
    h.getFailedUpdate.mockImplementation(() => new Promise(() => {}))
    const { startupOta } = await import('./otaUpdate')
    vi.useFakeTimers()
    let done = false
    void startupOta().then(() => { done = true })
    await vi.advanceTimersByTimeAsync(3000)
    expect(done).toBe(true)
  })
  it('keeps an answer that arrives too late for this start', async () => {
    h.getFailedUpdate.mockImplementation(() => new Promise((r) => setTimeout(() => r(failed()), 5000)))
    h.next = null
    await run()
    expect(stored()).toEqual([{ version: '2.4.0', checksum: 'sum-1' }])
  })
  it('leaves the report with the updater while storage is unavailable', async () => {
    h.storageBroken = true
    await run()
    expect(h.getFailedUpdate).not.toHaveBeenCalled()
    expect(h.reload).not.toHaveBeenCalled()
  })
  it('stores a bundle reported without a checksum, and holds back its copy without one', async () => {
    h.getFailedUpdate.mockResolvedValueOnce({ bundle: { id: 'gone', version: '2.4.0', status: 'error' } })
    h.next = queued({ id: 'B2' })
    await run()
    await run()
    expect(stored()).toEqual([{ version: '2.4.0', checksum: '' }])
    expect(h.reload).not.toHaveBeenCalled()
  })
  it('reads past malformed entries in the stored list', async () => {
    h.store.set(FAILED_KEY, JSON.stringify([null, { version: 2 }, { version: '2.4.0', checksum: 'sum-1' }]))
    h.next = copy()
    await run()
    expect(h.reload).not.toHaveBeenCalled()
    h.next = copy({ version: '2.5.0' })
    await run()
    expect(h.reload).toHaveBeenCalledTimes(1)
  })
  it('keeps the newest five, newest first', async () => {
    for (const n of [1, 2, 3, 4, 5, 6, 3]) {
      h.getFailedUpdate.mockResolvedValueOnce(failed(`2.4.${n}`))
      h.next = null
      await run()
    }
    expect(stored().map((f: { version: string }) => f.version)).toEqual(['2.4.3', '2.4.6', '2.4.5', '2.4.4', '2.4.2'])
  })
})

describe('a failed start the updater did not record', () => {
  const FAILED_KEY = 'mandalika.pos.otaFailedBundles'
  const TRIED_KEY = 'mandalika.pos.otaColdApplyTried'
  const bad = { ...queued(), checksum: 'sum-1' }
  const stored = () => JSON.parse(h.store.get(FAILED_KEY) ?? '[]')

  // The old bundle is back, the tried one is queued again and the updater has nothing to report.
  const restored = async () => {
    h.next = bad
    await run() // applies it
    await run() // the next page load finds the old bundle running
  }

  it('keeps the tried version, and neither announces it nor starts it by the button', async () => {
    await restored()
    expect(stored()).toEqual([{ version: '2.4.0', checksum: 'sum-1' }])
    const { watchOtaUpdates, reloadToApplyOta } = await import('./otaUpdate')
    const onReady = vi.fn()
    await watchOtaUpdates(onReady)
    expect(onReady).not.toHaveBeenCalled()
    await expect(reloadToApplyOta()).rejects.toThrow()
    expect(h.reload).toHaveBeenCalledTimes(1)
  })
  it('does not apply a new download of that version', async () => {
    await restored()
    h.next = { ...bad, id: 'B2' }
    await run()
    expect(h.reload).toHaveBeenCalledTimes(1)
  })
  it('counts an attempt made by the button too', async () => {
    h.next = bad
    const { reloadToApplyOta } = await import('./otaUpdate')
    let markerAtReload: string | undefined
    h.reload.mockImplementation(async () => { markerAtReload = h.store.get(TRIED_KEY) })
    await reloadToApplyOta()
    expect(markerAtReload).toBe('B')
    await run()
    expect(h.reload).toHaveBeenCalledTimes(1)
    expect(stored()).toEqual([{ version: '2.4.0', checksum: 'sum-1' }])
  })
  it('keeps nothing while the tried bundle is the running one and not yet confirmed', async () => {
    h.next = bad
    await run()
    h.current = { bundle: { id: 'B', version: '2.4.0', status: 'pending' } }
    await run()
    expect(stored()).toEqual([])
  })
  it('keeps nothing for a queued bundle that has lost its version', async () => {
    h.store.set(TRIED_KEY, 'B')
    h.next = { id: 'B', status: 'pending' } as never
    await run()
    expect(stored()).toEqual([])
    expect(h.reload).not.toHaveBeenCalled()
  })
  it('leaves the button working when storage is unavailable', async () => {
    h.storageBroken = true
    const { reloadToApplyOta } = await import('./otaUpdate')
    await reloadToApplyOta()
    expect(h.reload).toHaveBeenCalledTimes(1)
  })
  it.each([
    ['rejects', () => h.getNextBundle.mockRejectedValue(new Error('older app'))],
    ['throws', () => h.getNextBundle.mockImplementation(() => { throw new Error('no such method') })],
    ['never answers', () => h.getNextBundle.mockImplementation(() => new Promise(() => {}))],
  ])('still restarts by the button when the look at the queue %s', async (_n, setup) => {
    setup()
    const { reloadToApplyOta } = await import('./otaUpdate')
    vi.useFakeTimers()
    void reloadToApplyOta()
    await vi.advanceTimersByTimeAsync(1500)
    expect(h.reload).toHaveBeenCalledTimes(1)
  })
})
