import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import { computePricing } from './pricing'
import { buildReceiptQuote } from './receiptQuote'
import { buildSaleOrderPayload } from './salePayload'
import { CASHIER_INITIAL_STATE } from './state/cashierReducer'
import { planSaleTender } from './tenderSplit'

type Customer = components['schemas']['Customer']
type CartItem = components['schemas']['CartItem']

const customer = { id: 'c1', name: 'Ani', phone: '0812345678', points: 300, pointsDebt: 50 } as Customer
const cart: CartItem[] = [{ productId: 'p1', productName: 'Scent', variantSize: 'M', price: 100000, quantity: 1, subtotal: 100000 }]
const settings = { taxEnabled: false, taxRate: 0, roundingEnabled: false, roundingType: 'none' } as components['schemas']['AppSettings']

describe('a sale with a customer while loyalty is off', () => {
  const derived = computePricing({
    cart, discountType: 'fixed', surchargeType: 'fixed', discountRunning: 0, surchargeRunning: 0, appliedPromotions: [], appliedPromoCodes: [],
    settings, loyalty: { enabled: false, tierEnabled: false, pointsPerThousand: 1, redemptionRate: 100 },
    hasCustomer: true, pointsRedeemed: 200, customerPoints: 250,
  })

  it('spends and earns no points', () => {
    expect([derived.total, derived.redeemedPoints, derived.redeemAmount, derived.earnedPoints]).toEqual([100000, 0, 0, 0])
  })

  it('writes this payload and nothing more', () => {
    const plan = planSaleTender({
      splitMode: false, tenders: [], method: 'qris', amountInput: '', reference: '', due: derived.total, isCash: () => false, labelOf: (id) => id,
    })
    if (!plan.ok) throw new Error(plan.reason)
    const quote = buildReceiptQuote({ cart, derived, tender: { amountPaid: plan.amountPaid, change: plan.change }, refVersion: 1 })
    const payload = buildSaleOrderPayload({
      orderNumber: 'SYN-1', items: cart, plan, state: { ...CASHIER_INITIAL_STATE, selectedCustomer: customer },
      promotionMetadata: { discountAmount: 0 } as never, redeemedPoints: derived.redeemedPoints, shiftId: 's1', quote,
    })
    const { quotedTotal, receiptSnapshot, paymentMethod, amountPaid, ...written } = payload
    expect([quotedTotal, paymentMethod, amountPaid]).toEqual([100000, 'qris', 100000])
    expect(receiptSnapshot).toMatchObject({ redeemedPoints: 0, redeemAmount: 0, total: 100000 })
    expect(written).toEqual({
      orderNumber: 'SYN-1', items: cart, customerId: 'c1', customerName: 'Ani', salesmanId: null, salesmanName: null,
      discountType: null, discountValue: null, surchargeValue: null, surchargeType: null, discountAmount: 0,
      pointsRedeemed: null, notes: null, shiftId: 's1', tenders: [{ method: 'qris', amount: 100000 }],
    })
  })
})
