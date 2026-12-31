import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CustomerProfileSheet, freshCustomer } from './CustomerProfileSheet'
import { elements, textOf } from '../lib/hookHarness'

const NOW = Date.parse('2026-10-27T12:00:00Z')
const rina = { id: 'c1', name: 'Rina', phone: '081200009999', points: 70, totalSpent: 2_500_000, visitCount: 4, createdAt: '2026-01-01T00:00:00Z' }
const profile = {
  customer: { id: 'c1', name: 'Rina', phone: '081200009999', tier: 'Gold', points: 70, since: '2026-01-01T00:00:00Z', orderCount: 4, totalSpend: 2_500_000 },
  rewardsAvailable: 1,
  lastOrders: [{ id: 'o1', number: 'ORD-1', at: '2026-10-06T12:00:00Z', outletCode: 'AAA', paymentMethod: 'cash', total: 300000, lines: [{ productId: 'p', name: 'Rose', size: '50ml', qty: 3, free: false }] }],
  frequentItems: [{ productId: 'p', size: '50ml', name: 'Rose', count: 6 }],
  notes: [{ at: '2026-02-02', text: 'suka floral', kind: 'catatan' }],
  pitch: { lastItem: 'Rose', lastAt: '2026-10-06T12:00:00Z', usualIntervalDays: 20, neverTriedCategories: ['Woody'] },
}
const render = (over: Partial<Parameters<typeof CustomerProfileSheet>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(CustomerProfileSheet, {
      customer: rina, status: 'ready', profile: profile as never, localOrders: [], loyaltyEnabled: true, rewardsCount: null, attached: false, now: NOW, online: true, onRetry: vi.fn(),
      onRepeat: vi.fn(), onAddOne: vi.fn(), onSelect: vi.fn(), onClose: vi.fn(), ...over,
    }),
  )

describe('CustomerProfileSheet', () => {
  it('shows the identity, tier, stats, pitch, history, frequent items and notes from the server', () => {
    const html = render()
    for (const t of ['Rina', 'Gold', 'total belanja', 'sejak terakhir', 'Rp 2,5 jt', 'pelanggan sejak', 'Bahan obrolan', 'Terakhir beli Rose', 'Woody belum pernah dicoba', 'Pembelian terakhir', 'Ulangi', 'Sering dibeli', 'suka floral', 'Pilih untuk transaksi ini'])
      expect(html).toContain(t)
    expect(html).not.toContain('Riwayat lengkap butuh internet')
  })

  it('falls back to this tablet receipts and says the full history needs internet', () => {
    const html = render({
      status: 'unavailable', profile: null, online: false,
      localOrders: [{ id: 'l1', number: 'ORD-L', at: '2026-10-26T12:00:00Z', paymentMethod: 'cash', total: 100000, lines: [{ productId: 'p', name: 'Oud', size: '10ml', qty: 1, free: false }] }],
    })
    expect(html).toContain('Riwayat lengkap butuh internet')
    expect(html).toContain('Oud')
    expect(html).not.toContain('Bahan obrolan')
    expect(html).not.toContain('total belanja')
    expect(html).not.toContain('Sering dibeli')
  })

  it('disables Ulangi for a sale made only of reward lines', () => {
    const html = render({ profile: { ...profile, lastOrders: [{ ...profile.lastOrders[0], lines: [{ productId: 'p', name: 'Gift', size: '10ml', qty: 1, free: true }] }] } as never })
    expect(html).toMatch(/<button aria-label="Ulangi ORD-1"[^>]*disabled=""/)
  })

  it('turns the gold bar into a close button when the customer is already on the sale', () => {
    expect(render({ attached: true })).toContain('Sudah dipilih')
  })

  it('uses the live reward count when the cart knows it and hides loyalty stats when loyalty is off', () => {
    expect(render({ rewardsCount: 3 })).toContain('3 hadiah')
    expect(render({ loyaltyEnabled: false })).not.toContain('hadiah<')
  })

  it('lists Pembelian terakhir before Sering dibeli, with outlet and method on the second line', () => {
    const html = render()
    expect(html.indexOf('Pembelian terakhir')).toBeLessThan(html.indexOf('Sering dibeli'))
    expect(html).toContain('AAA · Tunai')
  })

  it('tints the hadiah tile only when a reward is available and writes points with a thousands dot', () => {
    expect(render({ rewardsCount: 0 })).not.toContain('bg-reward-bg')
    expect(render({ rewardsCount: 2 })).toContain('bg-reward-bg')
    expect(render({ profile: { ...profile, customer: { ...profile.customer, points: 1250 } } as never })).toContain('1.250')
  })

  it('stays closed without a customer', () => {
    expect(render({ customer: null })).toBe('')
  })

  it('shows the points a sale can use: the balance minus the points debt', () => {
    const owing = { ...profile, customer: { ...profile.customer, points: 1250, pointsDebt: 250 } }
    const html = render({ profile: owing as never })
    expect(html).toContain('>1.000<')
    expect(html).not.toContain('1.250')
  })

  it('shows them for a customer kept on the tablet too', () => {
    const html = render({ customer: { ...rina, points: 1250, pointsDebt: 250 }, status: 'unavailable', profile: null, online: false })
    expect(html).toContain('>1.000<')
    expect(html).not.toContain('1.250')
  })
})

