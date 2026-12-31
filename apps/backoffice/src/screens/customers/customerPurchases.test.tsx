import { describe, expect, it, vi } from 'vitest'
import { find, mount } from '../../testing/hookHarness'

const h = vi.hoisted(() => ({ outletId: 'o1', total: 60, error: null as string | null, asked: 0 }))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  ...(await import('../../testing/hookHarness')).hooks,
}))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: (fn: () => unknown) => {
    const src = String(fn)
    let data: unknown = []
    if (src.includes('getCustomer')) data = { id: 'c1', name: 'Dewi', points: 0 }
    if (src.includes('listOrders')) {
      // One page of the answer, as the server pages it; it repeats the page that was asked for.
      const { page, limit } = fn() as { page: number; limit: number }
      h.asked = page
      const rows = Math.max(0, Math.min(limit, h.total - (page - 1) * limit))
      data = { data: Array.from({ length: rows }, (_, i) => ({ id: `o${i}` })), meta: { total: h.total, page, limit } }
    }
    return { data, error: src.includes('listOrders') ? h.error : null, loading: false, refetch: async () => {} }
  },
}))
vi.mock('../../api', () => ({ api: { getCustomer: () => Promise.resolve(), listOrders: (p: unknown) => p, listTags: () => [], listInteractions: () => [], listPointTransactions: () => [], listRewardGrants: () => [] } }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outletId: h.outletId }) }))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }))
vi.mock('../warehouses/useStockWriteGuard', () => ({ useStockWriteGuard: () => {} }))

import { Pagination } from '../../ui/Pagination'
import CustomerDetail from './CustomerDetail'
import { PurchaseHistoryCard } from './CustomerDetailSections'

const open = () => {
  Object.assign(h, { outletId: 'o1', total: 60, error: null, asked: 0 })
  const render = mount(() => CustomerDetail({ customerId: 'c1', loyaltyEnabled: false, onBack: () => {}, onEdit: () => {} }))
  const card = () => find(render(), PurchaseHistoryCard)!.props as unknown as { orders: unknown[]; total: number; footer: unknown }
  const pager = () => find(card().footer, Pagination)?.props as unknown as
    { page: number; totalPages: number; onChange: (p: number) => void } | undefined
  return { card, pager }
}

describe('the purchases of one customer', () => {
  it('counts all purchases, not only the page on show', () => {
    const { card } = open()
    expect(card().orders).toHaveLength(25)
    expect(card().total).toBe(60)
  })

  it('reaches the purchases after the 25th through the pager', () => {
    const { card, pager } = open()
    expect(pager()).toMatchObject({ page: 1, totalPages: 3 })
    pager()!.onChange(3)
    expect(card().orders).toHaveLength(10)
    expect(h.asked).toBe(3)
  })

  it('has no pager for 25 purchases or fewer', () => {
    const { card, pager } = open()
    h.total = 25
    expect(card().total).toBe(25)
    expect(pager()).toBeUndefined()
  })

  it('goes back to the last page when the page on show is past the end', () => {
    const { pager } = open()
    pager()!.onChange(3)
    h.total = 30
    expect(pager()).toMatchObject({ page: 2, totalPages: 2 })
    expect(h.asked).toBe(2)
  })

  it('stays on the page while the answer is an error', () => {
    const { pager } = open()
    pager()!.onChange(3)
    h.total = 30
    h.error = 'offline'
    expect(pager()!.page).toBe(3)
  })

  it('starts again on page 1 for another outlet', () => {
    const { pager } = open()
    pager()!.onChange(2)
    expect(pager()!.page).toBe(2)
    h.outletId = 'o2'
    expect(pager()!.page).toBe(1)
    expect(h.asked).toBe(1)
  })
})
