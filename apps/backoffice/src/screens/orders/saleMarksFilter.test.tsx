import { describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { OrderFilters } from '../reports/orderQuery'

const h = vi.hoisted(() => ({
  filters: undefined as unknown, buttons: new Map<string, () => void>(),
  list: {} as Record<string, unknown>, patches: [] as unknown[], search: [] as string[], typed: '',
  marks: 0 as number | null, dialog: false, drafts: [] as unknown[],
  selects: new Map<string, (e: { target: { value: string } }) => void>(),
  user: { role: 'admin', permissions: [] as string[] }, outletId: '', asked: [] as unknown[][],
}))
vi.mock('../../ui/Field', () => ({
  Input: () => null,
  ListSearch: () => null,
  Select: (p: { id: string; onChange: (e: { target: { value: string } }) => void }) => {
    h.selects.set(p.id, p.onChange)
    return null
  },
}))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: h.user }) }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outletId: h.outletId }) }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../ui/Button', () => ({
  Button: (p: { children: ReactNode; onClick?: () => void }) => {
    if (typeof p.children === 'string' && p.onClick) h.buttons.set(p.children, p.onClick)
    return null
  },
}))
vi.mock('../../lib/router/useRoute', () => ({ useRoute: () => ({ path: [], query: {} }) }))
vi.mock('../../lib/router/useListState', () => ({
  useListState: () => [
    { q: '', status: '', bayar: '', tanda: 'gift', dari: '', sampai: '', semua: false, hal: 1, per: 50, ...h.list },
    (patch: unknown) => { h.patches.push(patch) },
  ],
}))
vi.mock('../reports/useUrlSearchText', () => ({ useUrlSearchText: () => [h.typed, (text: string) => { h.search.push(text) }] }))
vi.mock('../reports/useOpenSaleMarks', () => ({
  useOpenSaleMarks: (...args: unknown[]) => { h.asked.push(args); return h.marks },
}))
// The dialog of narrow screens shows only after "Filter": `dialog` opens it from the first render on.
vi.mock('react', async (actual) => {
  const react = await actual<typeof import('react')>()
  return {
    ...react,
    useState: (initial: unknown) => h.dialog && initial === null
      ? [
          { q: '', status: '', bayar: '', tanda: '', dateFrom: '2026-12-31', dateTo: '2026-12-31', semua: false },
          (draft: unknown) => { h.drafts.push(draft) },
        ]
      : react.useState(initial),
  }
})
vi.mock('../../ui/Modal', () => ({ Modal: (p: { children: ReactNode; footer: ReactNode }) => <>{p.children}{p.footer}</> }))
vi.mock('../reports/useHistoricalPaymentIds', () => ({ useHistoricalPaymentIds: () => [] }))
vi.mock('../reports/useOrderReport', () => ({
  useOrderReport: (filters: unknown) => {
    h.filters = filters
    const idle = { data: undefined, error: null, loading: true, refetch: async () => {} }
    return { summary: idle, list: idle }
  },
}))

import { OrdersPanel } from '../Orders'
import { TransactionFilters } from './TransactionFilters'

describe('the mark filter', () => {
  it('goes from the URL to the list and summary requests', () => {
    renderToStaticMarkup(<OrdersPanel outlets={[]} />)
    expect((h.filters as OrderFilters).mark).toBe('gift')
  })

  it('is set by its own field and named in the filter summary', () => {
    const onChange = vi.fn()
    const html = renderToStaticMarkup(
      <TransactionFilters value={{ q: '', status: '', bayar: '', tanda: 'gift', dateFrom: '', dateTo: '', semua: true }}
        today="2026-12-31" payments={[]} onChange={onChange} />,
    )
    expect(html).toContain('Semua tanggal · Hadiah perlu dicek')
    h.selects.get('orders-tanda')!({ target: { value: 'price' } })
    expect(onChange).toHaveBeenCalledWith({ tanda: 'price' })
  })

  it('is cleared by "Atur ulang"', () => {
    const onChange = vi.fn()
    renderToStaticMarkup(
      <TransactionFilters value={{ q: '', status: '', bayar: '', tanda: 'gift', dateFrom: '', dateTo: '', semua: true }}
        today="2026-12-31" payments={[]} onChange={onChange} />,
    )
    h.buttons.get('Atur ulang')!()
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ tanda: '' }))
  })
})

