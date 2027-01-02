import { describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Order, Outlet } from '@mandalika/api'

// State that outlives a static render, so that what an export leaves behind shows in the next one.
const h = vi.hoisted(() => ({
  state: [] as unknown[], next: 0, tanda: 'gift', download: () => {}, asked: [] as unknown[], files: [] as string[],
  rows: [] as unknown[], sheets: [] as Record<string, unknown>[][],
  outlet: { outletId: '', activeOutletId: '', activeOutletName: '' }, outlets: [] as unknown[],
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
vi.mock('../../outlet', () => ({ useOutlet: () => h.outlet }))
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
    return { rows: h.rows, asOf: '2026-12-31T03:00:00Z' }
  },
}))
vi.mock('../../lib/csvUtils', async (actual) => ({
  ...await actual<typeof import('../../lib/csvUtils')>(),
  exportToXLSX: (rows: Record<string, unknown>[], name: string) => { h.sheets.push(rows); h.files.push(name) },
}))

import { OrdersPanel } from '../Orders'

h.outlets = [{ id: 'x', name: 'Outlet Satu' }]

const render = () => {
  h.next = 0
  return renderToStaticMarkup(<OrdersPanel outlets={h.outlets as Outlet[]} />)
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

const line = (patch: object) => ({ productName: 'Oud', variantSize: '50ml', price: 1000, quantity: 1, subtotal: 1000, ...patch })
const sale = (items: object[], patch: object = {}) => ({
  id: 'o', orderNumber: 'A-1', outletId: 'x', status: 'completed', total: 1000, subtotal: 1000, discountAmount: 0, taxAmount: 0,
  createdAt: '2026-12-30T03:00:00Z', paymentMethod: 'cash', cashierName: 'Sari', items, ...patch,
}) as unknown as Order

const exported = async (rows: Order[]) => {
  Object.assign(h, { state: [], rows, sheets: [], files: [], tanda: '' })
  render()
  h.download()
  await vi.waitFor(() => expect(h.sheets).toHaveLength(1))
  return h.sheets[0]
}

const COLUMNS = ['Outlet', 'Tanda', 'Status Cek', 'Harga Daftar', 'Lebih Rendah dari Daftar', 'Lebih Tinggi dari Daftar',
  'Nilai Hadiah Bertanda', 'Dicek Oleh', 'Waktu Dicek', 'Alasan Cek']
const cells = (row: Record<string, unknown>) => COLUMNS.map((name) => row[name])

describe('the marks in the export', () => {
  it('are columns after Total, empty on a sale without a mark', async () => {
    const [plain] = await exported([sale([line({})])])
    const names = Object.keys(plain)
    expect(names.slice(names.indexOf('Total') + 1)).toEqual(COLUMNS)
    expect(cells(plain)).toEqual(['Outlet Satu', '', '', '', '', '', '', '', '', ''])
  })

  it('give the list price, the differences as numbers and the state of the check', async () => {
    const [open, checked, cancelled] = await exported([
      sale([line({ listPrice: 100000, quantity: 2, subtotal: 2000 }), line({ productName: 'Musk', listPrice: 500 })],
        { priceWarningReason: 'list_price_differs' }),
      sale([line({ markReason: 'gift_no_reason', giftListPrice: 40000, quantity: 2, price: 0, subtotal: 0 })], {
        giftWarningReason: 'gift_no_reason',
        markCheck: { checkedAt: new Date(2027, 0, 4, 8, 30).toISOString(), checkedByName: 'Rani', note: 'Sudah ditanya' },
      }),
      sale([line({ listPrice: 100000 })], { priceWarningReason: 'list_price_differs', status: 'cancelled' }),
    ])
    expect(cells(open)).toEqual(['Outlet Satu', 'Harga: Harga jual berbeda dari daftar harga.', 'Belum dicek',
      'Oud 50ml: 2 x 100000, dijual 1000; Musk 50ml: 1 x 500, dijual 1000', 198000, 500, '', '', '', ''])
    expect(cells(checked)).toEqual(['Outlet Satu', 'Hadiah: Barang ditandai hadiah tanpa promo atau syarat loyalti.', 'Sudah dicek',
      '', '', '', 80000, 'Rani', '2027-01-04 08:30', 'Sudah ditanya'])
    expect(cancelled['Status Cek']).toBe('Dibatalkan')
  })

  it('leave an amount empty when it is not known, not zero', async () => {
    const [outside, bundle, oldGift, oldSale, mixed] = await exported([
      sale([line({ markReason: 'not_in_price_list' })], { priceWarningReason: 'not_in_price_list' }),
      sale([line({ markReason: 'bundle_price_differs', bundleGroup: 1 })], { priceWarningReason: 'bundle_price_differs' }),
      // An older sale has the gift mark on the sale only.
      sale([line({})], { giftWarningReason: 'gift_no_reason' }),
      sale([line({})], { priceWarningReason: 'not_in_price_list' }),
      // One line is too low and another is not in the list: nothing says how much was too high.
      sale([line({ listPrice: 100000 }), line({ productName: 'Musk', markReason: 'not_in_price_list' })],
        { priceWarningReason: 'list_price_differs,not_in_price_list' }),
    ])
    expect(cells(outside).slice(3, 7)).toEqual(['Oud 50ml: tidak ada di daftar harga', '', '', ''])
    expect(cells(bundle).slice(3, 7)).toEqual(['Oud 50ml: selisih tidak diketahui', '', '', ''])
    expect(cells(oldGift).slice(3, 7)).toEqual(['', '', '', ''])
    expect(cells(oldSale).slice(3, 7)).toEqual(['', '', '', ''])
    expect(cells(mixed).slice(4, 6)).toEqual([99000, ''])
  })


  it('keep the price of a gift without a value that was compared too', async () => {
    const gift = { markReason: 'gift_no_reason,list_price_differs', listPrice: 100000 }
    const marks = { priceWarningReason: 'list_price_differs', giftWarningReason: 'gift_no_reason' }
    const [compared, outside] = await exported([
      sale([line(gift)], marks),
      sale([line({ markReason: 'gift_no_reason,not_in_price_list' })], { ...marks, priceWarningReason: 'not_in_price_list' }),
    ])
    expect(compared['Harga Daftar']).toBe('Oud 50ml: nilai hadiah tidak diketahui; Oud 50ml: 1 x 100000, dijual 1000')
    expect(outside['Harga Daftar']).toBe('Oud 50ml: nilai hadiah tidak diketahui; Oud 50ml: tidak ada di daftar harga')
  })

  it('say that the price of a bundle piece is its share of the bundle price', async () => {
    const [row] = await exported([sale([
      line({ markReason: 'bundle_price_differs', bundleGroup: 1, listPrice: 133334, price: 333, quantity: 2, subtotal: 666 }),
    ], { priceWarningReason: 'bundle_price_differs' })])
    expect(row['Harga Daftar']).toBe('Oud 50ml: bagian bundle 2 x 133334, dijual 333')
  })

  it('name every marked gift without a value, so that the sum is not read as complete', async () => {
    const gift = { markReason: 'gift_no_reason', price: 0, subtotal: 0 }
    const mark = { giftWarningReason: 'gift_no_reason' }
    const [partly, none, outside] = await exported([
      sale([line({ ...gift, giftListPrice: 40000 }), line({ ...gift, productName: 'Musk' })], mark),
      sale([line({ ...gift, productName: 'Musk' })], mark),
      // A gift taken over from a replaced sale can carry a price token too.
      sale([line({ ...gift, markReason: 'gift_no_reason,not_in_price_list' })], mark),
    ])
    expect(cells(partly).slice(3, 7)).toEqual(['Musk 50ml: nilai hadiah tidak diketahui', '', '', 40000])
    expect(cells(none).slice(3, 7)).toEqual(['Musk 50ml: nilai hadiah tidak diketahui', '', '', ''])
    expect(cells(outside)[3]).toBe('Oud 50ml: nilai hadiah tidak diketahui')
  })
})

describe('the outlet column while the outlet list is not there', () => {
  const outletCells = async (outlet: typeof h.outlet) => {
    const before = { outlet: h.outlet, outlets: h.outlets }
    Object.assign(h, { outlet, outlets: [] })
    try {
      return (await exported([sale([line({})]), sale([line({})], { outletId: 'y' })])).map((row) => row.Outlet)
    } finally {
      Object.assign(h, before)
    }
  }

  it('names the active outlet, and gives the id of another', async () => {
    expect(await outletCells({ outletId: 'x', activeOutletId: 'x', activeOutletName: 'Outlet Aktif' })).toEqual(['Outlet Aktif', 'y'])
  })

  it('gives the id when no name is known', async () => {
    expect(await outletCells({ outletId: '', activeOutletId: '', activeOutletName: '' })).toEqual(['x', 'y'])
    expect(await outletCells({ outletId: 'x', activeOutletId: 'x', activeOutletName: '' })).toEqual(['x', 'y'])
  })
})
