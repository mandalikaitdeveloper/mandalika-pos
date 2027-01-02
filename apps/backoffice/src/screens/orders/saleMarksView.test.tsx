import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Order } from '@mandalika/api'

const me = vi.hoisted(() => ({ user: { id: 'me', role: 'admin', permissions: [] as string[] } }))
vi.mock('../../auth', () => ({ useAuth: () => me }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outletId: '' }) }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../ui/SlideOver', () => ({ SlideOver: (p: { children: ReactNode }) => <div>{p.children}</div> }))
vi.mock('./useFreshOrder', () => ({ useFreshOrder: (order: Order) => ({ order, status: 'ready', blocked: false, changed: false, guard: {} }) }))
vi.mock('./OrderRefundSection', () => ({ OrderRefundSection: () => null }))
vi.mock('./OrderVoidInfo', () => ({ OrderReplacementInfo: () => null, OrderVoidInfo: () => null }))

import { OrderStatusCell } from '../Orders'
import { OrderDetailPanel } from './OrderDetailPanel'
import { TransactionFilters } from './TransactionFilters'
import { BRAND } from '../../lib/brand'

const plain = {
  id: 'o1', orderNumber: 'A-1', status: 'completed', total: 45000, subtotal: 45000, discountAmount: 0, taxAmount: 0, change: 0,
  amountPaid: 45000, paymentMethod: 'cash', cashierName: 'Sari', createdAt: '2026-12-30T03:00:00Z',
  items: [{ productId: 'p', productName: 'Oud', variantSize: '50ml', price: 45000, quantity: 1, subtotal: 45000 }],
} as unknown as Order
const marked = {
  ...plain, discountWarning: true, discountWarningReason: 'expired', priceWarningReason: 'list_price_differs',
  giftWarningReason: 'gift_no_reason', items: [{ ...plain.items[0], listPrice: 50000 }],
} as Order

const detail = (order: Order) => renderToStaticMarkup(
  <OrderDetailPanel order={order} methods={undefined} canRefund={false} canVoid={false} onDone={async () => {}} onClose={() => {}} />,
)

describe('sale marks on screen', () => {
  it('shows a chip with words for each mark', () => {
    const html = renderToStaticMarkup(<OrderStatusCell order={marked} />)
    for (const chip of ['⚠ Diskon', '⚠ Harga', '⚠ Hadiah']) expect(html).toContain(chip)
    expect(html).toContain('title="Promo atau kode sudah berakhir saat transaksi."')
    expect(html).not.toContain('list_price_differs')
    expect(renderToStaticMarkup(<OrderStatusCell order={plain} />)).not.toContain('⚠')
  })

  it('shows a checked price or gift mark without the warning, while a discount mark stays one', () => {
    const markCheck = { checkedAt: '2026-12-31T03:00:00Z', checkedByName: 'Rani', note: 'Sudah ditanya' }
    const html = renderToStaticMarkup(<OrderStatusCell order={{ ...marked, markCheck }} />)
    for (const chip of ['Harga · dicek', 'Hadiah · dicek']) expect(html).toMatch(new RegExp(`class="[^"]*bg-paper-2[^"]*">${chip}<`))
    expect(html).toContain('title="Harga jual berbeda dari daftar harga."')
    expect(html).toContain('⚠ Diskon')
    expect(html).not.toContain('⚠ Harga')
    expect(html).not.toContain('⚠ Hadiah')
    // A cancelled sale needs no check, so it was not checked.
    expect(renderToStaticMarkup(<OrderStatusCell order={{ ...marked, status: 'cancelled' }} />)).toContain('⚠ Harga')
  })

  it('explains the marks above the items and gives the list price under the line', () => {
    const html = detail(marked)
    for (const text of ['Perlu dicek', 'Diskon: Promo atau kode', 'Harga: Harga jual berbeda', 'Hadiah: Barang ditandai hadiah', 'Harga daftar']) {
      expect(html).toContain(text)
    }
    const none = detail(plain)
    expect(none).not.toContain('Perlu dicek')
    expect(none).not.toContain('Harga daftar')
  })

  it('offers the mark filter', () => {
    const html = renderToStaticMarkup(
      <TransactionFilters value={{ q: '', status: '', bayar: '', tanda: 'gift', dateFrom: '', dateTo: '', semua: true }}
        today="2026-12-31" payments={[]} onChange={() => {}} />,
    )
    for (const text of ['Filter tanda', 'Semua tanda', 'Belum dicek', 'Sudah dicek', 'Diskon perlu dicek', 'Harga beda dari daftar', 'Hadiah perlu dicek']) {
      expect(html).toContain(text)
    }
    expect(html).toContain('<option value="gift" selected="">')
  })
})

const rp = (n: number) => BRAND.currency.format(n)
type Line = Order['items'][number]
const line = (patch: Partial<Line>): Line => ({ ...plain.items[0], price: 1000, subtotal: 1000, ...patch }) as Line
const sale = (items: Line[], patch: Partial<Order> = {}): Order =>
  ({ ...plain, cashierId: 'kasir-1', priceWarningReason: 'list_price_differs', items, ...patch }) as Order