describe('freshCustomer', () => {
  const server = (points: number, pointsDebt?: number) => ({ customer: { id: 'c1', points, pointsDebt } })

  it('takes the balance and the points debt of the profile together', () => {
    expect(freshCustomer({ ...rina, points: 5, pointsDebt: 5 }, server(80, 30))).toMatchObject({ points: 80, pointsDebt: 30 })
    expect(freshCustomer({ ...rina, points: 5, pointsDebt: 5 }, server(80, 0))).toMatchObject({ points: 80, pointsDebt: 0 })
  })

  it('keeps the known debt when the server does not name one', () => {
    expect(freshCustomer({ ...rina, points: 5, pointsDebt: 5 }, server(80))).toMatchObject({ points: 80, pointsDebt: 5 })
  })

  it('changes nothing for another customer or without a profile', () => {
    const other = { ...rina, id: 'c2', points: 5, pointsDebt: 5 }
    expect(freshCustomer(other, server(80, 30))).toBe(other)
    expect(freshCustomer(other, null)).toBe(other)
  })
})

describe('CustomerProfileSheet payment name', () => {
  it('uses the configured label of a method', () => {
    const html = render({ profile: { ...profile, lastOrders: [{ ...profile.lastOrders[0], paymentMethod: 'bca' }] } as never, paymentMethods: [{ id: 'bca', label: 'BCA' }] })
    expect(html).toContain('· BCA')
  })
})

describe('CustomerProfileSheet when the profile could not be loaded', () => {
  const failed = { status: 'unavailable' as const, profile: null }

  it('says so, offers to try again and never says nothing was bought', () => {
    const html = render(failed)
    expect(html).toContain('Riwayat lengkap gagal dimuat.')
    expect(html).toContain('Coba lagi')
    expect(html).toContain('Tidak ada pembelian di tablet ini.')
    expect(html).not.toContain('Belum ada pembelian tercatat.')
    expect(html).not.toContain('butuh internet')
  })

  it('offers no retry without a connection', () => {
    const html = render({ ...failed, online: false })
    expect(html).toContain('Riwayat lengkap butuh internet.')
    expect(html).toContain('Tidak ada pembelian di tablet ini.')
    expect(html).not.toContain('Coba lagi')
  })

  it('keeps a profile that could not be refreshed and says so above it', () => {
    const html = render({ refreshFailed: true })
    expect(html).toContain('Riwayat lengkap gagal dimuat.')
    expect(html).toContain('Coba lagi')
    expect(html.indexOf('Riwayat lengkap gagal dimuat.')).toBeLessThan(html.indexOf('Pembelian terakhir'))
    expect(html).toContain('Terakhir beli Rose')
  })

  it('shows that a kept profile is being loaded again, without a second button', () => {
    const html = render({ refreshFailed: true, refreshing: true })
    expect(html).toContain('Memuat riwayat')
    expect(html).not.toContain('gagal dimuat')
    expect(html).not.toContain('Coba lagi')
    expect(html).toContain('Bahan obrolan')
  })

  it('says without a retry that the server has no history for this customer', () => {
    const html = render({ status: 'notFound', profile: null })
    expect(html).toContain('Riwayat lengkap belum tersedia untuk pelanggan ini.')
    expect(html).not.toContain('gagal dimuat')
    expect(html).not.toContain('Coba lagi')
    expect(html).not.toContain('Belum ada pembelian tercatat')
    expect(html).toContain('Pilih untuk transaksi ini')
  })

  it('does not put the points of a kept profile on the sale', () => {
    const onSelect = vi.fn()
    const tree = CustomerProfileSheet({
      customer: { ...rina, points: 5 }, status: 'ready', profile: profile as never, online: true, onRetry: vi.fn(), localOrders: [],
      loyaltyEnabled: true, rewardsCount: null, attached: false, now: NOW, refreshFailed: true,
      onRepeat: vi.fn(), onAddOne: vi.fn(), onSelect, onClose: vi.fn(),
    })
    const bar = elements(tree).find((e) => e.type === 'button' && textOf(e.props.children).includes('Pilih untuk transaksi ini'))!
    ;(bar.props.onClick as () => void)()
    expect(onSelect.mock.calls[0][0].points).toBe(5)
  })

  it('says nothing was bought only after the server answered so', () => {
    expect(render({ profile: { ...profile, lastOrders: [] } as never })).toContain('Belum ada pembelian tercatat.')
  })
})
