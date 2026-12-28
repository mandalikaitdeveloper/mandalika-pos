import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

const h = vi.hoisted(() => ({ activeOutletId: null as string | null, lokasi: '', at: 0 }))
const outlets = [{ id: 'a', name: 'Outlet A' }, { id: 'c', name: 'Outlet C' }]

vi.mock('../../outlet', () => ({
  useOutlet: () => ({ outletId: h.activeOutletId, activeOutletId: h.activeOutletId }),
  useOptionalOutlet: () => null,
}))
vi.mock('../../lib/router/useListState', () => ({
  useListState: () => [{ lokasi: h.lokasi, dari: '', sampai: '', q: '', sumber: '', hal: 1, per: 25 }, () => {}],
}))
// The page reads outlets, warehouses, then the receipts.
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: () => ({
    data: [outlets, [{ id: 'w', name: 'Pusat' }], undefined][h.at++ % 3], error: null, loading: false, refetch: async () => {},
  }),
}))
vi.mock('../../api', () => ({ api: {} }))

import { GoodsReceiptsList } from './GoodsReceiptsList'

const offered = () => {
  h.at = 0
  const html = renderToStaticMarkup(<GoodsReceiptsList />)
  return [...html.matchAll(/<option[^>]*>((?:Outlet|Gudang) · [^<]*)<\/option>/g)].map((m) => m[1])
}

describe('the Lokasi filter of Barang Masuk', () => {
  it('offers only the outlet the list is limited to, and every warehouse', () => {
    h.activeOutletId = 'a'
    expect(offered()).toEqual(['Outlet · Outlet A', 'Gudang · Pusat'])
  })

  it('offers every outlet in the combined view', () => {
    h.activeOutletId = null
    expect(offered()).toEqual(['Outlet · Outlet A', 'Outlet · Outlet C', 'Gudang · Pusat'])
  })

  it('keeps showing an outlet that still filters the list after the outlet was switched', () => {
    h.activeOutletId = 'a'
    h.lokasi = 'outlet:c'
    expect(offered()).toEqual(['Outlet · Outlet A', 'Outlet · Outlet C', 'Gudang · Pusat'])
  })
})
