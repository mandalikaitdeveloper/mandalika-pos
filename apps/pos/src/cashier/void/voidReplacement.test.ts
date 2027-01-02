import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import { planHeldRestore } from '../heldRestore'
import { cashierReducer } from '../state/cashierReducer'
import {
  heldOrderFromVoidedOrder, initialReplacementTenders, isCodeDiscount, isManualDiscount, lockedReplacementTenders, lockedTendersProblem, replacementCorrection,
  startsInSingleMethod, withReturnedCodeUses, type VoidDraft,
} from './voidReplacement'

type Order = components['schemas']['Order']

const draft = (over: Partial<VoidDraft> = {}): VoidDraft => ({
  orderId: 'ord1', orderNumber: 'BSD-1', originalTotal: 100000, originalTenders: [{ method: 'cash', amount: 100000 }],
  reason: 'salah_barang', note: '', stockChoices: {}, shiftId: 's1', amountsLocked: false, kind: 'void_and_replace', ...over,
})

describe('replacementCorrection', () => {
  it('adjust gives original_total and the gap', () => {
    expect(replacementCorrection(draft(), 90000, 'adjust')).toEqual({ correctionTarget: 'original_total', correction: 10000 })
    expect(replacementCorrection(draft(), 120000, 'adjust')).toEqual({ correctionTarget: 'original_total', correction: -20000 })
  })
  it('settle gives no correction on an unlocked draft', () => {
    expect(replacementCorrection(draft(), 90000, 'settle')).toEqual({ correction: 0 })
  })
  it('rounds the cart total and is built from the amount due', () => {
    expect(replacementCorrection(draft(), 89999.6, 'adjust')).toEqual({ correctionTarget: 'original_total', correction: 10000 })
  })
  it('locked drafts always adjust', () => {
    expect(replacementCorrection(draft({ amountsLocked: true }), 90000, 'settle')).toEqual({ correctionTarget: 'original_total', correction: 10000 })
  })
})

describe('tenders', () => {
  it('starts from the original applied tenders (a copy)', () => {
    const d = draft({ originalTenders: [{ method: 'qris', amount: 60000, reference: 'R' }, { method: 'cash', amount: 40000 }] })
    const t = initialReplacementTenders(d)
    expect(t).toEqual(d.originalTenders)
    expect(t).not.toBe(d.originalTenders)
  })
  it('lockedReplacementTenders trims cash change so lines sum to the amount received', () => {
    const cash = [{ id: 'cash', label: 'Tunai', isCash: true }]
    expect(lockedReplacementTenders([{ method: 'cash', amount: 150000 }], 100000, cash)).toEqual([{ method: 'cash', amount: 100000 }])
    expect(lockedReplacementTenders([{ method: 'qris', amount: 60000 }, { method: 'cash', amount: 100000 }], 100000, cash))
      .toEqual([{ method: 'qris', amount: 60000 }, { method: 'cash', amount: 40000 }])
    expect(lockedReplacementTenders([{ method: 'qris', amount: 100000 }], 100000, cash)).toEqual([{ method: 'qris', amount: 100000 }])
  })
})

describe('startsInSingleMethod', () => {
  it('is true only for the wrong-payment-method reason', () => {
    expect(startsInSingleMethod(draft({ reason: 'salah_metode_pembayaran' }))).toBe(true)
    expect(startsInSingleMethod(draft({ reason: 'salah_barang' }))).toBe(false)
  })
})

describe('lockedTendersProblem', () => {
  it('is null when the applied lines add up and carries the server text otherwise', () => {
    expect(lockedTendersProblem([{ method: 'qris', amount: 60000 }, { method: 'cash', amount: 40000 }], 100000)).toBeNull()
    expect(lockedTendersProblem([{ method: 'cash', amount: 150000 }], 1250000))
      .toBe('Jumlah pembayaran pengganti harus sama dengan yang diterima (Rp 1.250.000).')
  })
})