const count = (html: string, text: string) => html.split(text).length - 1

describe('a marked line', () => {
  it('gives the list price and the difference in rupiah, with the unit amount for several pieces', () => {
    const one = detail(sale([line({ markReason: 'list_price_differs', listPrice: 100000 })]))
    expect(one).toContain(`Harga daftar ${rp(100000)} · lebih rendah ${rp(99000)}<`)
    const two = detail(sale([line({ listPrice: 50000, quantity: 2, subtotal: 2000 })]))
    expect(two).toContain(`lebih rendah ${rp(98000)} (2 × ${rp(49000)})`)
    const over = detail(sale([line({ listPrice: 100000, price: 110000, subtotal: 110000 })]))
    expect(over).toContain(`lebih tinggi ${rp(10000)}<`)
    // A unit amount that is not whole rupiah is left out.
    expect(detail(sale([line({ listPrice: 1000, quantity: 3, subtotal: 1000 })]))).not.toContain('(3 ×')
    // A list price of Rp0 is a price.
    expect(detail(sale([line({ listPrice: 0 })]))).toContain(`Harga daftar ${rp(0)} · lebih tinggi ${rp(1000)}`)
  })

  it('says that a line is not in the price list', () => {
    const html = detail(sale([line({ markReason: 'not_in_price_list' })], { priceWarningReason: 'not_in_price_list' }))
    expect(html).toContain('Tidak ada di daftar harga, selisih tidak diketahui')
    expect(html).toContain('Belum termasuk barang yang tidak ada di daftar harga.')
    // Taken over from a replaced sale: the list price is known, so the difference is shown.
    const taken = detail(sale([line({ markReason: 'list_price_differs,not_in_price_list', listPrice: 5000 })]))
    expect(taken).toContain(`lebih rendah ${rp(4000)}`)
    expect(taken).not.toContain('selisih tidak diketahui')
  })

  it('names the bundle price as the part of the price of today', () => {
    const known = detail(sale([line({ markReason: 'bundle_price_differs', bundleGroup: 1, listPrice: 60000, subtotal: 50000 })]))
    expect(known).toContain(`Bagian harga bundle sekarang ${rp(60000)} · lebih rendah ${rp(10000)}`)
    expect(known).not.toContain('Harga daftar')
    const unknown = detail(sale([line({ markReason: 'bundle_price_differs', bundleGroup: 1 })]))
    expect(unknown).toContain('Selisih tidak diketahui')
    expect(unknown).toContain('Belum termasuk barang yang selisihnya tidak diketahui.')
    expect(unknown).not.toContain('Belum termasuk barang yang tidak ada di daftar harga.')
    const both = detail(sale([line({ markReason: 'bundle_price_differs', bundleGroup: 1 }), line({ markReason: 'not_in_price_list' })],
      { priceWarningReason: 'bundle_price_differs,not_in_price_list' }))
    expect(both).toContain('Belum termasuk barang yang selisihnya tidak diketahui.')
    expect(both).toContain('Belum termasuk barang yang tidak ada di daftar harga.')
  })

  it('explains a group that is no bundle once, and says nothing on a valid bundle', () => {
    const text = 'Isi bundle tidak cocok dengan aturan, jadi tiap barang dibandingkan dengan harga satuannya.'
    const html = detail(sale([
      line({ bundleGroup: 1, listPrice: 100000 }),
      line({ bundleGroup: 1, listPrice: 100000 }),
      line({ bundleGroup: 2 }),
      line({ bundleGroup: 3, markReason: 'bundle_price_differs', listPrice: 2000 }),
    ], { discountWarning: true, discountWarningReason: 'bundle_price_changed,bundle_invalid' }))
    expect(count(html, text)).toBe(1)
    expect(detail(sale([line({ bundleGroup: 1, listPrice: 100000 })]))).not.toContain(text)
  })

  it('says until when an earlier price was valid', () => {
    const until = new Date(2027, 0, 3, 10, 15)
    const html = detail(sale([line({ markReason: 'older_list_price', listPrice: 100000, oldPriceUntil: until.toISOString() })],
      { priceWarningReason: 'older_list_price', createdAt: new Date(2027, 0, 3, 9, 0).toISOString() }))
    expect(html).toContain('Harga lama, berlaku sampai 3 Jan 2027 10:15. Menurut jam tablet, barang dijual sebelum harga berubah.')
  })

  it('gives the reason of a marked gift and its value from the price list', () => {
    const html = detail(sale([line({ markReason: 'gift_no_reason', giftListPrice: 40000, quantity: 2, subtotal: 0 })],
      { priceWarningReason: undefined, giftWarningReason: 'gift_no_reason' }))
    expect(html).toContain('Hadiah: Barang ditandai hadiah tanpa promo atau syarat loyalti.')
    expect(html).toContain(`Nilai menurut daftar harga ${rp(80000)}`)
    expect(html).toContain(`Nilai hadiah bertanda: ${rp(80000)}`)
    expect(html).not.toContain('tidak tercatat per baris')
    const unknown = detail(sale([line({ markReason: 'gift_no_reason,not_in_price_list' })],
      { priceWarningReason: 'not_in_price_list', giftWarningReason: 'gift_no_reason' }))
    expect(unknown).toContain('Nilai tidak diketahui karena barang tidak ada di daftar harga')
    // A gift is not compared, so such a sale carries the gift mark only.
    const only = detail(sale([line({ markReason: 'gift_no_reason' })], { priceWarningReason: undefined, giftWarningReason: 'gift_no_reason' }))
    expect(only).toContain('Belum termasuk barang yang tidak ada di daftar harga.')
    expect(only).not.toContain('selisihnya tidak diketahui')
  })
})

