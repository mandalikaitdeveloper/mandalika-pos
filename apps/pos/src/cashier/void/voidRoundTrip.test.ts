import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import { receiptEntryFromItem, type LocalReceipt, type OutboxItem } from '@mandalika/sync'
import { localReceiptOrder } from '../localReceipts'
import { buildRefundBasis, EMPTY_SELECTION, refundAmountFor, selectAll, toggleLine } from '../refundSelection'
import { buildBundleLines } from '../setBundles'
import { computePricing } from '../pricing'
import { planPromotionFulfillment, type FulfillmentChoice } from '../promotionFulfillment'
import { buildPromotionMetadata } from '../promotionMetadata'
import { decideApplyCode } from '../promoValidate'
import { resolveConfirmGuard } from '../confirmGuard'
import { buildReceiptQuote } from '../receiptQuote'
import { withSaleLineData } from '../saleLineData'
import { buildSaleOrderPayload } from '../salePayload'
import type { HeldRestoreEnv } from '../heldRestore'
import { CASHIER_INITIAL_STATE, cashierReducer, type CashierAction, type CashierState } from '../state/cashierReducer'
import { startVoidDraftActions, voidPayable } from './voidCheckout'
import { withReturnedCodeUses, type VoidDraft } from './voidReplacement'

type Order = components['schemas']['Order']
type Promotion = components['schemas']['Promotion']
type DiscountCode = components['schemas']['DiscountCode']
type Product = components['schemas']['Product']

// A sale is rung with the reducer, turned into the two shapes a correction can start from (the order read of the server,
// and the receipt kept on the tablet), and restored. The restored cart must be the sale that was rung.

const NOW = new Date('2026-06-13T07:30:00Z')
const ctx = { now: NOW, outletId: 'o1', timezone: 'Asia/Jakarta' }
const product = (id: string, sizes: Record<string, number>): Product =>
  ({ id, name: `P-${id}`, isActive: true, variants: Object.entries(sizes).map(([size, price]) => ({ size, price, stock: 50 })) }) as unknown as Product
const products = [
  product('a', { S: 100000 }), product('b', { S: 50000 }), product('c', { S: 120000 }), product('d', { S: 150000 }), product('e', { S: 180000 }),
  product('k', { '120ml': 300000, '10ml': 40000, '2ml': 15000 }),
]
const promo = (over: Record<string, unknown>): Promotion =>
  ({ id: 'p1', name: 'Hemat', type: 'fixed', value: 0, isActive: true, combinable: true, createdAt: '2026-01-01T00:00:00Z', version: 1, ...over }) as unknown as Promotion
const bxgy = (over: Record<string, unknown> = {}, cfg: Record<string, unknown> = {}) =>
  promo({ id: 'gift', name: 'Beli Dapat', type: 'buy_x_get_y', bxgyConfig: { buyQuantity: 1, getQuantity: 1, buyProductIds: ['a'], getProductIds: ['b'], getDiscountKind: 'percentage', getDiscountValue: 50, ...cfg }, ...over })
const bundle = (over: Record<string, unknown> = {}, cfg: Record<string, unknown> = {}) =>
  promo({ id: 'paket', name: 'Paket', type: 'bundle', bundleConfig: { slots: [{ productKeys: ['a'], quantity: 1 }, { productKeys: ['b'], quantity: 1 }], bundlePrice: 100000, ...cfg }, ...over })
const trio = (bundlePrice: number, keys: string[], quantity: number) => bundle({}, { slots: [{ productKeys: keys, quantity }], bundlePrice })
const spin = promo({ id: 'roda', name: 'Roda', type: 'spin_wheel', spinWheelConfig: { bundlesPerSpin: 1, prizes: [{ productId: 'b', variantSize: 'S' }] } })
const code = (over: Record<string, unknown> = {}): DiscountCode =>
  ({ id: 'dc', code: 'HEMAT', type: 'fixed', value: 5000, isActive: true, combinable: true, usageCount: 0, version: 3, createdAt: '', ...over }) as unknown as DiscountCode

const bundleCatalog = {
  lines: [], pieces: [],
  products: [{ productId: 'k', productName: 'P-k', missing: [], offers: [{ line: 'EXTRAIT', size: '120ml', price: 320000, largeVariantSize: '120ml', atomizerVariantSize: '10ml', vialVariantSize: '2ml' }] }],
} as unknown as HeldRestoreEnv['bundleCatalog']
const env = (promotions: Promotion[], discountCodes: DiscountCode[] = []): HeldRestoreEnv => ({ products, promotions, discountCodes, bundleCatalog, ctx })
const fold = (actions: CashierAction[], from: CashierState = CASHIER_INITIAL_STATE): CashierState => actions.reduce(cashierReducer, from)

const add = (id: string, quantity = 1, size = 'S'): CashierAction => {
  const price = products.find((p) => p.id === id)!.variants.find((v) => v.size === size)!.price
  return { type: 'CART_ADD_ITEM', item: { productId: id, productName: `P-${id}`, variantSize: size, price, quantity, subtotal: price * quantity } }
}
const apply = (promotion: Promotion): CashierAction => ({ type: 'APPLY_PROMOTION', promotion })
const pick = (id: string) => ({ productId: id, productName: `P-${id}`, variantSize: 'S', net: 0 })
const fulfil = (promotion: Promotion, choice?: FulfillmentChoice): CashierAction =>
  ({ type: 'APPLY_FULFILLMENT', owner: { kind: 'direct', promotion }, products, choice })
