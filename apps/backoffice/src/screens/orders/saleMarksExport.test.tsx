import { describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

// State that outlives a static render, so that what an export leaves behind shows in the next one.
const h = vi.hoisted(() => ({
  state: [] as unknown[], next: 0, tanda: 'gift', download: () => {}, asked: [] as unknown[], files: [] as string[],
}))
vi.mock('react', async (actual) => ({
  ...await actual<typeof import('react')>(),
  useState: (initial: unknown) => {
    const i = h.next++
    if (i >= h.state.length) h.state.push(typeof initial === 'function' ? (initial as () => unknown)() : initial)
    return [h.state[i], (v: unknown) => { h.state[i] = typeof v === 'function' ? (v as (old: unknown) => unknown)(h.state[i]) : v }]
  },
}))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { role: 'admin', permissions: [] } }) }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outletId: '', activeOutletId: '', activeOutletName: '' }) }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../ui/Button', () => ({
  Button: (p: { children: ReactNode; onClick?: () => void }) => {
    if (p.children === 'Unduh Excel') h.download = p.onClick!
    return null
  },
}))
vi.mock('../../ui/DataTable', () => ({ DataTable: (p: { titleActions: ReactNode }) => <>{p.titleActions}</> }))
vi.mock('./TransactionFilters', () => ({ TransactionFilters: () => null }))
vi.mock('../../lib/router/useRoute', () => ({ useRoute: () => ({ path: [], query: {} }) }))
vi.mock('../../lib/router/useListState', () => ({
  useListState: () => [{ q: '', status: '', bayar: '', tanda: h.tanda, dari: '', sampai: '', semua: false, hal: 1, per: 50 }, () => {}],
}))
vi.mock('../reports/useUrlSearchText', () => ({ useUrlSearchText: () => ['', () => {}] }))
vi.mock('../reports/useHistoricalPaymentIds', () => ({ useHistoricalPaymentIds: () => [] }))
vi.mock('../reports/useOpenSaleMarks', () => ({ useOpenSaleMarks: () => 0 }))
vi.mock('../reports/useOrderReport', () => ({
  useOrderReport: () => {
    const idle = { data: undefined, error: null, loading: false, refetch: async () => {} }
    return { summary: idle, list: idle }
  },
}))
vi.mock('../ordersExportPaging', async (actual) => ({
  ...await actual<typeof import('../ordersExportPaging')>(),
  orderExportPager: async (_api: unknown, params: unknown) => {
    h.asked.push(params)
    return { rows: [], asOf: '2026-12-31T03:00:00Z' }
  },
}))
vi.mock('../../lib/csvUtils', async (actual) => ({
  ...await actual<typeof import('../../lib/csvUtils')>(),
  exportToXLSX: (_rows: unknown, name: string) => { h.files.push(name) },
}))

import { OrdersPanel } from '../Orders'

const render = () => {
  h.next = 0
  return renderToStaticMarkup(<OrdersPanel outlets={[]} />)
}

describe('the export under the mark filter', () => {
  it('asks for the marked sales, names the file after the mark and drops its cut-off when the mark changes', async () => {
    render()
    h.download()
    await vi.waitFor(() => expect(h.files).toHaveLength(1))
    expect(h.asked).toEqual([expect.objectContaining({ mark: 'gift' })])
    expect(h.files[0]).toContain('hadiah-perlu-dicek')
    expect(render()).toContain('Data s.d.')
    h.tanda = 'price'
    expect(render()).not.toContain('Data s.d.')
  })
})
