import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { answer, retry } from '../testing/loadStates'

const h = vi.hoisted(() => ({ path: ['pelanggan', 'loyalitas'] as string[] }))
vi.mock('../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../testing/loadStates')).polled }))
vi.mock('../ui/Button', async () => ({ Button: (await import('../testing/loadStates')).Button }))
vi.mock('../hooks/useCachedList', () => ({ useCachedList: () => ({ data: [], error: null }) }))
vi.mock('../ui/Modal', () => ({ Modal: () => null }))
vi.mock('../ui/ConfirmDialog', () => ({ ConfirmDialog: () => null, useConfirm: () => async () => ({ confirmed: false }) }))
vi.mock('../ui/Toast', () => ({ useToast: () => () => {} }))
vi.mock('../lib/router/useListState', () => ({
  useListState: (schema: Record<string, { default: unknown }>) =>
    [Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, v.default])), () => {}],
}))
vi.mock('../lib/router/useRoute', () => ({ useRoute: () => ({ path: h.path, query: {} }) }))
vi.mock('../lib/router/useScreenTabs', () => ({ useScreenTabs: () => ({ tab: h.path[1], setTab: () => {} }) }))
vi.mock('../api', () => ({ api: {} }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }))
vi.mock('../lib/productCatalogue', () => ({ productCatalogue: {}, activeProducts: () => [] }))
vi.mock('./customers/CustomerDetail', () => ({
  default: ({ loyaltyEnabled }: { loyaltyEnabled: boolean }) => <p>tile poin: {String(loyaltyEnabled)}</p>,
}))

import Customers from './Customers'
import { ConditionProducts } from './customers/ConditionProducts'

const settings = { enabled: false, tierEnabled: true, pointsPerThousand: 1, redemptionRate: 100 }
const condition = { id: 'c1', name: 'Bonus Ultah', type: 'always_on', trigger: 'birthday', rewardType: 'set_points', rewardValue: 5, isActive: true }
const view = (...path: string[]) => {
  h.path = ['pelanggan', ...path]
  return renderToStaticMarkup(<Customers />)
}

beforeEach(() => answer({}))

describe('the loyalty settings', () => {
  it('say they did not load and show no default values', () => {
    answer({ getLoyaltySettings: { error: 'gangguan' } })
    const html = view('loyalitas')
    expect(html).toContain('Pengaturan loyalitas gagal dimuat. gangguan')
    expect(html).not.toContain('Sistem poin saat ini aktif.')
    expect(html).not.toContain('Simpan Pengaturan')
    expect(retry()).toEqual(['getLoyaltySettings'])
  })

  it('show no form before they have loaded', () => {
    expect(view('loyalitas')).not.toContain('Sistem poin saat ini')
  })

  it('keep the form when a later load fails', () => {
    answer({ getLoyaltySettings: { data: settings, error: 'gangguan' } })
    const html = view('loyalitas')
    expect(html).toContain('Sistem poin saat ini nonaktif.')
    expect(html).toContain('Pengaturan loyalitas gagal dimuat.')
  })
})

describe('the loyalty conditions', () => {
  it('say they did not load instead of saying there is none', () => {
    answer({ listLoyaltyConditions: { error: 'gangguan' } })
    const html = view('loyalitas', 'kondisi')
    expect(html).toContain('Daftar kondisi gagal dimuat. gangguan')
    expect(html).not.toContain('Belum ada kondisi loyalitas')
    expect(retry()).toEqual(['listLoyaltyConditions'])
  })

  it('stay when a later load fails', () => {
    answer({ listLoyaltyConditions: { data: [condition], error: 'gangguan' } })
    const html = view('loyalitas', 'kondisi')
    expect(html).toContain('Bonus Ultah')
    expect(html).toContain('Daftar kondisi gagal dimuat.')
  })

  it('still say empty when there is none', () => {
    answer({ listLoyaltyConditions: { data: [] } })
    expect(view('loyalitas', 'kondisi')).toContain('Belum ada kondisi loyalitas')
  })
})

describe('the products of a condition', () => {
  const picker = (data: unknown[] | undefined, error: string | null) => renderToStaticMarkup(
    <ConditionProducts loaded={data !== undefined} products={(data ?? []) as never} error={error} onRetry={() => {}} value={[]} onChange={() => {}} />,
  )

  it('say the list did not load and offer to try again', () => {
    const html = picker(undefined, 'gangguan')
    expect(html).toContain('Daftar produk gagal dimuat. gangguan')
    expect(html).toContain('Coba lagi')
  })

  it('are loading, not empty, before the list has answered', () => {
    expect(picker(undefined, null)).toContain('Memuat produk…')
  })
})

describe('the points tile of a customer while the programme is unknown', () => {
  const id = '00000000-0000-4000-8f6b-000000000001'

  it('stays', () => {
    answer({ getLoyaltySettings: { error: 'gangguan' } })
    expect(view('daftar', id)).toContain('tile poin: true')
  })

  it('goes once the server says the programme is off', () => {
    answer({ getLoyaltySettings: { data: settings } })
    expect(view('daftar', id)).toContain('tile poin: false')
  })
})