const picks = (promotion: Promotion, ...ids: string[]) => fulfil(promotion, { kind: 'bxgy', picks: ids.map(pick) })
const slotOf = (promotion: Promotion, ...ids: string[]) => fulfil(promotion, { kind: 'bundle', assignment: { 0: ids.map((id) => ({ productId: id, variantSize: 'S' })) } })
const typeCode = (name: string, promotions: Promotion[], codes: DiscountCode[]) => (s: CashierState): CashierAction => {
  const d = decideApplyCode(name, codes, { ...ctx, subtotal: s.cart.reduce((n, c) => n + c.subtotal, 0), hasCustomer: false }, promotions)
  if (!d.ok) throw new Error(d.reason)
  const owner = { kind: 'code' as const, code: d.code }
  return planPromotionFulfillment(s, owner, products).kind === 'ready'
    ? { type: 'APPLY_FULFILLMENT', owner, products }
    : { type: 'APPLY_PROMO_CODE', code: d.code, combinable: !!d.code.combinable }
}
const manual = (value: number): CashierAction[] => [{ type: 'SET_DISCOUNT_TYPE', discountType: 'fixed' }, { type: 'APPLY_DISCOUNT', value }]
const setBundle = buildBundleLines(
  { line: 'EXTRAIT', size: '120ml', price: 320000, largeVariantSize: '120ml', atomizerVariantSize: '10ml', vialVariantSize: '2ml' } as never,
  products.find((p) => p.id === 'k')!, products, 1,
).lines

type Step = CashierAction | ((s: CashierState) => CashierAction)
const ring = (steps: Step[]): CashierState => {
  const s = steps.reduce<CashierState>((st, step) => cashierReducer(st, typeof step === 'function' ? step(st) : step), CASHIER_INITIAL_STATE)
  return s
}

const SETTINGS = { taxEnabled: false, taxRate: 0, roundingEnabled: false, roundingType: 'none' } as never
const LOYALTY = { enabled: false, pointsPerThousand: 0, redemptionRate: 0 } as never
/** How the money of a sale is set up: a plain one by default. */
interface Money { settings: never; loyalty: never; points: number; bag: boolean }
const PLAIN: Money = { settings: SETTINGS, loyalty: LOYALTY, points: 0, bag: false }
const BAG = { productId: 'tas', productName: 'Tas', variantSize: '', price: 0, quantity: 1, subtotal: 0, isReward: true }

const price = (s: CashierState, money: Money = PLAIN) => computePricing({
  cart: s.cart, discountType: s.appliedDiscountType, surchargeType: s.appliedSurchargeType, discountRunning: s.discountRunning,
  surchargeRunning: s.surchargeRunning, appliedPromotions: s.appliedPromotions, appliedPromoCodes: s.appliedPromoCodes,
  settings: money.settings, loyalty: money.loyalty, hasCustomer: money.points > 0, pointsRedeemed: money.points, customerPoints: money.points,
})

/** The outbox payload of the rung sale, built by the same functions as the screen's confirm. */
function payloadOf(s: CashierState, promotions: Promotion[], money: Money = PLAIN): Record<string, unknown> {
  const derived = price(s, money)
  const { correction, payable } = voidPayable(s.voidDraft, s.voidCorrectionChoice, derived.total)
  const items = withSaleLineData({
    cart: s.cart, appliedPromotions: s.appliedPromotions, appliedPromoCodes: s.appliedPromoCodes, discountType: s.appliedDiscountType,
    discountRunning: s.discountRunning, total: payable, knownPromotions: promotions,
    keptGroups: correction < 0 ? s.voidDraft?.keptGroups : undefined,
  }) ?? s.cart
  const quote = buildReceiptQuote({ cart: money.bag ? [...s.cart, BAG] : s.cart, derived, tender: { amountPaid: payable, change: 0 }, refVersion: 1, correction })
  return {
    orderUuid: 'u1',
    ...buildSaleOrderPayload({
      orderNumber: 'BSD-1', items, plan: { ok: true, lines: [{ method: 'qris', amount: payable }], amountPaid: payable, change: 0, paymentMethod: 'qris', split: false },
      state: s, promotionMetadata: buildPromotionMetadata(s, derived), redeemedPoints: derived.redeemedPoints, shiftId: 's1', quote,
    }),
  }
}

/** As backend/internal/read/orders.go returns it: no isReward, the gift names its promotion. */
function serverOrder(s: CashierState, promotions: Promotion[]): Order {
  const p = payloadOf(s, promotions)
  const derived = price(s)
  return {
    id: 'ord1', orderNumber: 'BSD-1', status: 'completed', total: p.quotedTotal, discountAmount: derived.discountAmount, paymentMethod: 'qris',
    discountType: p.discountType, discountValue: p.discountValue, discountCode: p.discountCode, discountBreakdown: p.discountBreakdown,
    surchargeType: p.surchargeType, surchargeValue: p.surchargeValue,
    items: (p.items as components['schemas']['CartItem'][]).map((it, i) => {
      const { isReward, rewardPromotionId, ...line } = it
      return { ...line, id: `i${i}`, lineNo: i, refundedQty: 0, ...(isReward && rewardPromotionId ? { rewardPromotionId } : {}) }
    }),
  } as unknown as Order
}

/** The sale as "Struk di tablet ini" shows it, from the receipt the tablet archives. */
function localOrder(s: CashierState, promotions: Promotion[], money: Money = PLAIN): Order {
  const item = { type: 'order', idempotencyKey: 'd:u1', payload: payloadOf(s, promotions, money), clientCreatedAt: NOW.toISOString() } as unknown as OutboxItem
  const entry = receiptEntryFromItem(item)!
  return localReceiptOrder({ ...entry, state: 'synced' } as unknown as LocalReceipt)
}

const draft = (over: Partial<VoidDraft> = {}): VoidDraft => ({
  orderId: 'ord1', orderNumber: 'BSD-1', originalTotal: 0, originalTenders: [], reason: 'salah_barang', note: '',
  stockChoices: {}, shiftId: 's1', amountsLocked: false, kind: 'void_and_replace', ...over,
})

const SOURCES = ['Riwayat', 'Struk di tablet ini'] as const
type Source = (typeof SOURCES)[number]

function restore(original: CashierState, source: Source, e: HeldRestoreEnv, over: Partial<VoidDraft> = {}, edit: (o: Order) => Order = (o) => o) {
  const local = source === 'Struk di tablet ini'
  const order = edit(local ? localOrder(original, e.promotions) : serverOrder(original, e.promotions))
  const d = draft({ originalTotal: price(original).total, ...(local ? { sale: { orderUuid: 'u1' } as never } : {}), ...over })
  const started = startVoidDraftActions(order, d, e, { replacementUuid: 'new', shiftId: 's1', now: NOW.getTime() })
  return { ...started, state: fold(started.actions) }
}

