import { beforeEach, describe, expect, it, vi } from 'vitest'

// No DOM lib in this package, so the hook's effect is run inline.
const h = vi.hoisted(() => ({
  stop: vi.fn(),
  start: vi.fn(),
  probe: vi.fn(async () => true),
  cleanup: undefined as unknown,
}))
vi.mock('react', async (orig) => {
  const actual = await orig<typeof import('react')>()
  return { ...actual, useEffect: (fn: () => unknown) => void (h.cleanup = fn()) }
})
vi.mock('../api', () => ({ probeApiHost: h.probe }))
vi.mock('../otaUpdate', () => ({ startOtaPeriodicCheck: h.start }))

import { useOtaPeriodicCheck } from './useOtaPeriodicCheck'

beforeEach(() => {
  h.start.mockReset()
  h.start.mockReturnValue(h.stop)
  h.cleanup = undefined
})

describe('when the app asks for updates while it is open', () => {
  it('starts nothing while the app is starting', () => {
    useOtaPeriodicCheck(false)
    expect(h.start).not.toHaveBeenCalled()
  })
  it('asks through the server probe once started, and stops with the app', () => {
    useOtaPeriodicCheck(true)
    expect(h.start).toHaveBeenCalledWith(h.probe)
    expect(h.cleanup).toBe(h.stop)
  })
})
