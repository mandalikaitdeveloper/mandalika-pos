import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import { EMPTY_SELECTION, buildRefundBasis, refundAmountFor, selectAll, toggleLine } from './refundSelection'
import { refundGroups, withSaleLineData, discountComponents, type SaleLineDataInput } from './saleLineData'

type CartItem = components['schemas']['CartItem']
type Promotion = components['schemas']['Promotion']
type Order = components['schemas']['Order']

const line = (productId: string, price: number, quantity = 1, extra: Partial<CartItem> = {}): CartItem =>
  ({ productId, productName: productId, variantSize: '', price, quantity, subtotal: price * quantity, ...extra }) as CartItem
const promo = (id: string, type: Promotion['type'], extra: Partial<Promotion> = {}): Promotion =>
  ({ id, name: id, type, value: 0, isActive: true, createdAt: '', ...extra }) as Promotion

const base = (over: Partial<SaleLineDataInput> = {}): SaleLineDataInput => ({
  cart: [], appliedPromotions: [], appliedPromoCodes: [], discountType: 'percentage', discountRunning: 0, total: 0, knownPromotions: [], ...over,
})
const nets = (r: CartItem[] | null) => r?.map((l) => l.netAmount)

describe('withSaleLineData (net per line, local sale)', () => {
  it('no discount: net = subtotal, sums to the total', () => {
    const cart = [line('a', 100000), line('b', 50000, 2)]
    const r = withSaleLineData(base({ cart, total: 200000 }))
    expect(nets(r)).toEqual([100000, 100000])
    expect(r!.map((l) => l.refundGroup)).toEqual([null, null])
  })

  it('tax spread over lines, last line settles the rounding', () => {
    const cart = [line('a', 100000), line('b', 50000)]
    expect(nets(withSaleLineData(base({ cart, total: 166500 })))).toEqual([111000, 55500])
  })

  it('a scoped promo only discounts its own product', () => {
    const cart = [line('a', 100000), line('b', 100000)]
    const p = promo('p1', 'fixed', { value: 20000, applicableProductIds: ['a'] })
    expect(nets(withSaleLineData(base({ cart, appliedPromotions: [p], total: 180000 })))).toEqual([80000, 100000])
  })

  it('a manual percentage discount spreads over every line', () => {
    const cart = [line('a', 60000), line('b', 40000)]
    expect(nets(withSaleLineData(base({ cart, discountRunning: 10, total: 90000 })))).toEqual([54000, 36000])
  })

  it('an unlinked code is a whole-cart discount', () => {
    const cart = [line('a', 60000), line('b', 40000)]
    const code = { code: 'HEMAT', type: 'fixed' as const, value: 10000 }
    expect(nets(withSaleLineData(base({ cart, appliedPromoCodes: [code], total: 90000 })))).toEqual([54000, 36000])
  })

  it('redeemed points (a lower total than the discounted lines) reduce the lines proportionally', () => {
    const cart = [line('a', 50000), line('b', 50000)]
    expect(nets(withSaleLineData(base({ cart, total: 90000 })))).toEqual([45000, 45000])
  })

  it('caps the cumulative components at the subtotal (the manual one is trimmed first)', () => {
    const cart = [line('a', 10000)]
    const p = promo('p1', 'fixed', { value: 8000 })
    const comps = discountComponents(base({ cart, appliedPromotions: [p], discountType: 'fixed', discountRunning: 5000 }))
    expect(comps.map((c) => c.amount)).toEqual([8000, 2000])
  })

  it('is null for a fractional total or a free sale that still has a positive total', () => {
    expect(withSaleLineData(base({ cart: [line('a', 1000)], total: 1000.5 }))).toBeNull()
    expect(withSaleLineData(base({ cart: [line('a', 0)], total: 500 }))).toBeNull()
  })

  it('keeps a Rp0 reward line at 0', () => {
    const cart = [line('a', 100000), line('r', 0, 1, { isReward: true, rewardConditionId: 'c1' })]
    expect(nets(withSaleLineData(base({ cart, total: 111000 })))).toEqual([111000, 0])
  })
})

