import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { useOpenSaleMarks } from './useOpenSaleMarks'

const h = vi.hoisted(() => ({ fetch: undefined as unknown, deps: [] as unknown[], calls: 0 }))
vi.mock('../../api', () => ({ api: { getOpenSaleMarkCount: async () => { h.calls++; return 7 } } }))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: (fetch: unknown, deps: unknown[]) => {
    Object.assign(h, { fetch, deps })
    return { data: undefined, error: null, loading: true, refetch: async () => {} }
  },
}))

/** What one render of the hook hands to the poll. */
const polled = (enabled: boolean, outletId: string | null) => {
  const Probe = () => { useOpenSaleMarks(enabled, outletId); return null }
  renderToStaticMarkup(<Probe />)
  return { fetch: h.fetch as () => Promise<number>, deps: h.deps }
}

describe('the request for the number of open marks', () => {
  beforeEach(() => { h.calls = 0 })

  it('is not sent for someone who does not see the number', async () => {
    await expect(polled(false, 'o1').fetch()).resolves.toBe(0)
    expect(h.calls).toBe(0)
    await expect(polled(true, 'o1').fetch()).resolves.toBe(7)
    expect(h.calls).toBe(1)
  })

  it('starts again when the outlet or the right changes', () => {
    expect(polled(true, 'o1').deps).toEqual([true, 'o1'])
    expect(polled(true, 'o2').deps).toEqual([true, 'o2'])
    expect(polled(false, null).deps).toEqual([false, null])
  })
})