describe('heldOrderFromVoidedOrder', () => {
  type Item = Order['items'][number]
  const bundle = (role: 'large' | 'atomizer' | 'vial', productId: string): Item => ({
    id: `row-${role}`, productId, productName: role, variantSize: role === 'large' ? '120ml' : '2ml', price: 100, quantity: 1, subtotal: 100,
    isBundle: true, lineNo: 1, netAmount: 100, refundGroup: null, refundedQty: 0,
    bundleGroup: 1, bundleRole: role, bundleLine: 'EXTRAIT DE PARFUM', bundleSize: '120ml', bundleDiscount: 0, bundlePromotionId: 'bp1',
  })
  const plain = (over: Partial<Item>): Item => ({
    id: 'r', productId: 'p4', productName: 'D', variantSize: '30ml', price: 50, quantity: 2, subtotal: 100,
    isBundle: false, lineNo: 2, netAmount: 100, refundGroup: null, refundedQty: 0, ...over,
  })
  const order: Order = {
    id: 'ord1', orderNumber: 'BSD-1', outletId: 'o1', cashierId: 'c1', cashierName: 'C', customerId: 'cu1', customerName: 'Sari',
    salesmanId: 'sm1', salesmanName: 'Budi', notes: 'cat', subtotal: 1, discountAmount: 0, taxAmount: 0, total: 1,
    paymentMethod: 'cash', amountPaid: 1, change: 0, status: 'completed', createdAt: '2026-11-14T09:00:00Z',
    discountType: 'percentage', discountValue: 10, surchargeType: 'fixed', surchargeValue: 5000, discountCode: 'HEMAT',
    pointsRedeemed: 0,
    items: [
      bundle('large', 'p1'), bundle('atomizer', 'p2'), bundle('vial', 'p3'),
      plain({ refundGroup: 'bxgy:promo1:1' }),
      plain({ id: 'g', productId: 'p5', productName: 'R', variantSize: '5ml', price: 0, quantity: 2, subtotal: 0, netAmount: 0, refundGroup: 'bxgy:promo1:1' }),
    ],
  }

  it('keeps customer, code, promotion, gift and bundle groups from real read fields', () => {
    const h = heldOrderFromVoidedOrder(order, 1000)
    expect(h.v).toBe(1)
    expect(h.heldAt).toBe(1000)
    expect(h.customer).toMatchObject({ id: 'cu1', name: 'Sari' })
    expect(h.salesman).toEqual({ id: 'sm1', name: 'Budi' })
    expect(h.notes).toBe('cat')
    expect(h.codes).toEqual(['HEMAT'])
    expect(h.promotions.map((p) => p.id)).toEqual(['promo1'])
    expect(h.discount).toEqual({ value: 10, type: 'percentage' })
    expect(h.surcharge).toEqual({ value: 5000, type: 'fixed' })
    const pieces = h.lines.filter((l) => l.bundleGroup === 1)
    expect(pieces.map((l) => l.bundleRole)).toEqual(['large', 'atomizer', 'vial'])
    expect(pieces[0]).toMatchObject({ bundleLine: 'EXTRAIT DE PARFUM', bundleSize: '120ml', isBundle: true })
    // Server row fields are dropped, and so is the Rp0 gift line (it comes back through rewardPicks).
    expect(h.lines.some((l) => 'id' in l || 'lineNo' in l || 'netAmount' in l || 'refundGroup' in l)).toBe(false)
    expect(h.lines.map((l) => l.productId)).not.toContain('p5')
    expect(h.rewardPicks.promo1).toEqual([
      { productId: 'p5', productName: 'R', variantSize: '5ml', net: 0 },
      { productId: 'p5', productName: 'R', variantSize: '5ml', net: 0 },
    ])
    expect(h.loyaltyDropped).toBe(false)
    // The sale has a gift: picking the customer again would remove it, so that advice is left out.
    expect(h.restoreNotes).toEqual([
      'Kode Promo lain (jika ada) harus dipasang ulang di Promo & Diskon',
    ])
  })
  it('a spin:S:1 Rp0 line becomes rewardPicks[S] and re-installs S without loyaltyDropped', () => {
    const spinItems = [
      bundle('large', 'p1'), bundle('atomizer', 'p2'), bundle('vial', 'p3'),
      plain({ id: 'sp', productId: 'p5', productName: 'R', variantSize: '5ml', price: 0, quantity: 1, subtotal: 0, netAmount: 0, refundGroup: 'spin:S:1' }),
    ].map((it) => (it.bundleGroup != null ? { ...it, refundGroup: 'spin:S:1' } : it))
    const h = heldOrderFromVoidedOrder({ ...order, items: spinItems }, 1)
    expect(h.rewardPicks.S).toEqual([{ productId: 'p5', productName: 'R', variantSize: '5ml', net: 0 }])
    expect(h.promotions.map((p) => p.id)).toEqual(['S'])
    expect(h.loyaltyDropped).toBe(false)
    expect(h.lines.map((l) => l.productId)).not.toContain('p5')
  })
  it('drops a Rp0 line without a group as a loyalty reward', () => {
    const h = heldOrderFromVoidedOrder({ ...order, items: [plain({}), plain({ id: 'x', productId: 'p9', price: 0, subtotal: 0, netAmount: 0 })] }, 1)
    expect(h.lines.map((l) => l.productId)).toEqual(['p4'])
    expect(h.loyaltyDropped).toBe(true)
    expect(h.restoreNotes).toContain('Hadiah loyalti belum ada di keranjang: D 30ml ×2')
  })
  it('reuses redeemed points for the same customer instead of dropping them', () => {
    const h = heldOrderFromVoidedOrder({ ...order, pointsRedeemed: 50 }, 1)
    expect(h.loyaltyDropped).toBe(false)
    expect(h.reusePoints).toBe(50)
    expect(h.customer?.points).toBe(50)
    expect(h.restoreNotes?.[0]).toMatch(/Poin 50 dipakai lagi/)
    expect(heldOrderFromVoidedOrder(order, 1).reusePoints).toBeUndefined()
  })
  it('a sale without a customer cannot reuse points: they are flagged for re-picking', () => {
    const h = heldOrderFromVoidedOrder({ ...order, customerId: undefined, customerName: undefined, pointsRedeemed: 50 }, 1)
    expect(h.reusePoints).toBeUndefined()
    expect(h.loyaltyDropped).toBe(true)
  })
  it('the restore sets the points right after the customer, and picking another customer clears them', () => {
    const env = { products: [], promotions: [], discountCodes: [], ctx: { now: new Date(), outletId: 'o1', timezone: 'Asia/Jakarta' } } as never
    const plan = planHeldRestore(heldOrderFromVoidedOrder({ ...order, pointsRedeemed: 50 }, 1), env)
    expect(plan.result.pointsToRedeem).toBe(50)
    expect(plan.result.selectedCustomer?.points).toBe(50)
    const other = cashierReducer(plan.result, { type: 'SET_CUSTOMER', customer: { id: 'cu2', name: 'Lain', phone: '', points: 900, totalSpent: 0, visitCount: 0, createdAt: '' } })
    expect(other.pointsToRedeem).toBe(0)
  })
  it('same cart, same points: the after-points total equals the original payable, so the correction is 0', () => {
    // original: cart 100000 - 20000 points value = 80000 paid; the replacement quote after points is the same 80000.
    expect(replacementCorrection(draft({ originalTotal: 80000, amountsLocked: true }), 80000, 'adjust')).toEqual({ correctionTarget: 'original_total', correction: 0 })
  })
  it('is accepted by the held-restore planner', () => {
    const h = heldOrderFromVoidedOrder(order, 1)
    const plan = planHeldRestore(h, { products: [], promotions: [], discountCodes: [], ctx: { now: new Date(), outletId: 'o1', timezone: 'Asia/Jakarta' } } as never)
    expect(plan.actions[0]).toEqual({ type: 'CART_CLEAR' })
    expect(plan.notes.join()).not.toContain('Pilih ulang pelanggan')
  })
  it('a sale without a gift still advises picking the customer again', () => {
    const h = heldOrderFromVoidedOrder({ ...order, items: [plain({})] }, 1)
    expect(h.restoreNotes).toContain('Pilih ulang pelanggan agar segmen terbaru terpasang')
  })
})