const cartKeys = (s: CashierState) =>
  s.cart.map((c) => JSON.stringify([c.productId, c.variantSize, c.quantity, c.price, c.subtotal, !!c.isReward, c.rewardPromotionId ?? null, c.bundleGroup ?? null, c.bundleRole ?? null])).sort()
const sale = (s: CashierState) => ({
  cart: cartKeys(s),
  promotions: s.appliedPromotions.map((p) => p.id).sort(),
  codes: s.appliedPromoCodes.map((c) => c.code).sort(),
  spinAnswered: s.spinAnswered,
  auto: [...s.autoPromotionIds].sort(),
  total: price(s).total,
})

const bogo = promo({ id: 'bogo', name: 'Beli 1 Gratis 1', type: 'bogo' })
const sameSet = promo({ id: 'same', name: 'Beli 2 Gratis 1', type: 'buy_x_get_y', bxgyConfig: { buyQuantity: 2, getQuantity: 1, buyProductIds: ['a'], getDiscountKind: 'percentage', getDiscountValue: 100 } })
const tiered = (over: Record<string, unknown> = {}) => promo({ id: 'tier', name: 'Bertingkat', type: 'tiered', tieredConfig: { tiers: [{ minSubtotal: 100000, kind: 'percentage', value: 10 }] }, ...over })
const diskonBundle = promo({ id: 'dbundle', name: 'Diskon Bundle', type: 'bundle_discount', value: 20000, bundleDiscountConfig: { kind: 'fixed' } })
const twoOptions = bxgy({}, { getProductIds: ['b', 'c'] })
const freeGift = bxgy({}, { getDiscountValue: 100 })
const linked = code({ code: 'DAPAT', promotionId: 'gift' })
const flat = code()
const second = code({ id: 'dc2', code: 'LAGI', value: 2000 })
const pair = bundle()
const sharedGift = bxgy({}, { buyProductIds: ['c'] })
const sharedPair = bundle({}, { slots: [{ productKeys: ['a'], quantity: 1 }, { productKeys: ['c'], quantity: 1 }], bundlePrice: 150000 })
const cheapBundle = bundle({}, { bundlePrice: 130000 })
const threeOfFour = trio(350000, ['a', 'c', 'd', 'e'], 3)
const spare = trio(90000, ['b', 'a'], 2)

interface Case { name: string; promotions: Promotion[]; codes?: DiscountCode[]; steps: Step[] }
const sameName = promo({ id: 'hemat', name: 'HEMAT', type: 'fixed', value: 7000 })
const merdeka = (over: Record<string, unknown> = {}) => bxgy({ name: 'MERDEKA', ...over })
const merdekaCode = code({ code: 'MERDEKA', promotionId: 'gift', usageLimit: 5, usageCount: 5 })
const unversioned = code({ code: 'DAPAT', promotionId: 'gift', version: undefined })

const CASES: Case[] = [
  { name: 'a promotion and a code of one name, not linked', promotions: [sameName], codes: [flat], steps: [add('a', 2), apply(sameName), typeCode('HEMAT', [sameName], [flat])] },
  { name: 'a promotion named like its linked code, no code used', promotions: [merdeka()], codes: [merdekaCode], steps: [add('a'), picks(merdeka(), 'b')] },
  { name: 'a gift through a code cached without a version', promotions: [bxgy()], codes: [unversioned], steps: [add('a'), typeCode('DAPAT', [bxgy()], [unversioned])] },
  { name: 'two equal bundle bottles in one line', promotions: [pair], steps: [add('a', 2), add('b', 2), fulfil(pair)] },
  { name: 'a half-price gift with one option', promotions: [bxgy()], steps: [add('a'), picks(bxgy(), 'b')] },
  { name: 'a half-price gift with several options', promotions: [twoOptions], steps: [add('a'), picks(twoOptions, 'c')] },
  { name: 'fewer gifts than earned', promotions: [freeGift], steps: [add('a'), picks(freeGift, 'b'), add('a')] },
  { name: 'Paket Bundel with a free bottle', promotions: [pair], steps: [add('a'), add('b'), fulfil(pair)] },
  { name: 'Paket Bundel with a part-priced bottle', promotions: [cheapBundle], steps: [add('a'), add('b'), fulfil(cheapBundle)] },
  { name: 'three bottles, the cheap pair in the bundle', promotions: [spare], steps: [add('b', 2), add('a'), slotOf(spare, 'b', 'b')] },
  { name: 'three bottles, the dear pair in the bundle', promotions: [spare], steps: [add('b', 2), add('a'), slotOf(spare, 'b', 'a')] },
  { name: 'three of four bottles with a gap', promotions: [threeOfFour], steps: [add('a'), add('c'), add('d'), add('e'), slotOf(threeOfFour, 'a', 'c', 'e')] },
  // The dearer bottle stays paid and is the buy side of the gift too: both refund groups merge under one key.
  { name: 'a bundle and a half-price gift sharing a paid bottle', promotions: [sharedGift, sharedPair], steps: [add('a'), add('c'), picks(sharedGift, 'b'), fulfil(sharedPair)] },
  { name: 'buy one get one', promotions: [bogo], steps: [add('a', 2), apply(bogo)] },
  { name: 'buy two get one of the same product', promotions: [sameSet], steps: [add('a', 3), apply(sameSet)] },
  { name: 'a tiered discount', promotions: [tiered()], steps: [add('a', 2), apply(tiered())] },
  { name: 'Diskon Bundle', promotions: [diskonBundle], steps: [{ type: 'CART_ADD_SET_BUNDLE', lines: setBundle }, apply(diskonBundle)] },
  { name: 'a gift through a code', promotions: [bxgy({ codeOnly: true })], codes: [linked], steps: [add('a'), typeCode('DAPAT', [bxgy({ codeOnly: true })], [linked])] },
  { name: 'two codes and a manual discount', promotions: [], codes: [flat, second], steps: [add('a', 2), typeCode('HEMAT', [], [flat, second]), typeCode('LAGI', [], [flat, second]), ...manual(1000)] },
  { name: 'a spin with a prize', promotions: [spin], steps: [{ type: 'CART_ADD_SET_BUNDLE', lines: setBundle }, picks(spin, 'b')] },
  { name: 'a spin with Tanpa hadiah', promotions: [spin], steps: [{ type: 'CART_ADD_SET_BUNDLE', lines: setBundle }, picks(spin)] },
]

