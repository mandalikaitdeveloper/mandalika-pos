import { describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Order } from '@mandalika/api'

vi.mock('../../auth', () => ({ useAuth: () => ({ user: { role: 'admin', permissions: [] } }) }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outletId: '' }) }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../ui/SlideOver', () => ({ SlideOver: (p: { children: ReactNode }) => <div>{p.children}</div> }))
vi.mock('./useFreshOrder', () => ({ useFreshOrder: (order: Order) => ({ order, status: 'ready', blocked: false, changed: false, guard: {} }) }))
vi.mock('./OrderRefundSection', () => ({ OrderRefundSection: () => null }))
vi.mock('./OrderVoidInfo', () => ({ OrderReplacementInfo: () => null, OrderVoidInfo: () => null }))

import { OrderStatusCell } from '../Orders'
import { OrderDetailPanel } from './OrderDetailPanel'
import { TransactionFilters } from './TransactionFilters'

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
    for (const text of ['Filter tanda', 'Semua tanda', 'Diskon perlu dicek', 'Harga beda dari daftar', 'Hadiah perlu dicek']) {
      expect(html).toContain(text)
    }
    expect(html).toContain('<option value="gift" selected="">')
  })
})
