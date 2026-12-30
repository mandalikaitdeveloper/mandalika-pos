import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { CashFlow } from '@mandalika/api'

const polled = vi.hoisted(() => ({
  data: [] as unknown[] | undefined, error: null as string | null,
  fetcher: null as null | (() => Promise<unknown>), deps: [] as unknown[],
}))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: (fetcher: () => Promise<unknown>, deps: unknown[]) => {
    polled.fetcher = fetcher
    polled.deps = deps
    return { data: polled.data, error: polled.error, loading: false, refetch: async () => {} }
  },
}))
const list = vi.hoisted(() => vi.fn())
vi.mock('../../api', () => ({ api: { listCashFlows: list } }))

import { ShiftlessCashPanel } from './ShiftlessCashPanel'

const row = (over: Partial<CashFlow> = {}): CashFlow => ({
  id: 'c1', outletId: 'o1', shiftId: null, type: 'in', amount: 50000, description: 'Modal receh', cashierName: 'Rey',
  createdAt: '2026-11-02T01:00:00Z', ...over,
})

const panel = (props: Partial<Parameters<typeof ShiftlessCashPanel>[0]> = {}) => renderToStaticMarkup(
  <ShiftlessCashPanel dateFrom="2026-11-01" dateTo="2026-11-30" outletId="o1" allOutlets={false}
    outletName={id => (id === 'o1' ? 'Outlet Satu' : 'Outlet Dua')} {...props} />)

beforeEach(() => {
  polled.data = []
  polled.error = null
  list.mockReset()
})

describe('ShiftlessCashPanel', () => {
  it('shows nothing when there is no such entry, and while the first load runs', () => {
    expect(panel()).toBe('')
    polled.data = undefined
    expect(panel()).toBe('')
  })

  it('titles the list with its count, explains it, and names each kind', () => {
    polled.data = [
      row(), row({ id: 'c2', type: 'out' }), row({ id: 'c3', type: 'expense' }), row({ id: 'c4', type: 'withdrawal' }),
      row({ id: 'c5', type: 'cash_lain' }),
    ]
    const html = panel()
    expect(html).toContain('Kas masuk/keluar tanpa shift')
    expect(html).toContain('(5)')
    expect(html).toContain('Catatan ini tidak masuk rekap shift mana pun.')
    for (const header of ['Diterima', 'Kasir', 'Jenis', 'Keterangan', 'Jumlah']) expect(html).toContain(`>${header}</th>`)
    expect(html.match(/>Kas Masuk</g)).toHaveLength(1)
    expect(html.match(/>Kas Keluar</g)).toHaveLength(3)
    expect(html).toContain('>cash_lain<')
    expect(html).toContain('Modal receh')
    expect(html).toContain('50.000')
  })

  it('shows the outlet of each entry only for Semua outlet', () => {
    polled.data = [row({ outletId: 'o2' })]
    expect(panel()).not.toContain('>Outlet</th>')
    const all = panel({ allOutlets: true, outletId: null })
    expect(all).toContain('>Outlet</th>')
    expect(all).toContain('Outlet Dua')
  })

  it('pages a long list, so entries after the first page can be reached', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => row({ id: `c${i}` }))
    polled.data = rows(50)
    expect(panel()).not.toContain('Menampilkan')
    polled.data = rows(51)
    const html = panel()
    expect(html).toContain('Menampilkan')
    expect(html).toContain('51')
  })

  it('says that the load failed, with a retry, instead of looking empty', () => {
    polled.data = undefined
    polled.error = 'boom'
    const html = panel()
    expect(html).toContain('Kas masuk/keluar tanpa shift gagal dimuat.')
    expect(html).toContain('Coba lagi')
  })

  it('loads every page for the period and drops entries that belong to a shift', async () => {
    const all = Array.from({ length: 201 }, (_, i) => row({ id: `c${i}`, shiftId: i === 0 ? 's1' : null }))
    list.mockImplementation(async ({ page, limit }: { page: number; limit: number }) =>
      ({ data: all.slice((page - 1) * limit, page * limit), meta: { total: all.length, page, limit } }))
    panel()
    const rows = await polled.fetcher!() as CashFlow[]
    expect(rows).toHaveLength(200)
    expect(rows.some(r => r.shiftId)).toBe(false)
    expect(list.mock.calls.length).toBeGreaterThan(1)
    expect(list.mock.calls[0][0]).toMatchObject({ withoutShift: true, dateFrom: '2026-11-01', dateTo: '2026-11-30', page: 1 })
  })

  it('leaves an open end of the period out, and reloads for another outlet or period', async () => {
    list.mockResolvedValue({ data: [], meta: { total: 0, page: 1, limit: 200 } })
    panel({ dateFrom: '', dateTo: '', outletId: 'o2' })
    await polled.fetcher!()
    expect(list.mock.calls[0][0].dateFrom).toBeUndefined()
    expect(list.mock.calls[0][0].dateTo).toBeUndefined()
    expect(polled.deps).toEqual(['o2', '', ''])
  })
})
