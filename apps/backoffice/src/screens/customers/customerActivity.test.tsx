import { describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import { mount } from '../../testing/hookHarness'

const h = vi.hoisted(() => ({ rows: [] as unknown[], error: null as string | null, section: 'notes' }))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  ...(await import('../../testing/hookHarness')).hooks,
}))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: (fn: () => unknown) => {
    const src = String(fn)
    if (src.includes('getCustomer')) return { data: { id: 'c1', name: 'Dewi', points: 0 }, error: null, loading: false, refetch: async () => {} }
    const paged = src.includes('listInteractions') || src.includes('listPointTransactions')
    const data = h.error && !h.rows.length ? undefined : paged ? { data: h.rows, meta: { total: h.rows.length } } : []
    return { data, error: paged ? h.error : null, loading: false, refetch: async () => {} }
  },
}))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outletId: null }) }))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }))
vi.mock('../warehouses/useStockWriteGuard', () => ({ useStockWriteGuard: () => {} }))

import { EmptyState } from '../../ui/EmptyState'
import { MessageStrip } from '../../ui/MessageStrip'
import { Tabs } from '../../ui/Tabs'
import CustomerDetail from './CustomerDetail'

type El = ReactElement<Record<string, unknown>>
const all = (node: unknown, type: unknown): El[] => {
  if (Array.isArray(node)) return node.flatMap((n) => all(n, type))
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [...(el.type === type ? [el] : []), ...all(el.props.children, type)]
}

function open(section: 'notes' | 'points', rows: unknown[], error: string | null) {
  Object.assign(h, { rows, error })
  const render = mount(() => CustomerDetail({ customerId: 'c1', loyaltyEnabled: false, onBack: () => {}, onEdit: () => {} }))
  ;(all(render(), Tabs)[0].props.onChange as (v: string) => void)(section)
  const tree = render()
  return {
    strips: all(tree, MessageStrip).map((s) => JSON.stringify(s.props.children)),
    empty: all(tree, EmptyState).map((s) => s.props.title),
    html: JSON.stringify(tree),
  }
}

const interaction = { id: 'i1', type: 'catatan', interactionDate: '2026-12-01', note: 'telepon balik' }
const points = { id: 'p1', type: 'adjust', createdAt: '2026-12-01T00:00:00Z', points: 5, balanceAfter: 5, reason: 'koreksi stok' }

describe.each([
  ['notes', 'Interaksi gagal dimuat.', 'Belum ada interaksi', interaction, 'telepon balik'],
  ['points', 'Riwayat poin gagal dimuat.', 'Belum ada transaksi poin', points, 'koreksi stok'],
] as const)('the %s of a customer', (section, message, emptyText, row, shown) => {
  it('say they did not load instead of saying there is none', () => {
    const view = open(section, [], 'gangguan')
    expect(view.strips.join()).toContain(message)
    expect(view.empty).toEqual([])
  })

  it('stay when a later load fails', () => {
    const view = open(section, [row], 'gangguan')
    expect(view.strips.join()).toContain(message)
    expect(view.html).toContain(shown)
  })

  it('still say empty when there is none', () => {
    expect(open(section, [], null).empty).toEqual([emptyText])
  })
})