describe('which discount entry is a code', () => {
  type Code = components['schemas']['DiscountCode']
  type Promotion = components['schemas']['Promotion']
  const entry = { label: 'HEMAT', kind: 'fixed', value: 1, amount: 1 }
  const code = (over: Partial<Code> = {}) => ({ code: 'HEMAT', ...over }) as Code
  const promotion = (over: Partial<Promotion> = {}) => ({ id: 'p1', ...over }) as Promotion
  const linked = { ...entry, promotionId: 'p1' }

  it('an entry with a code version is a code', () => {
    expect(isCodeDiscount({ ...linked, codeVersion: 2 }, undefined, [], [], false)).toBe(true)
  })
  it('an entry without a promotion and without a version is a code, known or not', () => {
    expect(isCodeDiscount(entry, 'LAIN', [], [], false)).toBe(true)
    expect(isCodeDiscount(entry, undefined, [], [], true)).toBe(true)
  })
  it('an order read without discountCode used no code', () => {
    expect(isCodeDiscount(entry, undefined, [code()], [], false)).toBe(false)
    expect(isCodeDiscount(linked, undefined, [code({ promotionId: 'p1' })], [promotion()], false)).toBe(false)
  })
  it('an entry with a promotion is a code only for a known code of it without a version, or a code-only promotion', () => {
    expect(isCodeDiscount(linked, 'HEMAT', [code({ promotionId: 'p1' })], [promotion()], false)).toBe(true)
    expect(isCodeDiscount(linked, 'HEMAT', [code({ promotionId: 'p1', version: 3 })], [promotion({ codeOnly: true })], false)).toBe(true)
    expect(isCodeDiscount(linked, 'HEMAT', [code({ promotionId: 'p1', version: 3 })], [promotion()], false)).toBe(false)
    expect(isCodeDiscount(linked, 'HEMAT', [code({ promotionId: 'other' })], [promotion()], false)).toBe(false)
    expect(isCodeDiscount(linked, 'HEMAT', [code()], [promotion()], false)).toBe(false)
  })
  it('the manual discount is neither: a promotion or a code may carry its name', () => {
    const manual = { ...entry, label: 'Diskon Manual' }
    expect(isManualDiscount(manual)).toBe(true)
    expect(isCodeDiscount(manual, 'HEMAT', [], [], false)).toBe(false)
    expect(isManualDiscount({ ...manual, promotionId: 'p1' })).toBe(false)
    expect(isManualDiscount({ ...manual, codeVersion: 1 })).toBe(false)
  })
  it('a returned use matches the name in any case and never goes below zero', () => {
    const codes = [code({ usageCount: 2 }), code({ code: 'NOL', usageCount: 0 })]
    expect(withReturnedCodeUses(codes, ['hemat', 'nol']).map((c) => c.usageCount)).toEqual([1, 0])
  })
})