describe('a correction brings back the same sale', () => {
  for (const c of CASES) {
    for (const source of SOURCES) {
      it(`${c.name} (${source})`, () => {
        const original = ring(c.steps)
        const got = restore(original, source, env(c.promotions, c.codes))
        expect(sale(got.state)).toEqual(sale(original))
        expect(voidPayable(got.state.voidDraft, 'adjust', price(got.state).total).correction).toBe(0)
      })
    }
  }
})

describe('a corrected sale is shared out by the amount it ended at', () => {
  const onlyA = promo({ id: 'bogo', name: 'Beli 1 Gratis 1', type: 'bogo', applicableProductIds: ['a'] })
  const ended = promo({ id: 'bogo', name: 'Beli 1 Gratis 1', type: 'bogo', applicableProductIds: ['a'], isActive: false })
  const shares = (o: Order) => (o.items as { netAmount?: number }[]).map((i) => i.netAmount)
  const basisOf = (o: Order, qtyByLine?: ReadonlyMap<number, number>, amount?: number) => {
    const basis = buildRefundBasis(o, { qtyByLine, amount })
    if (basis.kind !== 'lines') throw new Error('no line shares')
    return basis
  }

  for (const source of SOURCES) {
    const replacement = (state: CashierState) => source === 'Riwayat' ? serverOrder(state, [ended]) : localOrder(state, [ended])

    it(`a replacement below the price of its cart (${source})`, () => {
      const original = ring([add('a', 2), add('b'), apply(onlyA)])
      expect(price(original).total).toBe(150000)
      const got = restore(original, source, env([ended]))
      expect(price(got.state).total).toBe(250000)

      const order = replacement(got.state)
      expect(order.total).toBe(150000)
      expect(shares(order)).toEqual([120000, 30000])
      const all = basisOf(order)
      expect(refundAmountFor(all, { 0: 2 }).amount).toBe(120000)
      expect(refundAmountFor(all, selectAll(all.lines)).amount).toBe(150000)
      // The rest, returned later, brings the refunds to exactly what was paid.
      const rest = basisOf(order, new Map([[0, 2]]), 120000)
      expect(refundAmountFor(rest, { 1: 1 }).amount).toBe(30000)
    })

    it(`a replacement above the price of its cart (${source})`, () => {
      const original = ring([add('a', 2)])
      const got = restore(original, source, env([]))
      const edited = fold([{ type: 'CART_SET_QTY', productId: 'a', variantSize: 'S', quantity: 1 }], got.state)
      expect(price(edited).total).toBe(100000)

      const order = replacement(edited)
      expect(order.total).toBe(200000)
      expect(shares(order)).toEqual([200000])
      const all = basisOf(order)
      expect(refundAmountFor(all, selectAll(all.lines)).amount).toBe(200000)
    })
  }
})

describe('a correction that keeps the price of the sale keeps its group', () => {
  const onlyA = promo({ id: 'bogo', name: 'Beli 1 Gratis 1', type: 'bogo', applicableProductIds: ['a'] })
  const ended = { ...onlyA, isActive: false } as Promotion
  const KEY = 'same:bogo:1'
  const groups = (o: Order) => (o.items as { refundGroup?: string | null }[]).map((i) => i.refundGroup ?? null)
  const original = ring([add('a', 2), add('b'), apply(onlyA)])
  const settle = (s: CashierState) => fold([{ type: 'SET_VOID_CORRECTION_CHOICE', choice: 'settle' }], s)

  for (const source of SOURCES) {
    const replacement = (state: CashierState, p: Promotion) => source === 'Riwayat' ? serverOrder(state, [p]) : localOrder(state, [p])

    it(`after the promotion ended the pair is still returned together (${source})`, () => {
      const got = restore(original, source, env([ended]))
      const order = replacement(got.state, ended)
      expect(groups(order)).toEqual([KEY, null])
      const basis = buildRefundBasis(order)
      if (basis.kind !== 'lines') throw new Error('no line shares')
      const pair = toggleLine(basis.lines, EMPTY_SELECTION, 0)
      expect(pair).toEqual({ 0: 2 })
      expect(refundAmountFor(basis, pair).amount).toBe(120000)
      expect(refundAmountFor(basis, selectAll(basis.lines)).amount).toBe(150000)
    })

    it(`a replacement at the normal price has no group (${source})`, () => {
      const got = restore(original, source, env([ended]))
      const order = replacement(settle(got.state), ended)
      expect(order.total).toBe(250000)
      expect(groups(order)).toEqual([null, null])
    })

    it(`"Buat pengganti" keeps the price and so the group, whatever the choice (${source})`, () => {
      const got = restore(original, source, env([ended]), { kind: 'create_replacement' })
      expect(groups(replacement(settle(got.state), ended))).toEqual([KEY, null])
    })

    it(`a promotion that still applies gives the group itself (${source})`, () => {
      const got = restore(original, source, env([onlyA]))
      expect(groups(replacement(got.state, onlyA))).toEqual([KEY, null])
    })

    it(`other products in the cart get no group (${source})`, () => {
      const got = restore(original, source, env([ended]))
      const swapped = fold([{ type: 'CART_SET_QTY', productId: 'a', variantSize: 'S', quantity: 0 }, add('c', 2)], got.state)
      expect(swapped.cart.map((c) => c.productId).sort()).toEqual(['b', 'c'])
      const order = replacement(swapped, ended)
      expect(order.total).toBe(150000)
      expect(groups(order)).toEqual([null, null])
    })
  }

  const onlyC = { ...onlyA, id: 'bogo2', applicableProductIds: ['c'] } as Promotion
  const ac = { ...onlyA, applicableProductIds: ['a', 'c'] } as Promotion
  const KEY2 = 'same:bogo2:1'
  const SEVERAL: { name: string; promotions: Promotion[]; steps: Step[]; keys: Record<string, string | null> }[] = [
    { name: 'two scents', promotions: [ac], steps: [add('a'), add('c'), add('b'), apply(ac)], keys: { a: KEY, c: KEY, b: null } },
    {
      name: 'five products under a promotion without a product list', promotions: [bogo],
      steps: [add('a'), add('b'), add('c'), add('d'), add('e'), apply(bogo)], keys: { a: KEY, b: KEY, c: KEY, d: KEY, e: KEY },
    },
    {
      name: 'two promotions on different products', promotions: [onlyA, onlyC],
      steps: [add('a', 2), add('c', 2), add('b'), apply(onlyA), apply(onlyC)], keys: { a: KEY, c: KEY2, b: null },
    },
  ]

  for (const c of SEVERAL) {
    for (const source of SOURCES) {
      it(`${c.name}: every line keeps its group after the promotion ended (${source})`, () => {
        const over = c.promotions.map((p) => ({ ...p, isActive: false }) as Promotion)
        const got = restore(ring(c.steps), source, env(over))
        const order = source === 'Riwayat' ? serverOrder(got.state, over) : localOrder(got.state, over)
        expect(Object.fromEntries(order.items.map((i, n) => [i.productId, groups(order)[n]]))).toEqual(c.keys)
      })
    }
  }

  it('only the groups of promotions on the same products are kept', () => {
    const gifted = ring([add('a'), picks(bxgy(), 'b')])
    const bundled = ring([add('a'), add('b'), fulfil(pair)])
    for (const [sold, p, key] of [[gifted, bxgy(), 'bxgy:gift:1'], [bundled, pair, 'bundle:paket:1']] as const) {
      expect(groups(serverOrder(sold, [p]))).toEqual([key, key])
      expect(restore(sold, 'Riwayat', env([p])).state.voidDraft?.keptGroups).toBeUndefined()
    }
  })

  it('a sale opened from "Struk di tablet ini" has its group, and its correction both bottles as paid lines', () => {
    const sold = ring([add('a', 2), apply(bogo)])
    expect(groups(localOrder(sold, [bogo]))).toEqual(['same:bogo:1'])
    const got = restore(sold, 'Struk di tablet ini', env([bogo]))
    expect(got.state.cart.map((c) => [c.productId, c.quantity, c.price, !!c.isReward])).toEqual([['a', 2, 100000, false]])
  })
})

