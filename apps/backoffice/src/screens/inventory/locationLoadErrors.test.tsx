import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { mount } from '../../testing/hookHarness'
import { answer, refetched, retry } from '../../testing/loadStates'

const h = vi.hoisted(() => ({ standIn: false }))
vi.mock('react', async (orig) => {
  const real = await orig<typeof import('react')>()
  const { hooks } = await import('../../testing/hookHarness')
  const either = (name: keyof typeof hooks) => (...args: unknown[]) =>
    ((h.standIn ? hooks[name] : real[name]) as (...a: unknown[]) => unknown)(...args)
  return { ...real, useState: either('useState'), useEffect: either('useEffect'), useMemo: either('useMemo') }
})
vi.mock('../../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../../testing/loadStates')).polled }))
vi.mock('../../ui/Button', async () => ({ Button: (await import('../../testing/loadStates')).Button }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: 'me', role: 'admin' } }) }))
vi.mock('../../lib/router/useListState', () => ({
  useListState: (schema: Record<string, { default: unknown }>) =>
    [Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, v.default])), () => {}],
}))

import { MovementSummary } from './MovementSummary'
import { StockCard } from './StockCard'
import { useLocations } from './useLocations'

const outlets = [{ id: 'o1', name: 'Outlet Satu', isActive: true }]
const warehouses = [{ id: 'w1', name: 'Pusat', isActive: true }]

beforeEach(() => {
  h.standIn = false
  answer({})
})

describe('the location of a stock view', () => {
  const locations = () => mount(() => useLocations())

  beforeEach(() => { h.standIn = true })

  it('does not fall back to a warehouse while the outlets are missing', () => {
    answer({ listOutlets: { error: 'gangguan' }, listWarehouses: { data: warehouses } })
    const loc = locations()()
    expect(loc.location).toBeNull()
    expect(loc.error).toBe('gangguan')
    loc.retry()
    expect(refetched).toEqual(['listOutlets', 'listWarehouses'])
  })

  it('takes the first outlet once loaded, without an error', () => {
    answer({ listOutlets: { data: outlets }, listWarehouses: { data: warehouses } })
    const loc = locations()()
    expect(loc.locationKey).toBe('outlet:o1')
    expect(loc.error).toBeNull()
  })

  it('takes a warehouse when the loaded outlet list has none', () => {
    answer({ listOutlets: { data: [] }, listWarehouses: { data: warehouses } })
    expect(locations()().locationKey).toBe('warehouse:w1')
  })
})

describe.each([
  ['Kartu Stok', () => <StockCard />],
  ['Ringkasan pergerakan', () => <MovementSummary />],
])('%s while the locations load', (_name, screen) => {
  it('shows neither an empty result nor the request to pick a location', () => {
    answer({ getMovementLedgerSummary: { data: { data: [], meta: { total: 0 } } } })
    const html = renderToStaticMarkup(screen())
    expect(html).not.toContain('Pilih lokasi untuk melihat pergerakan.')
    expect(html).not.toContain('Tidak ada pergerakan stok')
  })
})

describe.each([
  ['Kartu Stok', () => <StockCard />],
  ['Ringkasan pergerakan', () => <MovementSummary />],
])('%s without the locations', (_name, screen) => {
  it('says they did not load, offers to try again and does not say there is no movement', () => {
    answer({ listOutlets: { error: 'gangguan' }, listWarehouses: { error: 'gangguan' }, getMovementLedgerSummary: { data: { data: [], meta: { total: 0 } } } })
    const html = renderToStaticMarkup(screen())
    expect(html).toContain('Daftar lokasi gagal dimuat. gangguan')
    expect(html).toContain('Pilih lokasi untuk melihat pergerakan.')
    expect(html).not.toContain('Tidak ada pergerakan stok')
    expect(retry()).toEqual(['listOutlets', 'listWarehouses'])
  })
})
