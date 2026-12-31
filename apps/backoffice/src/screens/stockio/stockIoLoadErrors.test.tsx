import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StockIoDocument } from '@mandalika/api'
import { answer, retry } from '../../testing/loadStates'

vi.mock('../../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../../testing/loadStates')).polled }))
vi.mock('../../ui/Button', async () => ({ Button: (await import('../../testing/loadStates')).Button }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: 'me', role: 'admin' } }) }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outlets: [{ id: 'o1', name: 'Outlet Satu' }] }) }))
vi.mock('../../ui/ConfirmDialog', () => ({ useConfirm: () => async () => ({ confirmed: false }) }))

import { StockIoEdit, StockIoForm } from './StockIoEditor'
import { StockIoDetail } from './StockIoDetail'

const draft = {
  id: 'd1', number: 'SIO-1', outletId: 'o1', outletName: 'Outlet Satu', status: 'draft', transactionDate: '2026-01-02',
  inQty: 1, outQty: 0, createdAt: '2026-01-02T03:00:00Z', events: [],
  lines: [{ id: 'l1', productId: 'p1', productName: 'Parfum A', variantSize: '30ml', liveQty: 7, direction: 'in', qty: 1, reasonCode: 'found' }],
} as unknown as StockIoDocument

const fine = { listOutlets: { data: [] }, listProducts: { data: [] }, getTransferLocationStock: { data: [] }, getAppSettings: { data: {} } }
const form = () => renderToStaticMarkup(<StockIoForm outletId="o1" draft={draft} onCancel={() => {}} onSaved={() => {}} />)

beforeEach(() => answer(fine))

describe('the stock in/out form with a failed read', () => {
  it('says nothing when everything loaded', () => {
    const html = form()
    expect(html).not.toContain('gagal dimuat')
    expect(html).not.toContain('Coba lagi')
  })

  it('says the stock did not load and offers to try again', () => {
    answer({ ...fine, getTransferLocationStock: { error: 'gangguan' } })
    const html = form()
    expect(html).toContain('Stok kini gagal dimuat. gangguan Tanda — berarti belum diketahui.')
    expect(retry()).toEqual(['getTransferLocationStock'])
  })

  it('says a later stock load failed while the earlier figures stay', () => {
    answer({ ...fine, getTransferLocationStock: { data: [], error: 'gangguan' } })
    expect(form()).toContain('Stok kini gagal dimuat. gangguan Angka yang tampil dari muat sebelumnya.')
  })

  it('says the product list did not load and does not offer the import', () => {
    answer({ ...fine, listProducts: { error: 'gangguan' } })
    const html = form()
    expect(html).toContain('Daftar produk gagal dimuat. gangguan')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Impor baris/)
    expect(retry()).toEqual(['listProducts'])
  })
})

describe.each([
  ['detail', () => <StockIoDetail id="d1" onBack={() => {}} onEdit={() => {}} />],
  ['edit', () => <StockIoEdit id="d1" onBack={() => {}} onSaved={() => {}} />],
])('a stock in/out document that did not load (%s)', (_name, screen) => {
  it('says so and offers to try again', () => {
    answer({ ...fine, getStockIo: { error: 'gangguan' } })
    const html = renderToStaticMarkup(screen())
    expect(html).toContain('Dokumen gagal dimuat. gangguan')
    expect(retry()).toEqual(['getStockIo'])
  })
})

describe('a later load of an open document fails', () => {
  it('keeps the document and says the newest data is missing', () => {
    answer({ ...fine, getStockIo: { data: draft, error: 'gangguan' } })
    const html = renderToStaticMarkup(<StockIoDetail id="d1" onBack={() => {}} onEdit={() => {}} />)
    expect(html).toContain('Parfum A')
    expect(html).toContain('Data terbaru dokumen gagal dimuat. gangguan')
    expect(retry()).toEqual(['getStockIo'])
  })
})
