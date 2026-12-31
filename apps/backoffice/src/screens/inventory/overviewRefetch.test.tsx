import { describe, expect, it, vi } from 'vitest'
import { mount } from '../../testing/hookHarness'

const h = vi.hoisted(() => ({ path: [] as string[], refetch: vi.fn(async () => {}) }))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  ...(await import('../../testing/hookHarness')).hooks,
}))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: () => ({ data: undefined, error: null, loading: true, refetch: h.refetch }),
}))
vi.mock('../../lib/router/useListState', () => ({ useListState: () => [{ q: '', jenis: '', hal: 1, per: 25, low: false }, () => {}] }))
vi.mock('../../lib/router/useRoute', () => ({ useRoute: () => ({ path: h.path }) }))
vi.mock('../../api', () => ({ api: {}, catalogueSignal: {} }))

import { IngredientOverviewMatrix } from '../ingredients/IngredientOverviewMatrix'
import { OverviewMatrix } from './OverviewMatrix'

const LOCATION = ['lokasi', 'outlet', '00000000-0000-4000-8000-000000000001']

describe.each([
  ['stock', OverviewMatrix, ['inventori', 'stok']],
  ['ingredient', IngredientOverviewMatrix, ['inventori', 'bahan', 'stok']],
] as const)('the %s overview', (_name, Matrix, list) => {
  it('asks again once when an open location is closed, and not before', () => {
    h.refetch.mockClear()
    h.path = [...list]
    const render = mount(() => Matrix())
    render()
    h.path = [...list, ...LOCATION]
    render()
    expect(h.refetch).not.toHaveBeenCalled()
    h.path = [...list]
    render()
    render()
    expect(h.refetch).toHaveBeenCalledTimes(1)
  })
})
