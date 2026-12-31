import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { IngredientTransfer } from '@mandalika/api'
import { answer, retry } from '../../testing/loadStates'

vi.mock('../../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../../testing/loadStates')).polled }))
vi.mock('../../ui/Button', async () => ({ Button: (await import('../../testing/loadStates')).Button }))
// The dialog is open for the test, so its own messages are in the markup.
vi.mock('../../ui/Modal', () => ({ Modal: ({ children }: { children: unknown }) => <div>{children as never}</div> }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: 'me', role: 'admin' } }) }))
vi.mock('../../ui/ConfirmDialog', () => ({ useConfirm: () => async () => ({ confirmed: false }) }))
vi.mock('../../lib/router/useListState', () => ({
  useListState: () => [{ status: '', lokasi: '', dari: '', sampai: '', hal: 1, per: 25 }, () => {}],
}))
vi.mock('../../lib/pastEndRedirect', () => ({ usePastEndRedirect: () => {} }))
vi.mock('./useIngredientCountDetails', () => ({
  useIngredientCountDetails: () => ({ detailOf: () => ({ items: undefined, error: null }), reload: async () => {} }),
}))
vi.mock('./useCountLeaveGuard', () => ({ useCountLeaveGuard: () => {} }))

import { IngredientLocationStockView } from './IngredientLocationStockView'
import OpnameTab from './OpnameTab'
import TransferTab, { TransferDetail } from './TransferTab'

const locations = { listOutlets: { data: [] }, listWarehouses: { data: [] } }
const page = (rows: unknown[]) => ({ data: rows, meta: { total: rows.length, page: 1, limit: 25 } })

beforeEach(() => answer(locations))

describe('the ingredient stock of a location', () => {
  const view = () => renderToStaticMarkup(<IngredientLocationStockView location={{ kind: 'outlet', id: 'o1', name: 'Outlet Satu' }} onBack={() => {}} />)
  const rows = [{ ingredientId: 'i1', name: 'Alkohol', unit: 'ml', qty: 500 }]

  it('says it did not load instead of saying there is none', () => {
    answer({ getIngredientLocationStock: { error: 'gangguan' } })
    const html = view()
    expect(html).toContain('Stok bahan gagal dimuat. gangguan')
    expect(html).not.toContain('Stok kosong')
    expect(html).not.toContain('0 bahan')
    expect(retry()).toEqual(['getIngredientLocationStock'])
  })

  it('keeps the rows when a later load fails', () => {
    answer({ getIngredientLocationStock: { data: rows, error: 'gangguan' } })
    const html = view()
    expect(html).toContain('Alkohol')
    expect(html).toContain('1 bahan')
    expect(html).toContain('Stok bahan gagal dimuat.')
  })

  it('still says empty for a location without ingredients', () => {
    answer({ getIngredientLocationStock: { data: [] } })
    expect(view()).toContain('Stok kosong')
  })
})

describe('the ingredient counts', () => {
  const view = () => renderToStaticMarkup(<OpnameTab />)

  it('says the list did not load instead of saying there is none', () => {
    answer({ ...locations, listIngredientStockCounts: { error: 'gangguan' } })
    const html = view()
    expect(html).toContain('Daftar opname bahan gagal dimuat. gangguan')
    expect(html).not.toContain('Belum ada opname bahan')
    expect(html).not.toContain('aria-label="Halaman"')
    expect(retry()).toEqual(['listIngredientStockCounts'])
  })

  it('keeps the counts when a later load fails', () => {
    const sc = { id: 's1', name: 'Opname Mei', status: 'planned', location: { kind: 'warehouse', id: 'w1', name: 'Pusat' }, createdAt: '2026-05-01T00:00:00Z' }
    answer({ ...locations, listIngredientStockCounts: { data: page([sc]), error: 'gangguan' } })
    const html = view()
    expect(html).toContain('Opname Mei')
    expect(html).toContain('Daftar opname bahan gagal dimuat.')
  })

  it('still says empty when there is none', () => {
    answer({ ...locations, listIngredientStockCounts: { data: page([]) } })
    expect(view()).toContain('Belum ada opname bahan')
  })

  it('says in the new-count dialog that the locations did not load', () => {
    answer({ listOutlets: { data: [] }, listWarehouses: { error: 'gangguan' }, listIngredientStockCounts: { data: page([]) } })
    expect(view()).toContain('Daftar lokasi gagal dimuat. gangguan')
    expect(retry()).toEqual(['listOutlets', 'listWarehouses'])
  })
})

describe('the ingredient transfers', () => {
  const view = () => renderToStaticMarkup(<TransferTab />)
  const t = {
    id: 't1', transferNo: 'TB-1', status: 'draft', source: { kind: 'warehouse', id: 'w1', name: 'Pusat' },
    dest: { kind: 'outlet', id: 'o1', name: 'Outlet Satu' }, items: [], createdAt: '2026-05-01T00:00:00Z',
  } as unknown as IngredientTransfer

  it('says the list did not load and gives no count', () => {
    answer({ ...locations, listIngredientTransfers: { error: 'gangguan' } })
    const html = view()
    expect(html).toContain('Daftar transfer bahan gagal dimuat. gangguan')
    expect(html).not.toContain('Belum ada transfer bahan')
    expect(html).not.toContain('0 transfer')
    expect(html).not.toContain('aria-label="Halaman"')
    expect(retry()).toEqual(['listIngredientTransfers'])
  })

  it('keeps the rows when a later load fails', () => {
    answer({ ...locations, listIngredientTransfers: { data: page([t]), error: 'gangguan' } })
    const html = view()
    expect(html).toContain('TB-1')
    expect(html).toContain('1 transfer')
    expect(html).toContain('Daftar transfer bahan gagal dimuat.')
  })

  it('still says empty when there is none', () => {
    answer({ ...locations, listIngredientTransfers: { data: page([]) } })
    const html = view()
    expect(html).toContain('Belum ada transfer bahan')
    expect(html).toContain('0 transfer')
  })

  it('says the newest data of an open transfer did not load', () => {
    answer({ getIngredientTransfer: { error: 'gangguan' } })
    const html = renderToStaticMarkup(<TransferDetail transfer={t} onDismiss={() => {}} onRefresh={() => {}} />)
    expect(html).toContain('TB-1')
    expect(html).toContain('Data terbaru gagal dimuat. gangguan')
    expect(retry()).toEqual(['getIngredientTransfer'])
  })
})
