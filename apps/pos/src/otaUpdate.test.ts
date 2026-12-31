import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Evt = { bundle: { id: string; version: string; checksum?: string } }
const h = vi.hoisted(() => ({
  native: true,
  listener: null as null | ((e: { bundle: { id: string; version: string; checksum?: string } }) => void),
  remove: vi.fn(async () => {}),
  next: null as null | { id: string; version: string },
  current: { bundle: { id: 'cur', version: '2.3.0' } },
  reload: vi.fn(async () => {}),
  addListener: vi.fn(),
  setMultiDelay: vi.fn(async () => {}),
  cancelDelay: vi.fn(async () => {}),
  set: vi.fn(async () => {}),
  setCustomId: vi.fn<(o: { customId: string }) => Promise<void>>(async () => {}),
  triggerUpdateCheck: vi.fn(async () => ({ status: 'queued', queued: true })),
}))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => h.native } }))
vi.mock('@capgo/capacitor-updater', () => ({
  CapacitorUpdater: {
    addListener: h.addListener,
    getNextBundle: async () => h.next,
    current: async () => h.current,
    reload: h.reload,
    setMultiDelay: h.setMultiDelay,
    cancelDelay: h.cancelDelay,
    set: h.set,
    setCustomId: h.setCustomId,
    triggerUpdateCheck: h.triggerUpdateCheck,
  },
}))

beforeEach(() => {
  h.native = true
  h.listener = null
  h.next = null
  h.remove.mockClear()
  h.reload.mockClear()
  h.setMultiDelay.mockReset()
  h.setMultiDelay.mockResolvedValue(undefined)
  h.cancelDelay.mockClear()
  h.set.mockClear()
  h.addListener.mockReset()
  h.addListener.mockImplementation(async (_n: string, fn: (e: Evt) => void) => { h.listener = fn; return { remove: h.remove } })
})

describe('OTA glue (C5)', () => {
  it('is a silent no-op off-device: no plugin call, no throw', async () => {
    h.native = false
    const { watchOtaUpdates, reloadToApplyOta } = await import('./otaUpdate')
    const onReady = vi.fn()
    const off = await watchOtaUpdates(onReady)
    expect(() => off()).not.toThrow()
    await expect(reloadToApplyOta()).resolves.toBeUndefined()
    expect(h.addListener).not.toHaveBeenCalled()
    expect(h.reload).not.toHaveBeenCalled()
    expect(onReady).not.toHaveBeenCalled()
  })
  it('reports a bundle from the updateAvailable event and unsubscribes', async () => {
    const { watchOtaUpdates } = await import('./otaUpdate')
    const onReady = vi.fn()
    const off = await watchOtaUpdates(onReady)
    expect(h.addListener).toHaveBeenCalledWith('updateAvailable', expect.any(Function))
    h.listener!({ bundle: { id: 'b1', version: '2.3.1' } })
    expect(onReady).toHaveBeenCalledWith({ version: '2.3.1' })
    off()
    expect(h.remove).toHaveBeenCalled()
  })
  it('picks up a bundle queued before mount, but not builtin or the running one', async () => {
    const { watchOtaUpdates } = await import('./otaUpdate')
    h.next = { id: 'b2', version: '2.3.2' }
    const a = vi.fn()
    await watchOtaUpdates(a)
    expect(a).toHaveBeenCalledWith({ version: '2.3.2' })
    h.next = { id: 'builtin', version: 'builtin' }
    const b = vi.fn()
    await watchOtaUpdates(b)
    expect(b).not.toHaveBeenCalled()
    h.next = { id: 'cur', version: '2.3.0' }
    const c = vi.fn()
    await watchOtaUpdates(c)
    expect(c).not.toHaveBeenCalled()
  })
  it('ignores a builtin updateAvailable event', async () => {
    const { watchOtaUpdates } = await import('./otaUpdate')
    const onReady = vi.fn()
    await watchOtaUpdates(onReady)
    h.listener!({ bundle: { id: 'builtin', version: 'builtin' } })
    expect(onReady).not.toHaveBeenCalled()
  })
  it('survives a failing listener registration', async () => {
    const { watchOtaUpdates } = await import('./otaUpdate')
    h.addListener.mockRejectedValue(new Error('no plugin'))
    await expect(watchOtaUpdates(vi.fn())).resolves.toEqual(expect.any(Function))
  })
  describe('a version that failed to start', () => {
    const bad = { version: '2.4.0', checksum: 'sum-1' }
    beforeEach(() => {
      vi.stubGlobal('localStorage', { getItem: (k: string) => (k === 'mandalika.pos.otaFailedBundles' ? JSON.stringify([bad]) : null), setItem: () => {} })
    })
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('is not announced, neither by the event nor by the first look, and the delay is still armed', async () => {
      const { watchOtaUpdates } = await import('./otaUpdate')
      h.next = { id: 'b9', ...bad }
      const onReady = vi.fn()
      await watchOtaUpdates(onReady)
      h.listener!({ bundle: { id: 'b10', ...bad } })
      expect(onReady).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(h.setMultiDelay).toHaveBeenCalled())
      h.listener!({ bundle: { id: 'b11', version: '2.4.0', checksum: 'sum-2' } })
      expect(onReady).toHaveBeenCalledWith({ version: '2.4.0' })
    })
    it('is not started by the button when it was queued after the prompt appeared', async () => {
      const { reloadToApplyOta } = await import('./otaUpdate')
      h.next = { id: 'b9', ...bad }
      // An error, so the screen says that the restart did not happen.
      await expect(reloadToApplyOta()).rejects.toThrow()
      expect(h.reload).not.toHaveBeenCalled()
      h.next = { id: 'b12', version: '2.5.0' }
      await reloadToApplyOta()
      expect(h.reload).toHaveBeenCalledTimes(1)
    })
  })
  it('reloadToApplyOta calls the plugin reload on-device', async () => {
    const { reloadToApplyOta } = await import('./otaUpdate')
    await reloadToApplyOta()
    expect(h.reload).toHaveBeenCalledTimes(1)
  })
  it('arms exactly a kill delay on device so a background cannot apply the queued bundle', async () => {
    const { armOtaKillDelay } = await import('./otaUpdate')
    await armOtaKillDelay()
    expect(h.setMultiDelay).toHaveBeenCalledTimes(1)
    expect(h.setMultiDelay).toHaveBeenCalledWith({ delayConditions: [{ kind: 'kill' }] })
  })
  it('arming is a silent no-op off-device and never throws when the plugin rejects', async () => {
    const { armOtaKillDelay } = await import('./otaUpdate')
    h.native = false
    await armOtaKillDelay()
    expect(h.setMultiDelay).not.toHaveBeenCalled()
    h.native = true
    h.setMultiDelay.mockRejectedValue(new Error('no plugin'))
    await expect(armOtaKillDelay()).resolves.toBeUndefined()
  })
  it('re-arms the delay whenever a bundle is queued (updateAvailable)', async () => {
    const { watchOtaUpdates } = await import('./otaUpdate')
    await watchOtaUpdates(vi.fn())
    h.listener!({ bundle: { id: 'b1', version: '2.4.0' } })
    await vi.waitFor(() => expect(h.setMultiDelay).toHaveBeenCalledWith({ delayConditions: [{ kind: 'kill' }] }))
  })
  it('the button path applies via reload() alone: no cancelDelay, no set, no extra delay calls', async () => {
    const { armOtaKillDelay, reloadToApplyOta } = await import('./otaUpdate')
    await armOtaKillDelay()
    h.setMultiDelay.mockClear()
    await reloadToApplyOta()
    expect(h.reload).toHaveBeenCalledTimes(1)
    expect(h.cancelDelay).not.toHaveBeenCalled()
    expect(h.set).not.toHaveBeenCalled()
    expect(h.setMultiDelay).not.toHaveBeenCalled()
  })
})

