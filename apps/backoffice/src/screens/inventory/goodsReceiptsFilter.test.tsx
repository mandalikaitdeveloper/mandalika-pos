import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { answer, retry } from '../../testing/loadStates'

const h = vi.hoisted(() => ({ activeOutletId: null as string | null, lokasi: '', at: 0, failed: false, broken: 0, again: [] as number[] }))
vi.mock('../../ui/Button', async () => ({ Button: (await import('../../testing/loadStates')).Button }))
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
  usePolledQuery: () => {
    const read = h.at++ % 3
    // The outlet list (0) or the warehouse list (1) can fail here.
    const failed = h.failed && read === h.broken
    return {
      data: failed ? undefined : [outlets, [{ id: 'w', name: 'Pusat' }], undefined][read],
      error: failed ? 'gangguan' : null, loading: false, refetch: async () => { h.again.push(read) },
    }
  },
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

describe('the Lokasi filter without the outlet list', () => {
  it('says it is incomplete, keeps the chosen place and offers to try again', () => {
    Object.assign(h, { failed: true, activeOutletId: null, lokasi: 'outlet:c', at: 0, again: [] })
    answer({})
    const html = renderToStaticMarkup(<GoodsReceiptsList />)
    expect(html).toContain('Daftar lokasi gagal dimuat, jadi filter Lokasi belum lengkap.')
    expect(html).toMatch(/<option value="outlet:c"[^>]*selected[^>]*>Lokasi terpilih<\/option>/)
    retry()
    expect(h.again).toEqual([0])
  })

  it('loads the warehouses again when those are missing', () => {
    Object.assign(h, { failed: true, broken: 1, lokasi: '', at: 0, again: [] })
    answer({})
    renderToStaticMarkup(<GoodsReceiptsList />)
    retry()
    expect(h.again).toEqual([1])
  })
})