describe('the shares of a sale add up to the total on its receipt', () => {
  const settings = (over: Record<string, unknown>) => ({ ...(SETTINGS as object), ...over }) as never
  const points = { enabled: true, pointsPerThousand: 1, redemptionRate: 0.7 } as never
  const charge = (kind: 'percentage' | 'fixed', value: number): CashierAction[] =>
    [{ type: 'SET_DISCOUNT_TYPE', discountType: kind }, { type: 'APPLY_SURCHARGE', value }]
  const VARIANTS: { name: string; money: Money; steps: CashierAction[] }[] = [
    { name: 'as rung', money: PLAIN, steps: [] },
    { name: 'tax and a fixed surcharge', money: { ...PLAIN, settings: settings({ taxEnabled: true, taxRate: 11 }) }, steps: charge('fixed', 1234) },
    { name: 'tax, a percentage surcharge and rounding to 1000', money: { ...PLAIN, settings: settings({ taxEnabled: true, taxRate: 11, roundingEnabled: true, roundingType: 'nearest_1000' }) }, steps: charge('percentage', 3) },
    { name: 'points, rounding to 500 and the giveaway bag', money: { settings: settings({ roundingEnabled: true, roundingType: 'nearest_500' }), loyalty: points, points: 4321, bag: true }, steps: [] },
    { name: 'points that cover the whole sale', money: { ...PLAIN, loyalty: points, points: 10_000_000 }, steps: [] },
    { name: 'a manual discount larger than what is left', money: PLAIN, steps: manual(10_000_000) },
    { name: 'a manual percentage discount', money: PLAIN, steps: [{ type: 'SET_DISCOUNT_TYPE', discountType: 'percentage' }, { type: 'APPLY_DISCOUNT', value: 7.5 }] },
  ]

  for (const v of VARIANTS) {
    it(v.name, () => {
      for (const c of CASES) {
        const s = fold(v.steps, ring(c.steps))
        const order = localOrder(s, c.promotions, v.money)
        const lines = (order.items as { netAmount?: number; isGiveaway?: boolean }[]).filter((i) => !i.isGiveaway)
        expect(order.total, c.name).toBe(price(s, v.money).total)
        if (v.name === 'a manual discount larger than what is left') expect(order.total, c.name).toBe(0)
        expect(lines.map((l) => typeof l.netAmount), c.name).toEqual(s.cart.map(() => 'number'))
        expect(lines.reduce((sum, l) => sum + (l.netAmount as number), 0), c.name).toBe(order.total)
        expect(buildRefundBasis(order).kind, c.name).toBe('lines')
      }
    })
  }
})

describe('code uses', () => {
  const limited = code({ usageLimit: 1, usageCount: 1 })
  const original = ring([add('a'), typeCode('HEMAT', [], [code()])])
  const guard = (state: CashierState, codes: DiscountCode[]) => resolveConfirmGuard({ state, discountCodes: codes, promotions: [], ctx: { ...ctx, hasCustomer: false } })

  for (const source of SOURCES) {
    it(`a corrected sale keeps its code of one use, at restore and at confirm (${source})`, () => {
      const got = restore(original, source, env([], [limited]))
      expect(got.state.appliedPromoCodes.map((c) => c.code)).toEqual(['HEMAT'])
      expect(guard(got.state, withReturnedCodeUses([limited], got.state.voidDraft?.returnedCodes)).drops).toEqual([])
    })
    it(`"Buat pengganti" gets no use back (${source})`, () => {
      const got = restore(original, source, env([], [limited]), { kind: 'create_replacement' })
      expect(got.state.voidDraft?.returnedCodes).toBeUndefined()
      expect(got.state.appliedPromoCodes).toEqual([])
      expect(got.notes.join()).toContain('Kode Promo HEMAT tidak berlaku lagi')
    })
  }
})

