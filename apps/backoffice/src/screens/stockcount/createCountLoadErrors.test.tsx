import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { answer, retry } from '../../testing/loadStates'

const h = vi.hoisted(() => ({
  products: { data: undefined, error: null, loading: false, refetch: vi.fn(async () => {}) } as Record<string, unknown>,
  allowCombined: true,
  role: 'admin',
}))
vi.mock('../../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../../testing/loadStates')).polled }))
vi.mock('../../hooks/useCachedList', () => ({ useCachedList: () => h.products }))
vi.mock('../../ui/Button', async () => ({ Button: (await import('../../testing/loadStates')).Button }))
// The new-count dialog is open for the test.
vi.mock('../../ui/Modal', () => ({ Modal: ({ children }: { children: unknown }) => <div>{children as never}</div> }))
vi.mock('../../api', () => ({ api: {}, authStore: {} }))
vi.mock('../../lib/productCatalogue', () => ({ productCatalogue: {}, activeProducts: (list: unknown) => list }))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: 'me', role: h.role, permissions: [] } }) }))
vi.mock('../../outlet', () => ({
  useOutlet: () => ({ outletId: null, activeOutletId: null, activeOutletName: null, outlets: [], allowCombined: h.allowCombined }),
}))
vi.mock('../../ui/ConfirmDialog', () => ({ useConfirm: () => async () => ({ confirmed: false }) }))

import StockCount from '../StockCount'

const fine = {
  listStockCounts: { data: { data: [], meta: { total: 0 } } }, listOutlets: { data: [] }, listWarehouses: { data: [] }, getAppSettings: { data: {} },
}
const view = () => renderToStaticMarkup(<StockCount />)

beforeEach(() => {
  answer(fine)
  h.allowCombined = true
  h.role = 'admin'
  h.products = { data: [], error: null, loading: false, refetch: vi.fn(async () => {}) }
})

describe('the new product count', () => {
  it('gives the number of products once they are loaded', () => {
    const html = view()
    expect(html).toContain('0 produk aktif')
    expect(html).not.toContain('gagal dimuat')
  })

  it('says the products did not load instead of giving 0', () => {
    h.products = { data: undefined, error: 'gangguan', loading: false, refetch: vi.fn(async () => {}) }
    const html = view()
    expect(html).toContain('Daftar produk gagal dimuat. gangguan')
    expect(html).toContain('belum dimuat')
    expect(html).not.toContain('0 produk aktif')
    retry()
    expect(h.products.refetch).toHaveBeenCalled()
  })

  it('says the locations did not load and offers to try again', () => {
    answer({ ...fine, listOutlets: { error: 'gangguan' } })
    expect(view()).toContain('Daftar lokasi gagal dimuat. gangguan')
    expect(retry()).toEqual(['listOutlets', 'listWarehouses'])
  })

  it('says nothing about warehouses to a user who may not count them', () => {
    h.role = 'manager'
    answer({ ...fine, listWarehouses: { error: 'gangguan' } })
    expect(view()).not.toContain('Daftar lokasi gagal dimuat.')
  })

  it('says nothing about locations for a form without a location picker', () => {
    h.allowCombined = false
    answer({ ...fine, listOutlets: { error: 'gangguan' } })
    expect(view()).not.toContain('Daftar lokasi gagal dimuat.')
  })
})
