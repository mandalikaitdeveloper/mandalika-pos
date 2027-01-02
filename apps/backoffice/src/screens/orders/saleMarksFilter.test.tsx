import { describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { OrderFilters } from '../reports/orderQuery'

const h = vi.hoisted(() => ({
  filters: undefined as unknown, buttons: new Map<string, () => void>(),
  list: {} as Record<string, unknown>, patches: [] as unknown[], search: [] as string[], typed: '',
  marks: 0 as number | null,
  user: { role: 'admin', permissions: [] as string[] }, outletId: '', asked: [] as unknown[][],
}))
vi.mock('../../ui/Field', () => ({
  Input: () => null,
  ListSearch: () => null,
  Select: () => null,
}))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: h.user }) }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outletId: h.outletId }) }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../ui/Button', () => ({
  Button: (p: { children: ReactNode; onClick?: () => void }) => {
    if (typeof p.children === 'string' && p.onClick) h.buttons.set(p.children, p.onClick)
    return null
  },
}))
vi.mock('../../lib/router/useRoute', () => ({ useRoute: () => ({ path: [], query: {} }) }))
vi.mock('../../lib/router/useListState', () => ({
  useListState: () => [
    { q: '', status: '', bayar: '', tanda: 'gift', dari: '', sampai: '', semua: false, hal: 1, per: 50, ...h.list },
    (patch: unknown) => { h.patches.push(patch) },
  ],
}))
vi.mock('../reports/useUrlSearchText', () => ({ useUrlSearchText: () => [h.typed, (text: string) => { h.search.push(text) }] }))
vi.mock('../reports/useOpenSaleMarks', () => ({
  useOpenSaleMarks: (...args: unknown[]) => { h.asked.push(args); return h.marks },
}))
vi.mock('../reports/useHistoricalPaymentIds', () => ({ useHistoricalPaymentIds: () => [] }))
vi.mock('../reports/useOrderReport', () => ({
  useOrderReport: (filters: unknown) => {
    h.filters = filters
    const idle = { data: undefined, error: null, loading: true, refetch: async () => {} }
    return { summary: idle, list: idle }
  },
}))

import { OrdersPanel } from '../Orders'
import { appliedFilters } from './transactionFilterModel'
import { TransactionFilters } from './TransactionFilters'

describe('the mark filter', () => {
  it('goes from the URL to the list and summary requests', () => {
    renderToStaticMarkup(<OrdersPanel outlets={[]} />)
    expect((h.filters as OrderFilters).mark).toBe('gift')
  })

  it('names the selected mark and number of filters on the closed trigger', () => {
    const html = renderToStaticMarkup(
      <TransactionFilters value={{ q: '', status: '', bayar: '', tanda: 'gift', dateFrom: '', dateTo: '', semua: true }}
        today="2026-12-31" payments={[]} onChange={() => {}} />,
    )
    expect(html).toContain('Hapus tanda Hadiah perlu dicek')
    expect(html).toContain('Filter (1)')
    expect(html).not.toContain('role="dialog"')
  })

  it('lifts the date bounds only when switching to Belum dicek', () => {
    const empty = { status: '', bayar: '', tanda: '' }
    const open = { ...empty, tanda: 'open' }
    expect(appliedFilters(empty, open)).toEqual({ ...open, semua: true })
    expect(appliedFilters(open, { ...open, bayar: 'qris' })).toEqual({ ...open, bayar: 'qris' })
    expect(appliedFilters(open, empty)).toEqual(empty)
    expect(appliedFilters(empty, { ...empty, tanda: 'checked' })).not.toHaveProperty('semua')
  })
})

describe('the strip about open marks', () => {
  const view = (list: Record<string, unknown>, marks: number | null, typed = '') => {
    Object.assign(h, { list, marks, typed, patches: [], search: [] })
    h.buttons.clear()
    return renderToStaticMarkup(<OrdersPanel outlets={[]} />)
  }
  const strip = 'transaksi dengan tanda harga atau hadiah belum dicek.'

  it('says how many are open and leads to all of them, with every other filter cleared', () => {
    expect(view({ tanda: '', status: 'refunded', bayar: 'qris' }, 1200, 'INV')).toContain(`1.200 ${strip}`)
    h.buttons.get('Tampilkan semua')!()
    expect(h.search).toEqual([''])
    expect(h.patches).toEqual([{ tanda: 'open', semua: true, status: '', bayar: '', q: '', dari: '', sampai: '', hal: 1 }])
  })

  it('says that the number is not known', () => {
    expect(view({ tanda: '' }, null)).toContain('Jumlah tanda yang belum dicek belum diketahui.')
  })

  it('is left out at zero, and where all open ones are shown already', () => {
    expect(view({ tanda: '' }, 0)).not.toContain('belum dicek.')
    expect(view({ tanda: 'open', semua: true }, 2)).not.toContain(strip)
    for (const narrowed of [{ semua: false }, { status: 'completed' }, { bayar: 'qris' }]) {
      expect(view({ tanda: 'open', semua: true, ...narrowed }, 2)).toContain(strip)
    }
    expect(view({ tanda: 'open', semua: true }, 2, 'INV')).toContain(strip)
  })


  it('asks for the number only for those who may check and see the sales, in the chosen outlet', () => {
    const before = h.user
    try {
      for (const [role, permissions, enabled] of [
        ['admin', [], true],
        ['manager', ['view_transactions'], false],
        ['manager', ['view_transactions', 'void_any'], true],
        ['cashier', ['view_transactions', 'void_any'], false],
      ] as const) {
        Object.assign(h, { user: { role, permissions: [...permissions] }, outletId: 'o2', asked: [] })
        view({ tanda: '' }, 0)
        expect(h.asked).toEqual([[enabled, 'o2']])
      }
    } finally {
      Object.assign(h, { user: before, outletId: '' })
    }
  })
})