describe('refundGroups (all-or-nothing promo groups)', () => {
  const bundle = promo('b1', 'bundle', { bundleConfig: { slots: [{ productKeys: ['a'], quantity: 1 }, { productKeys: ['b'], quantity: 1 }], bundlePrice: 150000 } })
  const bxgy = promo('x1', 'buy_x_get_y', { bxgyConfig: { buyQuantity: 1, getQuantity: 1, buyProductIds: ['a'], getProductIds: ['g'], getDiscountKind: 'percentage', getDiscountValue: 100 } })
  const byId = (...ps: Promotion[]) => (id: string) => ps.find((p) => p.id === id)

  it('puts a bundle reward line and its paid slot lines in one group; others stay free', () => {
    const cart = [line('a', 100000), line('b', 0, 1, { isReward: true, rewardPromotionId: 'b1' }), line('z', 5000)]
    expect(refundGroups(cart, byId(bundle))).toEqual(['bundle:b1:1', 'bundle:b1:1', null])
  })

  it('groups a separate-set BXGY reward with its buy lines', () => {
    const cart = [line('a', 100000), line('g', 0, 1, { isReward: true, rewardPromotionId: 'x1' }), line('z', 5000)]
    expect(refundGroups(cart, byId(bxgy))).toEqual(['bxgy:x1:1', 'bxgy:x1:1', null])
  })

  it('merges groups that share a paid line under the smallest key', () => {
    const cart = [
      line('a', 100000),
      line('b', 0, 1, { isReward: true, rewardPromotionId: 'b1' }),
      line('g', 0, 1, { isReward: true, rewardPromotionId: 'x1' }),
    ]
    expect(refundGroups(cart, byId(bundle, bxgy))).toEqual(['bundle:b1:1', 'bundle:b1:1', 'bundle:b1:1'])
  })

  it('a loyalty reward line has no group and a missing promotion config yields no group', () => {
    const cart = [line('a', 100000), line('r', 0, 1, { isReward: true, rewardConditionId: 'c1' }), line('b', 0, 1, { isReward: true, rewardPromotionId: 'gone' })]
    expect(refundGroups(cart, byId(bundle))).toEqual([null, null, null])
  })

  it('withSaleLineData carries the group onto the payload lines', () => {
    const cart = [line('a', 100000), line('b', 0, 1, { isReward: true, rewardPromotionId: 'b1' })]
    const r = withSaleLineData(base({ cart, appliedPromotions: [bundle], total: 111000 }))
    expect(r!.map((l) => l.refundGroup)).toEqual(['bundle:b1:1', 'bundle:b1:1'])
    expect(nets(r)).toEqual([111000, 0])
  })
})

// Mirrors of backend/internal/service/allocate_test.go TestAllocateFromPricingScenarios / TestDiscountComponentsTrackEngine:
// the same carts must give the same per-line nets on both sides.
describe('parity with the Go allocator scenarios', () => {
  const sized = (productId: string, variantSize: string, price: number, quantity: number): CartItem =>
    ({ productId, productName: productId, variantSize, price, quantity, subtotal: price * quantity }) as CartItem
  const three = [sized('a', '50ml', 100000, 1), sized('b', '50ml', 50000, 2), sized('c', '10ml', 80000, 1)]

  it('a scoped percentage promo hits only its product', () => {
    const p = promo('p', 'percentage', { value: 10, applicableProductIds: ['a'] })
    expect(nets(withSaleLineData(base({ cart: three, appliedPromotions: [p], total: 270000 })))).toEqual([90000, 100000, 80000])
  })

  it('a tiered promo spreads over every line', () => {
    const p = promo('t', 'tiered', { tieredConfig: { tiers: [{ minSubtotal: 200000, kind: 'percentage', value: 10 }] } })
    expect(nets(withSaleLineData(base({ cart: three, appliedPromotions: [p], total: 252000 })))).toEqual([90000, 90000, 72000])
  })

  it('BXGY same-set discounts the counted buy-set lines only', () => {
    const cart = [sized('a', '', 100000, 1), sized('b', '', 50000, 1), sized('z', '', 70000, 1)]
    const p = promo('x', 'buy_x_get_y', { bxgyConfig: { buyQuantity: 1, getQuantity: 1, buyProductIds: ['a', 'b'], getDiscountKind: 'percentage', getDiscountValue: 100 } })
    const r = withSaleLineData(base({ cart, appliedPromotions: [p], total: 170000 }))
    expect(r![2].netAmount).toBe(70000)
    expect(r!.reduce((s, l) => s + (l.netAmount ?? 0), 0)).toBe(170000)
  })

  it('a separate-set BXGY contributes no discount component (its saving is the reward line price)', () => {
    const p = promo('xs', 'buy_x_get_y', { bxgyConfig: { buyQuantity: 1, getQuantity: 1, buyProductIds: ['a'], getProductIds: ['b'], getDiscountKind: 'percentage', getDiscountValue: 100 } })
    expect(discountComponents(base({ cart: three, appliedPromotions: [p] }))).toEqual([])
  })

  it('a scoped BOGO discounts its cheapest unit across its product lines', () => {
    const p = promo('bg', 'bogo', { applicableProductIds: ['b'] })
    const comps = discountComponents(base({ cart: three, appliedPromotions: [p] }))
    expect(comps).toEqual([{ amount: 50000, eligible: [1] }])
  })

  it('manual plus promo is capped at the subtotal and the line stays at 0', () => {
    const cart = [sized('a', '', 10000, 1)]
    const p = promo('f', 'fixed', { value: 50000 })
    expect(nets(withSaleLineData(base({ cart, appliedPromotions: [p], discountType: 'fixed', discountRunning: 50000, total: 0 })))).toEqual([0])
  })

  it('component amounts sum to the engine discount (stacked, uncapped)', () => {
    const p1 = promo('p1', 'fixed', { value: 20000, applicableProductIds: ['a'] })
    const t = promo('t', 'tiered', { tieredConfig: { tiers: [{ minSubtotal: 100000, kind: 'percentage', value: 5 }] } })
    const cart = [sized('a', '50ml', 100000, 2), sized('b', '50ml', 60000, 1), sized('c', '10ml', 45000, 3)]
    const comps = discountComponents(base({ cart, appliedPromotions: [t, p1], discountType: 'percentage', discountRunning: 5 }))
    expect(comps.map((c) => c.amount)).toEqual([19750, 20000, 19750])
    expect(comps.map((c) => c.eligible)).toEqual([null, [0], null])
  })
})