describe('the tablet names its outlet', () => {
  beforeEach(() => {
    vi.resetModules() // the outlet last announced is kept per app run
    h.setCustomId.mockReset()
    h.setCustomId.mockResolvedValue(undefined)
    h.triggerUpdateCheck.mockReset()
    h.triggerUpdateCheck.mockResolvedValue({ status: 'queued', queued: true })
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const busy = { status: 'already_running', queued: false }

  it('sets the outlet first, then asks for a check', async () => {
    const { announceOtaOutlet } = await import('./otaUpdate')
    await announceOtaOutlet('o1')
    expect(h.setCustomId).toHaveBeenCalledWith({ customId: 'o1' })
    expect(h.triggerUpdateCheck).toHaveBeenCalledTimes(1)
    expect(h.setCustomId.mock.invocationCallOrder[0]).toBeLessThan(h.triggerUpdateCheck.mock.invocationCallOrder[0])
  })
  it('does nothing for the same outlet again', async () => {
    const { announceOtaOutlet } = await import('./otaUpdate')
    await announceOtaOutlet('o1')
    await announceOtaOutlet('o1')
    expect(h.setCustomId).toHaveBeenCalledTimes(1)
    expect(h.triggerUpdateCheck).toHaveBeenCalledTimes(1)
  })
  it('clears the outlet without asking for a check', async () => {
    const { announceOtaOutlet } = await import('./otaUpdate')
    await announceOtaOutlet('o1')
    h.triggerUpdateCheck.mockClear()
    await announceOtaOutlet(null)
    expect(h.setCustomId).toHaveBeenLastCalledWith({ customId: '' })
    expect(h.triggerUpdateCheck).not.toHaveBeenCalled()
  })
  it('tries again every 30 seconds while a check is running, 5 times at most', async () => {
    vi.useFakeTimers()
    h.triggerUpdateCheck.mockResolvedValue(busy)
    const { announceOtaOutlet } = await import('./otaUpdate')
    void announceOtaOutlet('o1')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.triggerUpdateCheck).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(h.triggerUpdateCheck).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.triggerUpdateCheck).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(h.triggerUpdateCheck).toHaveBeenCalledTimes(6)
  })
  it('stops retrying when another outlet is announced', async () => {
    vi.useFakeTimers()
    h.triggerUpdateCheck.mockResolvedValue(busy)
    const { announceOtaOutlet } = await import('./otaUpdate')
    void announceOtaOutlet('o1')
    await vi.advanceTimersByTimeAsync(0)
    await announceOtaOutlet(null)
    h.triggerUpdateCheck.mockClear()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(h.triggerUpdateCheck).not.toHaveBeenCalled()
  })
  it('is silent when the plugin refuses, and tries a refused outlet again', async () => {
    const { announceOtaOutlet } = await import('./otaUpdate')
    h.setCustomId.mockRejectedValueOnce(new Error('no plugin'))
    await expect(announceOtaOutlet('o1')).resolves.toBeUndefined()
    expect(h.triggerUpdateCheck).not.toHaveBeenCalled()
    h.triggerUpdateCheck.mockRejectedValue(new Error('older app'))
    await expect(announceOtaOutlet('o1')).resolves.toBeUndefined()
    expect(h.setCustomId).toHaveBeenCalledTimes(2)
  })
  it('keeps the newer outlet when an older call fails late', async () => {
    const { announceOtaOutlet } = await import('./otaUpdate')
    let fail = (_: Error) => {}
    h.setCustomId.mockImplementationOnce(() => new Promise<void>((_, reject) => (fail = reject)))
    const older = announceOtaOutlet('o1')
    await vi.waitFor(() => expect(h.setCustomId).toHaveBeenCalledTimes(1))
    await announceOtaOutlet('o2')
    fail(new Error('late'))
    await older
    await announceOtaOutlet('o2')
    expect(h.setCustomId).toHaveBeenCalledTimes(2)
  })
  it('makes no call off-device', async () => {
    h.native = false
    const { announceOtaOutlet } = await import('./otaUpdate')
    await announceOtaOutlet('o1')
    expect(h.setCustomId).not.toHaveBeenCalled()
    expect(h.triggerUpdateCheck).not.toHaveBeenCalled()
  })
})

