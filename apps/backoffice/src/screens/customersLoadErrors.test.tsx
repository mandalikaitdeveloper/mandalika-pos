import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { answer, retry } from '../testing/loadStates'

const h = vi.hoisted(() => ({ path: ['pelanggan', 'loyalitas'] as string[], standIn: false, products: [] as unknown[] | undefined, filters: {} as Record<string, unknown> }))
vi.mock('react', async (orig) => {
  const real = await orig<typeof import('react')>()
  const { hooks } = await import('../testing/hookHarness')
  const either = (name: keyof typeof hooks) => (...args: unknown[]) =>
    ((h.standIn ? hooks[name] : real[name]) as (...a: unknown[]) => unknown)(...args)
  // The screen's effects play no part in what these tests look at.
  const useEffect = (...args: Parameters<typeof real.useEffect>) => { if (!h.standIn) real.useEffect(...args) }
  return { ...real, useState: either('useState'), useEffect, useMemo: either('useMemo'), useRef: either('useRef') }
})
vi.mock('../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../testing/loadStates')).polled }))
vi.mock('../ui/Button', async () => ({ Button: (await import('../testing/loadStates')).Button }))
vi.mock('../hooks/useCachedList', () => ({ useCachedList: () => ({ data: h.products, error: null }) }))
vi.mock('../ui/Modal', () => ({ Modal: () => null }))
vi.mock('../ui/ConfirmDialog', () => ({ ConfirmDialog: () => null, useConfirm: () => async () => ({ confirmed: false }) }))
vi.mock('../ui/Toast', () => ({ useToast: () => () => {} }))
vi.mock('../lib/router/useListState', () => {
  // One object per schema, as in the app: a new one on each render never settles.
  const states = new Map<object, unknown>()
  return {
    useListState: (schema: Record<string, { default: unknown }>) => {
      if (!states.has(schema)) states.set(schema, Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, v.default])))
      return [states.get(schema), () => {}]
    },
  }
})
vi.mock('../lib/router/useRoute', () => ({ useRoute: () => ({ path: h.path, query: {} }) }))
vi.mock('../lib/router/useScreenTabs', () => ({ useScreenTabs: () => ({ tab: h.path[1], setTab: () => {} }) }))
vi.mock('../api', () => ({ api: {} }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }))
vi.mock('../lib/productCatalogue', () => ({ productCatalogue: {}, activeProducts: () => [] }))
vi.mock('./customers/CustomerFilters', () => ({ CustomerFilters: (props: Record<string, unknown>) => { h.filters = props; return null } }))
vi.mock('./customers/CustomerDetail', () => ({
  default: ({ loyaltyEnabled }: { loyaltyEnabled: boolean }) => <p>tile poin: {String(loyaltyEnabled)}</p>,
}))

import Customers from './Customers'
import { ConditionProducts } from './customers/ConditionProducts'
import { Select } from '../ui/Field'
import { find, mount } from '../testing/hookHarness'

const settings = { enabled: false, tierEnabled: true, pointsPerThousand: 1, redemptionRate: 100 }
const condition = { id: 'c1', name: 'Bonus Ultah', type: 'always_on', trigger: 'birthday', rewardType: 'set_points', rewardValue: 5, isActive: true }
const view = (...path: string[]) => {
  h.path = ['pelanggan', ...path]
  return renderToStaticMarkup(<Customers />)
}

beforeEach(() => {
  h.standIn = false
  answer({})
})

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

describe('the condition dialog without the product list', () => {
  it.each([
    ['Trigger', 'product_purchase'],
    ['Reward', 'product_reward'],
  ])('does not call the list loaded in the %s picker', (label, value) => {
    h.standIn = true
    h.path = ['pelanggan', 'loyalitas', 'kondisi']
    const render = mount(() => Customers())
    const select = (node: unknown): Record<string, unknown> | undefined => {
      if (Array.isArray(node)) return node.map(select).find(Boolean)
      if (!node || typeof node !== 'object' || !('props' in node)) return undefined
      const el = node as { type: unknown; props: Record<string, unknown> }
      return el.type === Select && el.props.label === label ? el.props : Object.values(el.props).map(select).find(Boolean)
    }
    ;(select(render())!.onChange as (e: unknown) => void)({ target: { value } })
    // The stand-in for the cached product list has no data here.
    h.products = undefined
    expect(find(render(), ConditionProducts)!.props.loaded).toBe(false)
    h.products = []
    expect(find(render(), ConditionProducts)!.props.loaded).toBe(true)
  })
})

describe('the note on the yearly gift', () => {
  it('appears under the trigger of a birthday product gift', () => {
    h.standIn = true
    h.path = ['pelanggan', 'loyalitas', 'kondisi']
    const render = mount(() => Customers())
    const select = (node: unknown, label: string): Record<string, unknown> | undefined => {
      if (Array.isArray(node)) return node.map((n) => select(n, label)).find(Boolean)
      if (!node || typeof node !== 'object' || !('props' in node)) return undefined
      const el = node as { type: unknown; props: Record<string, unknown> }
      return el.type === Select && el.props.label === label ? el.props : Object.values(el.props).map((n) => select(n, label)).find(Boolean)
    }
    const choose = (label: string, value: string) =>
      (select(render(), label)!.onChange as (e: unknown) => void)({ target: { value } })
    choose('Trigger', 'birthday')
    expect(select(render(), 'Trigger')!.hint).toBeUndefined()
    choose('Reward', 'product_reward')
    expect(select(render(), 'Trigger')!.hint).toContain('Satu kali per tahun')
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

describe('the reminders', () => {
  const reminder = { id: 'c1', name: 'Rina Ultah', phone: '08', kind: 'birthday', daysUntil: 1 }

  it('say they did not load instead of saying there is none', () => {
    answer({ listReminders: { error: 'gangguan' } })
    const html = view('pengingat')
    expect(html).toContain('Pengingat gagal dimuat. gangguan')
    expect(html).not.toContain('Tidak ada pengingat')
    expect(retry()).toEqual(['listReminders'])
  })

  it('stay when a later load fails', () => {
    answer({ listReminders: { data: { data: [reminder], meta: { total: 1 } }, error: 'gangguan' } })
    const html = view('pengingat')
    expect(html).toContain('Rina Ultah')
    expect(html).toContain('Pengingat gagal dimuat.')
  })

  it('still say empty when there is none', () => {
    answer({ listReminders: { data: { data: [], meta: { total: 0 } } } })
    expect(view('pengingat')).toContain('Tidak ada pengingat dalam rentang ini')
  })
})

describe('the tag and segment filters', () => {
  it('say they did not load and offer to try again', () => {
    answer({ listTags: { error: 'gangguan' }, listSegments: { data: [] } })
    const html = view('daftar')
    expect(html).toContain('Filter tag dan segmen gagal dimuat. gangguan')
    expect(retry()).toEqual(['listTags'])
  })

  it('tell the filter bar that a list is not loaded, not that it is empty', () => {
    answer({ listTags: { error: 'gangguan' } })
    view('daftar')
    expect(h.filters).toMatchObject({ tags: undefined, segments: undefined })
  })
})