describe('automatic promotions', () => {
  const autoTier = tiered({ autoApply: true })

  for (const source of SOURCES) {
    it(`an automatic discount of the sale comes back as automatic (${source})`, () => {
      const original = ring([add('a', 2), { type: 'RECONCILE_AUTO_PROMOS', promotions: [autoTier], products, ctx }])
      expect(original.autoPromotionIds).toEqual(['tier'])
      const got = restore(original, source, env([autoTier]))
      expect(sale(got.state)).toEqual(sale(original))
    })
    it(`an automatic gift of the sale comes back (${source})`, () => {
      const autoGift = bxgy({ autoApply: true })
      const original = ring([add('a'), { type: 'RECONCILE_AUTO_PROMOS', promotions: [autoGift], products, ctx }])
      const got = restore(original, source, env([autoGift]))
      expect(cartKeys(got.state)).toEqual(cartKeys(original))
      expect(got.state.dismissedAutoPromotionIds).toEqual([])
    })
    it(`an automatic promotion the sale did not have stays out, without a new gift (${source})`, () => {
      const autoGift = bxgy({ autoApply: true })
      const original = ring([add('a'), { type: 'RECONCILE_AUTO_PROMOS', promotions: [autoGift], products, ctx }, { type: 'REMOVE_PROMOTION', id: 'gift' }])
      expect(original.cart).toHaveLength(1)
      const got = restore(original, source, env([autoGift, autoTier]))
      expect(cartKeys(got.state)).toEqual(cartKeys(original))
      expect(got.state.appliedPromotions).toEqual([])
      expect([...got.state.dismissedAutoPromotionIds].sort()).toEqual(['gift', 'tier'])
    })
    it(`an automatic promotion outside its hours is named (${source})`, () => {
      const original = ring([add('a', 2), { type: 'RECONCILE_AUTO_PROMOS', promotions: [autoTier], products, ctx }])
      const got = restore(original, source, env([tiered({ autoApply: true, activeFromHour: '01:00', activeToHour: '02:00' })]))
      expect(got.state.appliedPromotions).toEqual([])
      expect(got.notes).toContain('Promo Bertingkat tidak berlaku lagi')
    })
  }
})

describe('what cannot come back is named', () => {
  const autoGift = bxgy({ autoApply: true })
  const two = ring([add('a', 2), picks(freeGift, 'b', 'b')])

  for (const source of SOURCES) {
    it(`a promotion switched off: no gift, the note names the bottle (${source})`, () => {
      const original = ring([add('a'), picks(bxgy(), 'b')])
      const got = restore(original, source, env([bxgy({ isActive: false })]))
      expect(got.state.cart.some((c) => c.isReward)).toBe(false)
      expect(got.notes).toContain('Hadiah belum ada di keranjang: P-b S ×1')
    })
    it(`a Paket Bundel switched off leaves its bottle at the normal price and says so (${source})`, () => {
      const original = ring([add('a'), add('b'), fulfil(pair)])
      const got = restore(original, source, env([bundle({ isActive: false })]))
      expect(got.state.cart.filter((c) => c.productId === 'b').map((c) => [c.quantity, c.price, !!c.isReward])).toEqual([[1, 50000, false]])
      expect(got.notes).toContain('Harga bundling tidak terpasang, harga biasa: P-b S ×1')
      expect(got.notes.join()).not.toContain('belum ada di keranjang')
    })
    it(`more gifts than the promotion gives now: all are named (${source})`, () => {
      const got = restore(two, source, env([bxgy({}, { getDiscountValue: 100, buyQuantity: 2 })]))
      expect(got.notes).toContain('Hadiah belum ada di keranjang: P-b S ×2')
    })
    it(`an automatic gift promotion gives one of two back and names the other (${source})`, () => {
      const got = restore(two, source, env([bxgy({ autoApply: true }, { getDiscountValue: 100, buyQuantity: 2 })]))
      expect(got.state.cart.filter((c) => c.isReward).map((c) => c.quantity)).toEqual([1])
      expect(got.notes).toContain('Hadiah belum ada di keranjang: P-b S ×1')
    })
    it(`a code-only promotion whose code is gone is not installed directly (${source})`, () => {
      const only = bxgy({ codeOnly: true })
      const original = ring([add('a'), typeCode('DAPAT', [only], [linked])])
      const got = restore(original, source, env([only], []))
      expect(got.state.appliedPromotions).toEqual([])
      expect(got.state.cart.some((c) => c.isReward)).toBe(false)
      expect(got.notes).toContain('Hadiah belum ada di keranjang: P-b S ×1')
    })
    it(`a bundle whose price changed comes back with a note (${source})`, () => {
      const original = ring([add('a'), add('b'), fulfil(cheapBundle)])
      const got = restore(original, source, env([bundle({}, { bundlePrice: 140000 })]))
      expect(got.state.cart.find((c) => c.isReward)).toMatchObject({ productId: 'b', price: 40000 })
      expect(got.notes).toContain('Promo Paket: harga bundling berbeda dari transaksi asal')
    })
  }
  it('a sale that lists no discount still counts the promotions of its gift lines as its own', () => {
    const got = restore(two, 'Riwayat', env([bxgy({ autoApply: true }, { getDiscountValue: 100, buyQuantity: 2 })]), {}, (o) => ({ ...o, discountBreakdown: null as never, discountAmount: 0 }))
    expect(got.state.cart.filter((c) => c.isReward).map((c) => c.quantity)).toEqual([1])
  })
  it('an automatic promotion with several options does not repeat the note of another', () => {
    const got = restore(two, 'Riwayat', env([autoGift]))
    expect(got.notes.filter((n) => n.startsWith('Hadiah belum ada'))).toEqual([])
  })
})