describe('"Belum dicek"', () => {
  const fields = (onChange: (patch: object) => void) => renderToStaticMarkup(
    <TransactionFilters value={{ q: '', status: '', bayar: '', tanda: '', dateFrom: '2026-12-31', dateTo: '2026-12-31', semua: false }}
      today="2026-12-31" payments={[]} onChange={onChange} />,
  )

  it('ticks "Semua tanggal" with it in the live filters, and no other mark does', () => {
    const onChange = vi.fn()
    fields(onChange)
    h.selects.get('orders-tanda')!({ target: { value: 'open' } })
    expect(onChange).toHaveBeenLastCalledWith({ tanda: 'open', semua: true })
    h.selects.get('orders-tanda')!({ target: { value: 'checked' } })
    expect(onChange).toHaveBeenLastCalledWith({ tanda: 'checked' })
  })

  it('ticks it in the draft of the dialog too, which "Terapkan" then sends', () => {
    const onChange = vi.fn()
    h.dialog = true
    try {
      fields(onChange)
      h.selects.get('orders-tanda')!({ target: { value: 'open' } })
      expect(onChange).not.toHaveBeenCalled()
      expect(h.drafts).toEqual([expect.objectContaining({ tanda: 'open', semua: true })])
    } finally {
      h.dialog = false
    }
  })
})

describe('the strip about open marks', () => {
  const view = (list: Record<string, unknown>, marks: number | null, typed = '') => {
    Object.assign(h, { list, marks, typed, patches: [], search: [] })
    h.buttons.clear()
    return renderToStaticMarkup(<OrdersPanel outlets={[]} />)
  }
  const strip = 'transaksi dengan tanda harga atau hadiah belum dicek.'

  it('says how many are open and leads to all of them, with every other filter cleared', () => {
    expect(view({ tanda: '', status: 'refunded', bayar: 'qris' }, 1200, 'INV')).toContain(`1.200 ${strip}`)
    h.buttons.get('Tampilkan semua')!()
    expect(h.search).toEqual([''])
    expect(h.patches).toEqual([{ tanda: 'open', semua: true, status: '', bayar: '', q: '', dari: '', sampai: '', hal: 1 }])
  })

  it('says that the number is not known', () => {
    expect(view({ tanda: '' }, null)).toContain('Jumlah tanda yang belum dicek belum diketahui.')
  })

  it('is left out at zero, and where all open ones are shown already', () => {
    expect(view({ tanda: '' }, 0)).not.toContain('belum dicek.')
    expect(view({ tanda: 'open', semua: true }, 2)).not.toContain(strip)
    for (const narrowed of [{ semua: false }, { status: 'completed' }, { bayar: 'qris' }]) {
      expect(view({ tanda: 'open', semua: true, ...narrowed }, 2)).toContain(strip)
    }
    expect(view({ tanda: 'open', semua: true }, 2, 'INV')).toContain(strip)
  })


  it('asks for the number only for those who may check and see the sales, in the chosen outlet', () => {
    const before = h.user
    try {
      for (const [role, permissions, enabled] of [
        ['admin', [], true],
        ['manager', ['view_transactions'], false],
        ['manager', ['view_transactions', 'void_any'], true],
        ['cashier', ['view_transactions', 'void_any'], false],
      ] as const) {
        Object.assign(h, { user: { role, permissions: [...permissions] }, outletId: 'o2', asked: [] })
        view({ tanda: '' }, 0)
        expect(h.asked).toEqual([[enabled, 'o2']])
      }
    } finally {
      Object.assign(h, { user: before, outletId: '' })
    }
  })
})