describe('a running app asks for updates', () => {
  const online = vi.fn(async () => true)
  beforeEach(() => {
    vi.useFakeTimers()
    online.mockReset()
    online.mockResolvedValue(true)
    h.triggerUpdateCheck.mockReset()
    h.triggerUpdateCheck.mockResolvedValue({ status: 'queued', queued: true })
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const start = async () => {
    const m = await import('./otaUpdate')
    return { every: m.OTA_CHECK_EVERY_MS, stop: m.startOtaPeriodicCheck(online) }
  }

  it('asks every 4 hours, not at start', async () => {
    const { every, stop } = await start()
    expect(every).toBe(4 * 60 * 60 * 1000)
    await vi.advanceTimersByTimeAsync(every - 1)
    expect(online).not.toHaveBeenCalled()
    expect(h.triggerUpdateCheck).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(h.triggerUpdateCheck).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(every)
    expect(h.triggerUpdateCheck).toHaveBeenCalledTimes(2)
    stop()
  })
  it('does not ask while the server cannot be reached', async () => {
    online.mockResolvedValueOnce(false)
    const { every, stop } = await start()
    await vi.advanceTimersByTimeAsync(every)
    expect(h.triggerUpdateCheck).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(every)
    expect(h.triggerUpdateCheck).toHaveBeenCalledTimes(1)
    stop()
  })
  it('never runs two checks at the same time', async () => {
    h.triggerUpdateCheck.mockReturnValue(new Promise(() => {}))
    const { every, stop } = await start()
    await vi.advanceTimersByTimeAsync(every * 3)
    expect(online).toHaveBeenCalledTimes(1)
    expect(h.triggerUpdateCheck).toHaveBeenCalledTimes(1)
    stop()
  })
  it('asks again after a check that failed', async () => {
    h.triggerUpdateCheck.mockRejectedValueOnce(new Error('older app'))
    const { every, stop } = await start()
    await vi.advanceTimersByTimeAsync(every * 2)
    expect(h.triggerUpdateCheck).toHaveBeenCalledTimes(2)
    stop()
  })
  it('only asks: nothing is applied', async () => {
    const { every, stop } = await start()
    await vi.advanceTimersByTimeAsync(every)
    expect(h.reload).not.toHaveBeenCalled()
    expect(h.set).not.toHaveBeenCalled()
    stop()
  })
  it('stops asking once stopped', async () => {
    const { every, stop } = await start()
    stop()
    await vi.advanceTimersByTimeAsync(every * 2)
    expect(h.triggerUpdateCheck).not.toHaveBeenCalled()
  })
  it('does nothing off-device', async () => {
    h.native = false
    const { every, stop } = await start()
    await vi.advanceTimersByTimeAsync(every)
    expect(online).not.toHaveBeenCalled()
    stop()
  })
})