describe('withSaleLineData never fails the sale', () => {
  it('returns null (whole-order refund only) instead of throwing on a malformed promotion config', () => {
    const bad = promo('b1', 'bundle', { bundleConfig: { slots: [{ quantity: 1 } as never], bundlePrice: 1 } })
    const cart = [line('a', 1000), line('b', 0, 1, { isReward: true, rewardPromotionId: 'b1' })]
    expect(() => withSaleLineData(base({ cart, appliedPromotions: [bad], total: 1000 }))).not.toThrow()
    expect(withSaleLineData(base({ cart, appliedPromotions: [bad], total: 1000 }))).toBeNull()
  })
})

describe('withSaleLineData reports instead of swallowing', () => {
  it('hands the error to onError and still returns null', () => {
    const bad = promo('b1', 'bundle', { bundleConfig: { slots: [{ quantity: 1 } as never], bundlePrice: 1 } })
    const cart = [line('a', 1000), line('b', 0, 1, { isReward: true, rewardPromotionId: 'b1' })]
    const seen: unknown[] = []
    expect(withSaleLineData(base({ cart, appliedPromotions: [bad], total: 1000, onError: (e) => seen.push(e) }))).toBeNull()
    expect(seen).toHaveLength(1)
  })
})

describe('refundGroups (a promotion on the same products)', () => {
  const B1 = '00000000-0000-4000-8000-0000000000b1'
  const B2 = '00000000-0000-4000-8000-0000000000b2'
  const G1 = '00000000-0000-4000-8000-0000000000c1'
  // The server tests use the same literal.
  const SAME = 'same:00000000-0000-4000-8000-0000000000b1:1'
  const bogo = promo(B1, 'bogo')
  const sameSet = (id: string, buyQuantity: number, getDiscountValue = 100, buyProductIds: string[] = []): Promotion =>
    promo(id, 'buy_x_get_y', { bxgyConfig: { buyQuantity, getQuantity: 1, buyProductIds, getProductIds: [], getDiscountKind: 'percentage', getDiscountValue } })
  const groupsOf = (cart: CartItem[], over: Partial<SaleLineDataInput> = {}) => {
    const total = cart.reduce((s, l) => s + l.subtotal, 0)
    return withSaleLineData(base({ cart, total, knownPromotions: over.appliedPromotions ?? [], ...over }))!.map((l) => l.refundGroup)
  }

  it('two bottles with buy one get one are one group, spelled as the server reads it', () => {
    expect(groupsOf([line('a', 100000, 2)], { appliedPromotions: [bogo] })).toEqual([SAME])
  })

  it('two scents go back together', () => {
    expect(groupsOf([line('a', 100000), line('b', 60000)], { appliedPromotions: [bogo] })).toEqual([SAME, SAME])
  })

  it('same-set buy one get one holds every counted unit, also more than the promotion needs', () => {
    expect(groupsOf([line('a', 100000, 3)], { appliedPromotions: [sameSet(B1, 1)] })).toEqual([SAME])
    expect(groupsOf([line('a', 100000, 4)], { appliedPromotions: [sameSet(B1, 1)] })).toEqual([SAME])
  })

  it('a third bottle at half price is a group too', () => {
    expect(groupsOf([line('a', 100000, 3)], { appliedPromotions: [sameSet(B1, 2, 50)] })).toEqual([SAME])
  })

  it('a promotion that came through a discount code has the key of the promotion itself', () => {
    const code = { code: 'DUA', type: 'percentage' as const, value: 0, promotion: { id: B1, type: 'bogo', value: 0, isBOGO: true } }
    expect(groupsOf([line('a', 100000, 2)], { appliedPromoCodes: [code] })).toEqual([SAME])
  })

  it('a promotion applied directly and through its own code takes the price off once', () => {
    const scoped = promo(B1, 'bogo', { applicableProductIds: ['a'] })
    const code = { code: 'DUA', type: 'percentage' as const, value: 0, promotion: { id: B1, type: 'bogo', value: 0, isBOGO: true, applicableProductIds: ['a'] } }
    const input = base({ cart: [line('a', 100000, 2), line('z', 50000)], appliedPromotions: [scoped], appliedPromoCodes: [code], total: 150000 })
    expect(discountComponents(input)).toEqual([{ amount: 100000, eligible: [0] }])
    const r = withSaleLineData(input)
    expect(nets(r)).toEqual([100000, 50000])
    expect(r!.map((l) => l.refundGroup)).toEqual([SAME, null])
  })

  it('without a product list five different products are one group', () => {
    const cart = ['a', 'b', 'c', 'd', 'e'].map((id, i) => line(id, 100000 + i * 10000))
    expect(groupsOf(cart, { appliedPromotions: [bogo] })).toEqual([SAME, SAME, SAME, SAME, SAME])
  })

  it('a line a product list leaves out stays free', () => {
    const cart = [line('a', 100000, 2), line('z', 5000)]
    expect(groupsOf(cart, { appliedPromotions: [promo(B1, 'bogo', { applicableProductIds: ['a'] })] })).toEqual([SAME, null])
    expect(groupsOf(cart, { appliedPromotions: [sameSet(B1, 1, 100, ['a'])] })).toEqual([SAME, null])
  })

  it('two such promotions that share a line give one key', () => {
    const cart = [line('a', 100000, 2), line('b', 100000, 2), line('z', 5000)]
    const applied = [sameSet(B2, 1, 100, ['a', 'b']), promo(B1, 'bogo', { applicableProductIds: ['a'] })]
    expect(groupsOf(cart, { appliedPromotions: applied })).toEqual([SAME, SAME, null])
  })

  it('gives no group when nothing was taken off, and none for a percentage discount', () => {
    expect(groupsOf([line('a', 100000)], { appliedPromotions: [bogo] })).toEqual([null])
    expect(groupsOf([line('a', 100000)], { appliedPromotions: [sameSet(B1, 1)] })).toEqual([null])
    expect(groupsOf([line('a', 100000, 2)], { appliedPromotions: [promo(B1, 'percentage', { value: 10 })] })).toEqual([null])
  })

  it('leaves a loyalty gift and bundle pieces out', () => {
    const cart = [line('a', 100000, 2), line('r', 0, 1, { isReward: true, rewardConditionId: 'c1' }), line('p', 50000, 1, { bundleGroup: 1 })]
    expect(groupsOf(cart, { appliedPromotions: [bogo] })).toEqual([SAME, null, 'set:1'])
  })

  it('a gift promotion on a shared line keeps its key for all the lines', () => {
    const gift = promo(G1, 'buy_x_get_y', { bxgyConfig: { buyQuantity: 1, getQuantity: 1, buyProductIds: ['a'], getProductIds: ['g'], getDiscountKind: 'percentage', getDiscountValue: 100 } })
    const cart = [line('a', 100000), line('c', 80000), line('g', 0, 1, { isReward: true, rewardPromotionId: G1 }), line('z', 5000)]
    const applied = [gift, promo(B1, 'bogo', { applicableProductIds: ['a', 'c'] })]
    const key = `bxgy:${G1}:1`
    expect(groupsOf(cart, { appliedPromotions: applied })).toEqual([key, key, key, null])
  })

  it('a promotion without an id makes no group', () => {
    expect(refundGroups([line('a', 100000, 2)], () => undefined, [promo('', 'bogo')])).toEqual([null])
  })

  it('a gift line does not join the two gift promotions whose buy sides it matches', () => {
    const gift = (id: string, buy: string, get: string): Promotion =>
      promo(id, 'buy_x_get_y', { bxgyConfig: { buyQuantity: 1, getQuantity: 1, buyProductIds: [buy, 'g'], getProductIds: [get], getDiscountKind: 'percentage', getDiscountValue: 100 } })
    const cart = [
      line('b', 100000),
      line('c', 100000),
      line('g', 0, 1, { isReward: true, rewardConditionId: 'c1' }),
      line('h', 0, 1, { isReward: true, rewardPromotionId: B2 }),
      line('k', 0, 1, { isReward: true, rewardPromotionId: G1 }),
    ]
    const x2 = `bxgy:${B2}:1`
    const x3 = `bxgy:${G1}:1`
    expect(groupsOf(cart, { appliedPromotions: [gift(B2, 'b', 'h'), gift(G1, 'c', 'k')] })).toEqual([x2, x3, null, x2, x3])
  })

  const kept = (productId: string) => ({ key: SAME, productId, variantSize: '' })
  const giftOnA = (): Promotion =>
    promo(G1, 'buy_x_get_y', { bxgyConfig: { buyQuantity: 1, getQuantity: 1, buyProductIds: ['a'], getProductIds: ['g'], getDiscountKind: 'percentage', getDiscountValue: 100 } })

  it('a kept group holds the paid lines of its product and size', () => {
    const cart = [
      line('a', 100000, 2), line('a', 60000, 1, { variantSize: 'XL' }), line('z', 5000),
      line('a', 0, 1, { isReward: true, rewardConditionId: 'c1' }), line('a', 50000, 1, { bundleGroup: 1 }),
    ]
    expect(groupsOf(cart, { keptGroups: [kept('a')] })).toEqual([SAME, null, null, null, 'set:1'])
  })

  it('a kept group with no line left is no group', () => {
    expect(groupsOf([line('z', 5000)], { keptGroups: [kept('a')] })).toEqual([null])
  })

  it('a kept group is left to the promotion that already gives its key', () => {
    const cart = [line('a', 100000, 2), line('z', 5000)]
    const applied = [promo(B1, 'bogo', { applicableProductIds: ['a'] })]
    expect(groupsOf(cart, { appliedPromotions: applied, keptGroups: [kept('z')] })).toEqual([SAME, null])
  })

  it('a key a promotion gives counts also when its lines went over to a gift group', () => {
    const cart = [line('a', 100000), line('c', 80000), line('g', 0, 1, { isReward: true, rewardPromotionId: G1 }), line('z', 5000)]
    const applied = [giftOnA(), promo(B1, 'bogo', { applicableProductIds: ['a', 'c'] })]
    const key = `bxgy:${G1}:1`
    expect(groupsOf(cart, { appliedPromotions: applied, keptGroups: [kept('z')] })).toEqual([key, key, key, null])
  })

  it('a kept group on a line of a gift group takes the key of the gift', () => {
    const cart = [line('a', 100000), line('c', 80000), line('g', 0, 1, { isReward: true, rewardPromotionId: G1 })]
    const key = `bxgy:${G1}:1`
    expect(groupsOf(cart, { appliedPromotions: [giftOnA()], keptGroups: [kept('a'), kept('c')] })).toEqual([key, key, key])
  })

  it('the group pays the sum of its shares and the later refunds add up to the order total', () => {
    // 2 x a with buy one get one, a loyalty gift and b: 250.000 - 100.000, tax, rounding and redeemed points.
    const total = 161500
    const items = withSaleLineData(base({
      cart: [line('a', 100000, 2), line('r', 0, 1, { isReward: true, rewardConditionId: 'c1' }), line('b', 50000)],
      appliedPromotions: [promo(B1, 'bogo', { applicableProductIds: ['a'] })], total,
    }))!
    expect(items.map((l) => l.refundGroup)).toEqual([SAME, null, null])
    expect(items.reduce((s, l) => s + (l.netAmount ?? 0), 0)).toBe(total)
    const order = { id: 'o1', total, items: items.map((l, lineNo) => ({ ...l, lineNo })) } as unknown as Order
    const first = buildRefundBasis(order)
    if (first.kind !== 'lines') throw new Error('expected a per-line basis')
    const pair = refundAmountFor(first, toggleLine(first.lines, EMPTY_SELECTION, 0))
    expect(pair.amount).toBe(items[0].netAmount)
    const rest = buildRefundBasis(order, { qtyByLine: new Map([[0, 2]]), amount: pair.amount })
    if (rest.kind !== 'lines') throw new Error('expected a per-line basis')
    expect(pair.amount + refundAmountFor(rest, selectAll(rest.lines)).amount).toBe(total)
  })
})
