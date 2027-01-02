import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Transfer } from '@mandalika/api'
import { find, mount } from '../../testing/hookHarness'
import { answer, refetched, retry } from '../../testing/loadStates'

// The form keeps what was typed, so it runs on the small hook stand-in; the other screens render to markup.
const h = vi.hoisted(() => ({ standIn: false }))
vi.mock('react', async (orig) => {
  const real = await orig<typeof import('react')>()
  const { hooks } = await import('../../testing/hookHarness')
  const either = (name: keyof typeof hooks) => (...args: unknown[]) =>
    ((h.standIn ? hooks[name] : real[name]) as (...a: unknown[]) => unknown)(...args)
  return { ...real, useState: either('useState'), useEffect: either('useEffect'), useMemo: either('useMemo'), useRef: either('useRef'), useCallback: either('useCallback') }
})
vi.mock('../../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../../testing/loadStates')).polled }))
vi.mock('../../ui/Button', async () => ({ Button: (await import('../../testing/loadStates')).Button }))
vi.mock('../../hooks/useStockDocumentGuard', () => ({ useStockDocumentGuard: () => ({ current: false }) }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: 'me', role: 'admin', outletId: null } }) }))
vi.mock('../../lib/router/navigate', () => ({ navigate: () => {} }))
vi.mock('../../lib/router/useRoute', () => ({ useRoute: () => ({ path: ['inventori', 'transfer', 'baru'] }) }))

import { Select } from '../../ui/Field'
import { PageHeader } from '../../ui/PageHeader'
import { Transfers } from './Transfers'
import { TransferDetail } from './TransferDetail'
import { SourceStockEmpty, TransferForm } from './TransferForm'

const rows = [{ productId: 'p1', productName: 'Parfum A', variantSize: '30ml', stock: 40 }]
type El = { type: unknown; props: Record<string, unknown> }
const every = (node: unknown, match: (el: El) => boolean): El[] => {
  if (Array.isArray(node)) return node.flatMap((n) => every(n, match))
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [...(match(el) ? [el] : []), ...every(Object.values(el.props), match)]
}
const texts = (node: unknown): string[] => {
  if (typeof node === 'string' || typeof node === 'number') return [String(node)]
  if (Array.isArray(node)) return node.flatMap(texts)
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  return Object.values((node as El).props).flatMap(texts)
}

const newForm = () => {
  const render = mount(() => TransferForm({
    outlets: [{ id: 'o1', name: 'Outlet Satu' }] as never, warehouses: [{ id: 'w1', name: 'Pusat' }] as never,
    access: { wide: true, outletIds: [] }, onCancel: () => {}, onCreated: () => {},
  }))
  const pick = (label: string, value: string) =>
    (every(render(), (el) => el.type === Select && el.props.label === label)[0].props.onChange as (e: unknown) => void)({ target: { value } })
  const save = async () => {
    const actions = find(render(), PageHeader)!.props.actions
    const button = every(actions, (el) => typeof el.props.onClick === 'function').at(-1)!
    await (button.props.onClick as () => Promise<void>)()
  }
  const empty = () => find(render(), SourceStockEmpty)?.props as { error: string | null; onRetry?: () => void } | undefined
  const text = () => texts(render()).join('|')
  return { pick, save, empty, text }
}

beforeEach(() => {
  h.standIn = false
  answer({})
})

describe('the source stock of a new transfer', () => {
  beforeEach(() => { h.standIn = true })

  it('is loading, not empty, until it has answered', () => {
    answer({ getTransferLocationStock: { loading: true } })
    const form = newForm()
    form.pick('Sumber', 'warehouse:w1')
    expect(form.text()).toContain('Memuat stok…')
    expect(form.empty()).toBeUndefined()
  })

  it('offers to try again when it failed', () => {
    answer({ getTransferLocationStock: { error: 'gangguan' } })
    const form = newForm()
    form.pick('Sumber', 'warehouse:w1')
    expect(form.empty()?.error).toBe('gangguan')
    form.empty()?.onRetry?.()
    expect(refetched).toEqual(['getTransferLocationStock'])
  })

  it('keeps the rows when a later load fails', () => {
    answer({ getTransferLocationStock: { data: { source: 'warehouse:w1', rows }, error: 'gangguan' } })
    const form = newForm()
    form.pick('Sumber', 'warehouse:w1')
    expect(form.text()).toContain('Parfum A')
    expect(form.text()).toContain('gangguan')
  })

  it('still says empty for a source that has none', () => {
    answer({ getTransferLocationStock: { data: { source: 'warehouse:w1', rows: [] } } })
    const form = newForm()
    form.pick('Sumber', 'warehouse:w1')
    expect(form.empty()?.error).toBeNull()
  })

  it('never shows the rows of the source picked before, and does not save without the new ones', async () => {
    answer({ getTransferLocationStock: { data: { source: 'warehouse:w1', rows } } })
    const form = newForm()
    form.pick('Sumber', 'warehouse:w1')
    expect(form.text()).toContain('Parfum A')
    form.pick('Sumber', 'outlet:o1')
    expect(form.text()).not.toContain('Parfum A')
    form.pick('Tujuan', 'warehouse:w1')
    await form.save()
    expect(form.text()).toContain('Stok sumber belum dimuat.')
  })
})

describe('the locations of a new transfer', () => {
  it('says they did not load and offers to try again', () => {
    answer({ listOutlets: { error: 'gangguan' }, listWarehouses: { data: [] } })
    const html = renderToStaticMarkup(<Transfers />)
    expect(html).toContain('Daftar lokasi gagal dimuat. gangguan')
    expect(retry()).toEqual(['listOutlets', 'listWarehouses'])
  })

  it('says nothing when they loaded', () => {
    answer({ listOutlets: { data: [] }, listWarehouses: { data: [] } })
    expect(renderToStaticMarkup(<Transfers />)).not.toContain('gagal dimuat')
  })
})

describe('one transfer', () => {
  const transfer = {
    id: 't1', transferNo: 'TRF-1', status: 'draft', source: { kind: 'warehouse', id: 'w1', name: 'Pusat' },
    dest: { kind: 'outlet', id: 'o1', name: 'Outlet Satu' }, items: [], createdAt: '2026-01-03T05:00:00Z',
  } as unknown as Transfer
  const detail = () => renderToStaticMarkup(<TransferDetail id="t1" onBack={() => {}} />)

  it('says it did not load and offers to try again', () => {
    answer({ getTransfer: { error: 'gangguan' } })
    expect(detail()).toContain('Transfer gagal dimuat. gangguan')
    expect(retry()).toEqual(['getTransfer'])
  })

  it('keeps the loaded one and says the newest data is missing', () => {
    answer({ getTransfer: { data: transfer, error: 'gangguan' } })
    const html = detail()
    expect(html).toContain('TRF-1')
    expect(html).toContain('Data terbaru gagal dimuat. gangguan')
    expect(retry()).toEqual(['getTransfer'])
  })
})
