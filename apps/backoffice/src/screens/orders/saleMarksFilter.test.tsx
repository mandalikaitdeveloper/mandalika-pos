import { describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { OrderFilters } from '../reports/orderQuery'

const h = vi.hoisted(() => ({
  filters: undefined as unknown, buttons: new Map<string, () => void>(),
  selects: new Map<string, (e: { target: { value: string } }) => void>(),
}))
vi.mock('../../ui/Field', () => ({
  Input: () => null,
  ListSearch: () => null,
  Select: (p: { id: string; onChange: (e: { target: { value: string } }) => void }) => {
    h.selects.set(p.id, p.onChange)
    return null
  },
}))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { role: 'admin', permissions: [] } }) }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outletId: '' }) }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../ui/Button', () => ({
  Button: (p: { children: ReactNode; onClick?: () => void }) => {
    if (typeof p.children === 'string' && p.onClick) h.buttons.set(p.children, p.onClick)
    return null
  },
}))
vi.mock('../../lib/router/useRoute', () => ({ useRoute: () => ({ path: [], query: {} }) }))
vi.mock('../../lib/router/useListState', () => ({
  useListState: () => [{ q: '', status: '', bayar: '', tanda: 'gift', dari: '', sampai: '', semua: false, hal: 1, per: 50 }, () => {}],
}))
vi.mock('../reports/useUrlSearchText', () => ({ useUrlSearchText: () => ['', () => {}] }))
vi.mock('../reports/useHistoricalPaymentIds', () => ({ useHistoricalPaymentIds: () => [] }))
vi.mock('../reports/useOrderReport', () => ({
  useOrderReport: (filters: unknown) => {
    h.filters = filters
    const idle = { data: undefined, error: null, loading: true, refetch: async () => {} }
    return { summary: idle, list: idle }
  },
}))

import { OrdersPanel } from '../Orders'
import { TransactionFilters } from './TransactionFilters'

describe('the mark filter', () => {
  it('goes from the URL to the list and summary requests', () => {
    renderToStaticMarkup(<OrdersPanel outlets={[]} />)
    expect((h.filters as OrderFilters).mark).toBe('gift')
  })

  it('is set by its own field and named in the filter summary', () => {
    const onChange = vi.fn()
    const html = renderToStaticMarkup(
      <TransactionFilters value={{ q: '', status: '', bayar: '', tanda: 'gift', dateFrom: '', dateTo: '', semua: true }}
        today="2026-12-31" payments={[]} onChange={onChange} />,
    )
    expect(html).toContain('Semua tanggal · Hadiah perlu dicek')
    h.selects.get('orders-tanda')!({ target: { value: 'price' } })
    expect(onChange).toHaveBeenCalledWith({ tanda: 'price' })
  })

  it('is cleared by "Atur ulang"', () => {
    const onChange = vi.fn()
    renderToStaticMarkup(
      <TransactionFilters value={{ q: '', status: '', bayar: '', tanda: 'gift', dateFrom: '', dateTo: '', semua: true }}
        today="2026-12-31" payments={[]} onChange={onChange} />,
    )
    h.buttons.get('Atur ulang')!()
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ tanda: '' }))
  })
})