describe('notes about the customer', () => {
  const original = ring([add('a'), picks(bxgy(), 'b')])
  const withCustomer = (o: Order): Order => ({ ...o, customerId: 'cu1', customerName: 'Sari' })

  it('a Riwayat sale with a gift does not ask to pick the customer again', () => {
    const got = restore(original, 'Riwayat', env([bxgy()]), {}, withCustomer)
    expect(got.notes.join()).not.toContain('pelanggan')
    expect(got.state.selectedCustomer?.id).toBe('cu1')
  })
  it('a Riwayat sale with a gift and points says only that the points are used again', () => {
    const got = restore(original, 'Riwayat', env([bxgy()]), {}, (o) => ({ ...withCustomer(o), pointsRedeemed: 7 }))
    expect(got.notes).toContain('Poin 7 dipakai lagi')
  })
  it('a receipt of this tablet with a gift says to pick the customer first', () => {
    const got = restore(original, 'Struk di tablet ini', env([bxgy()]))
    expect(got.notes.filter((n) => n.includes('pelanggan'))).toEqual(['Jika transaksi asal memakai pelanggan, pilih pelanggan dulu: hadiah harus dipilih ulang sesudahnya'])
  })
  it('a receipt of this tablet without a gift has no such note', () => {
    const got = restore(ring([add('a')]), 'Struk di tablet ini', env([]))
    expect(got.notes).toEqual([])
  })
})

describe('older data', () => {
  const original = ring([add('a'), picks(bxgy(), 'b')])

  it('a gift line that names no promotion is recognised by its group', () => {
    const got = restore(original, 'Riwayat', env([bxgy()]), {}, (o) => ({ ...o, items: o.items.map((it) => ({ ...it, rewardPromotionId: undefined, price: it.productId === 'b' ? 0 : it.price })) }))
    expect(cartKeys(got.state)).toEqual(cartKeys(original))
  })
  it('a receipt archived without the new fields restores the gift from its group', () => {
    const got = restore(original, 'Struk di tablet ini', env([bxgy()]), {}, (o) => ({ ...o, discountBreakdown: undefined, items: o.items.map((it) => ({ ...it, rewardPromotionId: undefined })) }))
    expect(cartKeys(got.state)).toEqual(cartKeys(original))
  })
  it('a part-priced gift with no promotion and no group is named, not rung at full price', () => {
    const got = restore(original, 'Struk di tablet ini', env([]), {}, (o) => ({ ...o, discountBreakdown: undefined, items: o.items.map((it) => ({ ...it, rewardPromotionId: undefined, refundGroup: null })) }))
    expect(got.state.cart.map((c) => c.productId)).toEqual(['a'])
    expect(got.notes).toContain('Hadiah belum ada di keranjang: P-b S ×1')
    expect(got.notes.join()).not.toContain('loyalti')
  })
  it('the list price of a marked sale does not enter the cart', () => {
    const got = restore(original, 'Riwayat', env([bxgy()]), {}, (o) => ({ ...o, items: o.items.map((it) => ({ ...it, listPrice: 999 })) }))
    expect(got.state.cart.some((c) => 'listPrice' in c)).toBe(false)
  })
})

describe('a code is never taken for a promotion of the same name', () => {
  for (const source of SOURCES) {
    it(`a correction of a sale without a code takes no code use (${source})`, () => {
      const original = ring([add('a'), picks(merdeka(), 'b')])
      const got = restore(original, source, env([merdeka()], [merdekaCode]))
      expect(got.state.voidDraft?.returnedCodes).toBeUndefined()
    })
    // An automatic gift promotion is installed directly, so only the automatic mark differs from the sale.
    it(`an automatic promotion named like its linked code comes back as a promotion (${source})`, () => {
      const auto = merdeka({ autoApply: true })
      const original = ring([add('a'), { type: 'RECONCILE_AUTO_PROMOS', promotions: [auto], products, ctx }])
      const got = restore(original, source, env([auto], [merdekaCode]))
      expect(sale(got.state)).toEqual({ ...sale(original), auto: [] })
    })
  }
})

