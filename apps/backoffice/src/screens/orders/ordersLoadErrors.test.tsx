import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Order } from '@mandalika/api'
import { answer, retry } from '../../testing/loadStates'

const h = vi.hoisted(() => ({ list: {} as Record<string, string> }))
vi.mock('../../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../../testing/loadStates')).polled }))
vi.mock('../../ui/Button', async () => ({ Button: (await import('../../testing/loadStates')).Button }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: 'me', role: 'admin', permissions: [] } }) }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outletId: null, activeOutletId: null, activeOutletName: null }) }))
vi.mock('../../lib/router/useRoute', () => ({ useRoute: () => ({ path: ['laporan', 'transaksi'], query: {} }) }))
vi.mock('../../lib/router/useListState', () => ({
  useListState: (schema: Record<string, { default: unknown }>) =>
    [{ ...Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, v.default])), ...h.list }, () => {}],
}))
vi.mock('../reports/useUrlSearchText', () => ({ useUrlSearchText: () => ['', () => {}] }))
vi.mock('../reports/useHistoricalPaymentIds', () => ({ useHistoricalPaymentIds: () => [] }))

import { OrdersPanel } from '../Orders'

const order = {
  id: 'o1', orderNumber: 'TRX-1', outletId: 'x', status: 'completed', total: 1000, subtotal: 1000, createdAt: '2026-12-01T03:00:00Z',
  paymentMethod: 'cash', cashierName: 'Sari', items: [],
} as unknown as Order
const page = (rows: Order[]) => ({ data: rows, meta: { total: rows.length, page: 1, limit: 25 } })
const view = () => renderToStaticMarkup(<OrdersPanel outlets={[]} />)

beforeEach(() => {
  h.list = {}
  answer({})
})

describe('the transaction list', () => {
  it('says it did not load instead of saying there is none', () => {
    answer({ listOrders: { error: 'gangguan' }, reportSummary: { error: 'gangguan' } })
    const html = view()
    expect(html).toContain('Daftar transaksi gagal dimuat. gangguan')
    expect(html).not.toContain('Tidak ada transaksi')
    expect(html).not.toContain('Data sebelumnya')
    expect(html).not.toContain('Total penjualan gagal dimuat.')
    expect(retry()).toEqual(['listOrders', 'reportSummary'])
  })

  it('keeps the rows when a later load fails', () => {
    answer({ listOrders: { data: page([order]), error: 'gangguan' }, reportSummary: { data: { totalSales: 1000 } } })
    const html = view()
    expect(html).toContain('TRX-1')
    expect(html).toContain('Daftar transaksi gagal dimuat. Data sebelumnya masih ditampilkan. gangguan')
  })

  it('says when only the total did not load', () => {
    answer({ listOrders: { data: page([order]) }, reportSummary: { error: 'gangguan' } })
    const html = view()
    expect(html).toContain('TRX-1')
    expect(html).toContain('Total penjualan gagal dimuat. gangguan')
    expect(retry()).toEqual(['reportSummary'])
  })

  it('shows only the range error for dates the wrong way round', () => {
    h.list = { dari: '2026-12-10', sampai: '2026-12-01' }
    answer({ listOrders: { error: 'gangguan' } })
    const html = view()
    expect(html).toContain('lebih akhir dari')
    expect(html).not.toContain('Daftar transaksi gagal dimuat.')
  })

  it('still says empty when there is none', () => {
    answer({ listOrders: { data: page([]) }, reportSummary: { data: { totalSales: 0 } } })
    const html = view()
    expect(html).toContain('Tidak ada transaksi')
    expect(html).not.toContain('gagal dimuat')
  })
})
