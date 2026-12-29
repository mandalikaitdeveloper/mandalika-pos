import { beforeEach, describe, expect, it, vi } from 'vitest'

// No DOM lib in this package, so the hook's effect is run inline, again only when its dependencies change.
const h = vi.hoisted(() => ({
  stop: vi.fn(),
  start: vi.fn(),
  probe: vi.fn(async () => true),
  cleanup: undefined as unknown,
  deps: undefined as unknown[] | undefined,
}))
vi.mock('react', async (orig) => {
  const actual = await orig<typeof import('react')>()
  const useEffect = (fn: () => unknown, deps?: unknown[]) => {
    if (deps && h.deps && deps.every((d, i) => Object.is(d, h.deps![i]))) return
    h.deps = deps
    h.cleanup = fn()
  }
  return { ...actual, useEffect }
})
vi.mock('../api', () => ({ probeApiHost: h.probe }))
vi.mock('../otaUpdate', () => ({ startOtaPeriodicCheck: h.start }))

import { useOtaPeriodicCheck } from './useOtaPeriodicCheck'

beforeEach(() => {
  h.start.mockReset()
  h.start.mockReturnValue(h.stop)
  h.cleanup = undefined
  h.deps = undefined
})

describe('when the app asks for updates while it is open', () => {
  it('starts nothing while the app is starting', () => {
    useOtaPeriodicCheck(false)
    expect(h.start).not.toHaveBeenCalled()
  })
  it('keeps the same timer while the app renders again', () => {
    useOtaPeriodicCheck(true)
    useOtaPeriodicCheck(true)
    expect(h.start).toHaveBeenCalledTimes(1)
  })
  it('asks through the server probe once started, and stops with the app', () => {
    useOtaPeriodicCheck(true)
    expect(h.start).toHaveBeenCalledWith(h.probe)
    expect(h.cleanup).toBe(h.stop)
  })
})