describe('codes and promotions that are lost on the way are named', () => {
  for (const source of SOURCES) {
    it(`a code taken off by one that no longer combines (${source})`, () => {
      const original = ring([add('a', 2), typeCode('HEMAT', [], [flat, second]), typeCode('LAGI', [], [flat, second])])
      const got = restore(original, source, env([], [flat, code({ id: 'dc2', code: 'LAGI', value: 2000, combinable: false })]))
      expect(got.state.appliedPromoCodes.map((c) => c.code)).toEqual(['LAGI'])
      expect(got.notes).toContain('Kode Promo HEMAT tidak berlaku lagi')
      expect(got.notes.filter((n) => n.includes('LAGI'))).toEqual([])
    })
    it(`a promotion whose name starts another promotion's name (${source})`, () => {
      const short = tiered({ autoApply: true, name: 'Hemat' })
      const long = tiered({ id: 'tier2', autoApply: true, name: 'Hemat Lagi' })
      const original = ring([add('a', 2), { type: 'RECONCILE_AUTO_PROMOS', promotions: [short, long], products, ctx }])
      expect(original.autoPromotionIds).toHaveLength(2)
      const got = restore(original, source, env([
        tiered({ autoApply: true, name: 'Hemat', activeFromHour: '01:00', activeToHour: '02:00' }),
        tiered({ id: 'tier2', autoApply: true, name: 'Hemat Lagi', isActive: false }),
      ]))
      expect([...got.notes].sort()).toEqual(['Promo Hemat Lagi tidak tersedia lagi', 'Promo Hemat tidak berlaku lagi'])
    })
    it(`a bundle that now makes another bottle cheaper is applied and says the price differs (${source})`, () => {
      const original = ring([add('a'), add('b'), fulfil(cheapBundle)])
      const got = restore(original, source, { ...env([cheapBundle]), products: [product('a', { S: 90000 }), product('b', { S: 120000 }), ...products.slice(2)] })
      expect(got.state.cart.find((c) => c.isReward)?.productId).toBe('a')
      expect(got.notes).toContain('Promo Paket: harga bundling berbeda dari transaksi asal')
      expect(got.notes.join()).not.toContain('tidak terpasang')
    })
    it(`two equal bundle bottles of a promotion switched off are both counted (${source})`, () => {
      const original = ring([add('a', 2), add('b', 2), fulfil(pair)])
      const got = restore(original, source, env([bundle({ isActive: false })]))
      expect(got.notes).toContain('Harga bundling tidak terpasang, harga biasa: P-b S \u00d72')
    })
    it(`a bundle bottle whose size is no longer sold is named once (${source})`, () => {
      const original = ring([add('a'), add('b'), fulfil(pair)])
      const got = restore(original, source, { ...env([pair]), products: products.filter((p) => p.id !== 'b') })
      expect(got.notes.join()).toContain('Tidak bisa dipulihkan: P-b')
      expect(got.notes.join()).not.toContain('Harga bundling')
    })
  }
  for (const source of SOURCES) {
    it(`a bundle that now makes fewer bottles cheaper stays applied and says the price differs (${source})`, () => {
      const trioBundle = bundle({}, { slots: ['a', 'b', 'c'].map((id) => ({ productKeys: [id], quantity: 1 })), bundlePrice: 240000 })
      const priced = (c: number) => [product('a', { S: 50000 }), product('b', { S: 60000 }), product('c', { S: c }), ...products.slice(3)]
      const at = (id: string, unit: number): CashierAction => ({ type: 'CART_ADD_ITEM', item: { productId: id, productName: `P-${id}`, variantSize: 'S', price: unit, quantity: 1, subtotal: unit } })
      const original = ring([at('a', 50000), at('b', 60000), at('c', 200000), { type: 'APPLY_FULFILLMENT', owner: { kind: 'direct', promotion: trioBundle }, products: priced(200000) }])
      expect(original.cart.filter((l) => l.isReward).map((l) => l.productId)).toEqual(['a', 'b'])
      const got = restore(original, source, { ...env([trioBundle]), products: priced(180000) })
      expect(got.state.cart.filter((l) => l.isReward).map((l) => l.productId)).toEqual(['a'])
      expect(got.notes).toContain('Promo Paket: harga bundling berbeda dari transaksi asal')
      expect(got.notes.join()).not.toContain('tidak terpasang')
    })
  }
  it('a gift bottle is not taken for a bought one when the bundle choice is worked out', () => {
    const extra = bxgy({}, { buyProductIds: ['c'] })
    const original = ring([add('c'), add('b', 2), add('a'), picks(extra, 'b'), slotOf(spare, 'b', 'a')])
    const got = restore(original, 'Riwayat', env([extra, spare]))
    expect(sale(got.state)).toEqual(sale(original))
  })
  it('a code that is not sent twice is not reported: its promotion is applied', () => {
    const only = [bxgy()]
    const original = ring([add('a'), typeCode('DAPAT', only, [linked])])
    const got = restore(original, 'Riwayat', env(only, [linked]), {}, (o) => ({ ...o, discountBreakdown: undefined }))
    expect(got.state.cart.some((c) => c.isReward)).toBe(true)
    expect(got.notes.join()).not.toContain('DAPAT')
  })
  it('a code-only promotion is not installed from a sale that lists no discounts', () => {
    const only = bxgy({ codeOnly: true })
    const original = ring([add('a'), typeCode('DAPAT', [only], [linked])])
    const got = restore(original, 'Riwayat', env([only], []), {}, (o) => ({ ...o, discountBreakdown: undefined, discountCode: undefined }))
    expect(got.state.appliedPromotions).toEqual([])
    expect(got.notes).toContain('Hadiah belum ada di keranjang: P-b S \u00d71')
  })
})

describe('a surcharge and a receipt of this tablet', () => {
  const original = ring([add('a'), { type: 'SET_DISCOUNT_TYPE', discountType: 'fixed' }, { type: 'APPLY_SURCHARGE', value: 10000 }])

  it('the server order brings the surcharge back', () => {
    const got = restore(original, 'Riwayat', env([]))
    expect(price(got.state).total).toBe(110000)
    expect(got.notes).toEqual([])
  })
  // A receipt names the points by their value; older ones have no points figure at all.
  it('a receipt of a sale that redeemed points says they are not used again', () => {
    const payload = payloadOf(ring([add('a')]), [])
    const snapshot = { ...(payload.receiptSnapshot as Record<string, unknown>), v: 1, redeemAmount: 5000, redeemedPoints: undefined }
    const item = { type: 'order', idempotencyKey: 'd:u1', payload: { ...payload, receiptSnapshot: snapshot }, clientCreatedAt: NOW.toISOString() } as unknown as OutboxItem
    const order = localReceiptOrder({ ...receiptEntryFromItem(item)!, state: 'synced' } as unknown as LocalReceipt)
    const got = startVoidDraftActions(order, draft({ sale: { orderUuid: 'u1' } as never }), env([]), { replacementUuid: 'new', shiftId: 's1', now: NOW.getTime() })
    expect(got.notes).toContain('Poin dan Hadiah loyalti perlu dipilih ulang')
  })
  it('a receipt says the surcharge is not entered', () => {
    const got = restore(original, 'Struk di tablet ini', env([]))
    expect(price(got.state).total).toBe(100000)
    expect(got.notes).toContain('Biaya tambahan transaksi asal belum terpasang')
  })
})

describe('automatic promotions the sale did not have', () => {
  const big = tiered({ autoApply: true, combinable: false, name: 'Besar' })
  const small = promo({ id: 'small', name: 'Kecil', type: 'fixed', value: 1000, autoApply: true, combinable: false })
  const plain = ring([add('a', 2)])
  const dismissed = (edit: (o: Order) => Order, from = plain) =>
    [...restore(from, 'Riwayat', env([big, small]), {}, edit).state.dismissedAutoPromotionIds].sort()

  it('are all kept out, also the one that only shows after the first', () => {
    expect(dismissed((o) => o)).toEqual(['small', 'tier'])
  })
  it('are left to the tablet when an older sale does not say what it had', () => {
    expect(dismissed((o) => ({ ...o, discountBreakdown: null as never, discountAmount: 5000 }))).toEqual([])
    expect(dismissed((o) => ({ ...o, discountBreakdown: undefined }))).toEqual([])
    expect(dismissed((o) => ({ ...o, discountBreakdown: [{ label: 'Lama', kind: 'fixed', value: 1, amount: 1 }], discountCode: undefined }))).toEqual([])
  })
})
