import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { components } from '@mandalika/api'
import { RefundDialog } from './RefundDialog'

type Order = components['schemas']['Order']

const orderWith = (refundGroup: string): Order => ({
  id: 'o1', orderNumber: 'BSD-1', status: 'completed', paymentMethod: 'cash', total: 100000, subtotal: 100000, discountAmount: 0, taxAmount: 0,
  createdAt: '2026-12-04T09:00:00Z', cashierName: 'Rina',
  items: [
    { lineNo: 0, productId: 'p1', productName: 'Paket', variantSize: '50 ml', quantity: 1, subtotal: 100000, netAmount: 100000, refundGroup },
    { lineNo: 1, productId: 'p2', productName: 'Hadiah', variantSize: 'M', quantity: 1, subtotal: 0, netAmount: 0, isReward: true, refundGroup },
  ],
}) as unknown as Order
const render = (o: Order) => renderToStaticMarkup(createElement(RefundDialog, { order: o, isProcessing: false, onConfirm: vi.fn(), onClose: vi.fn() }))

describe('RefundDialog group labels', () => {
  it('labels a spin group', () => expect(render(orderWith('spin:S:1'))).toContain('Spin wheel (refund bersama)'))
  it('keeps Bundle for set groups and Paket otherwise', () => {
    expect(render(orderWith('set:1'))).toContain('Bundle (refund bersama)')
    expect(render(orderWith('bxgy:P:1'))).toContain('Paket (refund bersama)')
  })
})

describe('RefundDialog promotion on the same products', () => {
  const NOTE = 'Semua barang promo ini dikembalikan bersama, tidak bisa sebagian.'
  const twoUnits = (refundGroup: string | null): Order => {
    const o = orderWith('x')
    return { ...o, items: [{ lineNo: 0, productId: 'p1', productName: 'Oud', variantSize: '50 ml', price: 50000, quantity: 2, subtotal: 100000, netAmount: 100000, refundGroup }] } as unknown as Order
  }

  it('names the group and says why it goes back together', () => {
    const html = render(twoUnits('same:P:1'))
    expect(html).toContain('Promo beli-gratis (refund bersama)')
    expect(html).toContain(NOTE)
  })
  it('gives a line of two units no plus or minus', () => {
    expect(render(twoUnits(null))).toContain('Tambah Oud')
    expect(render(twoUnits('same:P:1'))).not.toMatch(/Tambah Oud|Kurangi Oud/)
  })
  it('keeps the note off a gift group', () => expect(render(orderWith('bxgy:P:1'))).not.toContain(NOTE))
})