describe('where a correction reads promotions from', () => {
  type Item = Order['items'][number]
  const item = (over: Partial<Item> = {}): Item => ({
    id: 'r', productId: 'a', productName: 'A', variantSize: 'S', price: 100, quantity: 1, subtotal: 100,
    isBundle: false, lineNo: 0, netAmount: 100, refundGroup: null, refundedQty: 0, ...over,
  })
  const gift = item({ id: 'g', productId: 'b', price: 40, subtotal: 40, rewardPromotionId: 'p1' } as Partial<Item>)
  const order = (items: Item[], over: Partial<Order> = {}) => ({ id: 'o', orderNumber: 'N', items, ...over }) as Order
  const entry = (over: Record<string, unknown> = {}) => ({ label: 'X', kind: 'bundle', value: 0, amount: 0, promotionId: 'p1', ...over })
  const bundleGiftOf = (items: Item[], over: Partial<Order> = {}, known: components['schemas']['Promotion'][] = []) =>
    Object.keys(heldOrderFromVoidedOrder(order(items, over), 1, known).bundleGifts ?? {})

  it('a bundle gift is known from the discount entry, the promotion, or the refund group', () => {
    expect(bundleGiftOf([gift], { discountBreakdown: [entry()] })).toEqual(['p1'])
    expect(bundleGiftOf([gift], {}, [{ id: 'p1', name: 'X', type: 'bundle' } as components['schemas']['Promotion']])).toEqual(['p1'])
    expect(bundleGiftOf([{ ...gift, refundGroup: 'bundle:p1:1' }])).toEqual(['p1'])
    expect(bundleGiftOf([gift])).toEqual([])
  })
  it('the group of a paid line names a promotion only when no discount entry names one', () => {
    const paid = item({ refundGroup: 'bxgy:p2:1' })
    const ids = (over: Partial<Order>) => heldOrderFromVoidedOrder(order([paid], over), 1).promotions.map((p) => p.id)
    expect(ids({})).toEqual(['p2'])
    expect(ids({ discountBreakdown: [entry()] })).toEqual(['p1'])
  })
  it('the group of a promotion on the same products adds no promotion and no gift', () => {
    const id = '00000000-0000-4000-8000-0000000000b1'
    const paid = item({ quantity: 2, subtotal: 200, refundGroup: `same:${id}:1` })
    const h = heldOrderFromVoidedOrder(order([paid]), 1, [{ id, name: 'X', type: 'bogo' } as components['schemas']['Promotion']])
    expect(h.lines.map((l) => [l.productId, l.quantity, l.price])).toEqual([['a', 2, 100]])
    expect(h.promotions).toEqual([])
    expect(h.rewardPicks).toEqual({})
    expect(h.bundleGifts).toBeUndefined()
  })
  it('asks to apply other codes again only when the entries carry no code version', () => {
    const notes = (codeVersion?: number) => (heldOrderFromVoidedOrder(order([item()], {
      discountCode: 'X', discountBreakdown: [entry({ promotionId: undefined, ...(codeVersion ? { codeVersion } : {}) })],
    }), 1).restoreNotes ?? []).join()
    expect(notes()).toContain('Kode Promo lain')
    expect(notes(2)).not.toContain('Kode Promo lain')
  })
})
