import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Order } from '@mandalika/api'

const h = vi.hoisted(() => ({
  done: undefined as undefined | ((result?: { completed: boolean }) => Promise<void> | void),
}))
// A static render cannot click, so the panel starts on the cancel form.
vi.mock('react', async (actual) => {
  const react = await actual<typeof import('react')>()
  return { ...react, useState: (initial: unknown) => react.useState(initial === 'receipt' ? 'void' : initial) }
})
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: 'me', role: 'admin', permissions: [] } }) }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outletId: '' }) }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../ui/SlideOver', () => ({ SlideOver: (p: { children: ReactNode }) => <div>{p.children}</div> }))
vi.mock('./useFreshOrder', () => ({
  useFreshOrder: (order: Order) => ({ order, status: 'ready', blocked: false, changed: false, guard: { refresh: async () => null } }),
}))
vi.mock('./VoidOrderForm', () => ({
  VoidOrderForm: (p: { onDone: typeof h.done }) => { h.done = p.onDone; return null },
}))

import { SALE_MARKS_CHANGED } from '../../lib/saleMarks'
import { OrderDetailPanel } from './OrderDetailPanel'

const sale = (patch: Partial<Order>) => ({
  id: 'o1', orderNumber: 'A-1', status: 'completed', total: 45000, subtotal: 45000, discountAmount: 0, taxAmount: 0, change: 0,
  amountPaid: 45000, paymentMethod: 'cash', cashierName: 'Sari', createdAt: '2026-12-30T03:00:00Z', items: [], ...patch,
}) as unknown as Order

/** The events sent once the cancel form reports `result`, with the reload of the sale done by then. */
const sent = async (order: Order, result?: { completed: boolean }) => {
  const steps: string[] = []
  vi.stubGlobal('window', { dispatchEvent: (e: Event) => { steps.push(e.type) } })
  h.done = undefined
  renderToStaticMarkup(
    <OrderDetailPanel order={order} methods={undefined} canRefund={false} canVoid
      onDone={async () => { await Promise.resolve(); steps.push('reloaded') }} onClose={() => {}} />,
  )
  await h.done!(result)
  return steps
}

describe('the number of open marks after a sale is cancelled', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const markCheck = { checkedAt: '2026-12-31T03:00:00Z', checkedByName: 'Rani', note: 'Sudah ditanya' }

  it('is asked for again, for an open mark and for a checked one whose replacement is open again', async () => {
    for (const patch of [
      { priceWarningReason: 'list_price_differs' },
      { giftWarningReason: 'gift_no_reason' },
      { priceWarningReason: 'list_price_differs', markCheck },
    ]) {
      expect(await sent(sale(patch), { completed: true })).toEqual(['reloaded', SALE_MARKS_CHANGED])
    }
  })

  // The answer to a cancellation can get lost: the sale is then loaded again and may turn out to be cancelled.
  it('is asked for again when the form reports no result', async () => {
    expect(await sent(sale({ priceWarningReason: 'list_price_differs' }))).toEqual(['reloaded', SALE_MARKS_CHANGED])
  })

  it('is left alone for a sale without a price or gift mark', async () => {
    expect(await sent(sale({}), { completed: true })).toEqual(['reloaded'])
    expect(await sent(sale({}))).toEqual(['reloaded'])
  })
})
