import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useApprovalCount } from '../screens/approvals/useApprovalCount'
import { useErpWaiting } from '../screens/integration/useErpWaiting'
import { useOpenSaleMarks } from '../screens/reports/useOpenSaleMarks'
import { useOversellOpenCount } from '../screens/reports/useOversellOpenCount'
import { useTabletAttention } from '../screens/settings/useTabletAttention'
import { useLateSalesCount } from '../screens/stockcount/useLateSalesCount'
import { useSyncReviewCount } from '../screens/syncReview/useSyncReviewCount'

const h = vi.hoisted(() => ({
  query: { data: undefined as unknown, error: null as string | null, loading: true },
  options: [] as unknown[],
}))
vi.mock('./usePolledQuery', () => ({
  usePolledQuery: (_f: unknown, _d: unknown, _i: unknown, options: unknown) => {
    h.options.push(options)
    return { ...h.query, refetch: async () => {} }
  },
}))

function read<T>(hook: () => T): T {
  let value!: T
  const Probe = () => { value = hook(); return null }
  renderToStaticMarkup(<Probe />)
  return value
}

const HOOKS: [string, () => unknown][] = [
  ['approvals', () => useApprovalCount(true)],
  ['sync review', () => useSyncReviewCount(true)],
  ['ERP', () => useErpWaiting(true)],
  ['tablets', () => useTabletAttention(true, null)],
  ['stock minus', () => useOversellOpenCount(true, null)],
  ['late sales', () => useLateSalesCount(true, null).count],
  ['marked sales', () => useOpenSaleMarks(true, null)],
]

describe('menu counts', () => {
  beforeEach(() => { h.options.length = 0 })

  it.each(HOOKS)('%s: unknown, not zero, when nothing could be loaded; tries again sooner', (_name, hook) => {
    h.query = { data: undefined, error: 'Terjadi gangguan di server.', loading: false }
    expect(read(hook)).toBeNull()
    expect(h.options).toEqual([{ retryFast: true }])
  })

  it('late sales: a number is known, a failure and a load are not', () => {
    h.query = { data: undefined, error: null, loading: true }
    expect(read(() => useLateSalesCount(true, null))).toEqual({ count: 0, known: false })
    h.query = { data: undefined, error: 'x', loading: false }
    expect(read(() => useLateSalesCount(true, null))).toEqual({ count: null, known: false })
    h.query = { data: 0, error: 'x', loading: false }
    expect(read(() => useLateSalesCount(true, null))).toEqual({ count: 0, known: true })
    // An older server answers something else: it counts as none.
    h.query = { data: {}, error: null, loading: false }
    expect(read(() => useLateSalesCount(true, null))).toEqual({ count: 0, known: true })
  })
})