describe('the totals of the marks', () => {
  it('lists only the amounts that exist, and the correction of a replacement', () => {
    const html = detail(sale([line({ listPrice: 100000 }), line({ listPrice: 100000, subtotal: 110000 })]))
    expect(html).toContain(`Lebih rendah dari daftar: ${rp(99000)}`)
    expect(html).toContain(`Lebih tinggi dari daftar: ${rp(10000)}`)
    expect(html).not.toContain('Nilai hadiah bertanda')
    expect(html).not.toContain('Termasuk penyesuaian koreksi')
    const replaced = detail(sale([line({})], { priceWarningReason: 'replaces_marked_sale', correctionAmount: -99000 }))
    expect(replaced).toContain('Transaksi ini menggantikan transaksi yang bertanda.')
    expect(replaced).toContain(`Lebih rendah dari daftar: ${rp(99000)}`)
    // Sign and amount stay on one line.
    expect(replaced).toContain(`Termasuk penyesuaian koreksi <span class="whitespace-nowrap">-${rp(99000)}</span>`)
    // The correction of a sale that replaced no marked one is not part of these amounts.
    expect(detail(sale([line({ listPrice: 100000 })], { correctionAmount: -99000 }))).not.toContain('Termasuk penyesuaian koreksi')
  })

  it('says that an older sale did not record its gift lines', () => {
    expect(detail(sale([line({})], { priceWarningReason: undefined, giftWarningReason: 'gift_no_reason' })))
      .toContain('Barang hadiahnya tidak tercatat per baris pada transaksi lama ini.')
  })
})

describe('the check of a marked sale', () => {
  const open = () => sale([line({ listPrice: 100000 })])
  const check = { checkedAt: new Date(2027, 0, 4, 8, 30).toISOString(), checkedByName: 'Rani', note: 'Sudah ditanya ke kasir' }
  afterEach(() => { me.user = { id: 'me', role: 'admin', permissions: [] } })

  it('asks for a reason from someone who may check', () => {
    const html = detail(open())
    for (const text of ['Perlu dicek', 'Pemeriksaan', 'Alasan *', 'Tandai sudah dicek', 'maxLength="500"',
      'Nama, waktu, dan alasan Anda tersimpan dan tidak bisa diubah. Harga, total, dan stok tidak berubah.']) {
      expect(html).toContain(text)
    }
  })

  it('shows who checked, when and why', () => {
    const html = detail({ ...open(), markCheck: check })
    expect(html).toContain('Tanda transaksi')
    expect(html).not.toContain('Perlu dicek')
    expect(html).toContain('Rani')
    expect(html).toContain('04 Jan 2027 08:30')
    expect(html).toContain('Sudah ditanya ke kasir')
    expect(html).not.toContain('Tandai sudah dicek')
  })

  it('asks for nothing on a cancelled sale', () => {
    const html = detail({ ...open(), status: 'cancelled' })
    expect(html).toContain('Transaksi dibatalkan, jadi tandanya tidak perlu dicek.')
    expect(html).toContain('Tanda transaksi')
    expect(html).not.toContain('Tandai sudah dicek')
  })

  it('leaves an own sale to another person, an admin too', () => {
    const html = detail({ ...open(), cashierId: 'me' })
    expect(html).toContain('Tanda ini harus dicek orang lain karena Anda kasir transaksi ini.')
    expect(html).not.toContain('Tandai sudah dicek')
  })

  it('names the right that is needed, for a cashier with that right too', () => {
    for (const user of [{ id: 'me', role: 'manager', permissions: [] }, { id: 'me', role: 'cashier', permissions: ['void_any'] }]) {
      me.user = user
      const html = detail(open())
      expect(html).toContain('Belum dicek. Pemeriksaan butuh izin Batalkan Transaksi.')
      expect(html).not.toContain('Tandai sudah dicek')
    }
  })

  it('is absent without a price or gift mark', () => {
    expect(detail(plain)).not.toContain('Pemeriksaan')
    const discount = detail({ ...plain, discountWarning: true, discountWarningReason: 'expired' })
    expect(discount).toContain('Perlu dicek')
    expect(discount).not.toContain('Pemeriksaan')
  })
})
