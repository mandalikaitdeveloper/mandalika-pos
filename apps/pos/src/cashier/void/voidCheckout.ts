import type { components } from '@mandalika/api'
import type { VoidSlipData } from '@mandalika/printer'
import type { CashFlagMethod, Shift } from '@mandalika/types'
import type { HeldOrder } from '../heldOrders'
import { planHeldRestore, type HeldRestoreEnv, type HeldRestorePlan } from '../heldRestore'
import { isSeparateSetBxgy } from '../promoEligibility'
import type { CashierAction } from '../state/cashierReducer'
import { SPLIT_METHOD_ID, type SalePlan, type TenderLine } from '../tenderSplit'
import {
  giftNames, heldOrderFromVoidedOrder, isCodeDiscount, isLocked, isManualDiscount, lockedReplacementTenders, lockedTendersProblem,
  replacementCorrection, unique, withReturnedCodeUses, type VoidDraft,
} from './voidReplacement'
import { buildVoidPayload, voidAvailability, VOID_REASONS, type VoidAvailabilityInput } from './voidRules'

type Order = components['schemas']['Order']
type Promotion = components['schemas']['Promotion']
type OkPlan = Extract<SalePlan, { ok: true }>

// The commit side of a void replacement cart (Void phase 3). Pure except `commitVoidDraftSale`, which only calls the
// engine it is given. The invariant: nothing is voided until ONE `void` outbox item is durably queued; abandoning the
// cart, a restart or a shift close before that leaves the original sale untouched.

/** Toast when a draft is dropped because the void can no longer be made. */
export const voidDroppedMessage = (orderNumber: string): string => `Pembatalan tidak jadi: transaksi #${orderNumber} tetap tercatat.`

export interface VoidStartContext {
  /** Fresh uuid of the replacement sale: also the key of the `void` item, so a retry is the same item. */
  replacementUuid: string
  /** The open shift's id now (null with no shift). Confirm refuses once the open shift is another one. */
  shiftId: string | null
  now?: number
}

/** An automatic promotion that only lowers the price: the reconcile brings it back by itself, so a later change of the
 *  cart may still pick a better one. Promotions that give goods are installed directly. */
const isAutoDiscount = (p: Promotion): boolean =>
  p.isActive && p.autoApply === true && !p.codeOnly && p.type !== 'bundle' && p.type !== 'spin_wheel' && !isSeparateSetBxgy(p)

/** The promotions the sale had (those of its codes and gift lines included), or null when the sale does not say. */
function salePromotionIds(order: Order, held: HeldOrder, env: HeldRestoreEnv, fromReceipt: boolean): Set<string> | null {
  const entries = order.discountBreakdown
  const known = entries
    ? entries.every((d) => d.promotionId || isManualDiscount(d) || isCodeDiscount(d, order.discountCode, env.discountCodes, env.promotions, fromReceipt))
    : entries === null && !order.discountCode && order.discountAmount === 0
  if (!known) return null
  return new Set([
    ...(entries ?? []).flatMap((d) => (d.promotionId ? [d.promotionId] : [])),
    ...Object.keys(held.rewardPicks),
    ...Object.keys(held.bundleGifts ?? {}),
  ])
}

/** The held restore of the sale. An automatic promotion the sale did not have is put on the dismissed list. */
function planSameSale(held: HeldOrder, saleIds: Set<string> | null, env: HeldRestoreEnv): HeldRestorePlan {
  let next = held
  let plan = planHeldRestore(next, env)
  for (let i = 0; saleIds && i < env.promotions.length; i++) {
    const extra = plan.result.autoPromotionIds.filter((id) => !saleIds.has(id))
    if (extra.length === 0) break
    next = { ...next, dismissedAutoPromotionIds: [...(next.dismissedAutoPromotionIds ?? []), ...extra] }
    plan = planHeldRestore(next, env)
  }
  return plan
}

/** Whether a note of the restore already speaks about this promotion or code (`who` is "Promo X" or "Kode Promo X"). The
 *  whole wording is compared: one name may be the start of another. */
const isNamed = (notes: readonly string[], who: string): boolean => {
  const w = who.toUpperCase()
  return notes.map((n) => n.toUpperCase()).some((n) =>
    n === `${w} TIDAK TERSEDIA LAGI` || n.startsWith(`${w} TIDAK BERLAKU LAGI (`) || n.startsWith(`${w}: `))
}

/** What the restored sale lacks: gifts by bottle, and promotions and codes no other note names. A bundle's gift bottle
 *  is in the cart as a paid line: its note says the bundle price is missing, or, with the bundle applied, that the price
 *  differs. */
function missingNotes(order: Order, held: HeldOrder, plan: HeldRestorePlan, env: HeldRestoreEnv): string[] {
  const key = (promoId: string, productId: string, size: string) => JSON.stringify([promoId, productId, size])
  const given = new Map<string, number>()
  for (const c of plan.result.cart) {
    if (!c.isReward || !c.rewardPromotionId) continue
    const k = key(c.rewardPromotionId, c.productId, c.variantSize)
    given.set(k, (given.get(k) ?? 0) + c.quantity)
  }
  const short = (wanted: { id: string; productId: string; productName: string; variantSize: string; quantity: number }[]) =>
    wanted.flatMap((w) => {
      const k = key(w.id, w.productId, w.variantSize)
      const have = Math.min(given.get(k) ?? 0, w.quantity)
      given.set(k, (given.get(k) ?? 0) - have)
      return w.quantity > have ? [{ ...w, quantity: w.quantity - have }] : []
    })
  const missing = short(Object.entries(held.rewardPicks).flatMap(([id, picks]) => picks.map((p) => ({ ...p, id, quantity: 1 }))))
  const applied = new Set([
    ...plan.result.appliedPromotions.map((p) => p.id),
    ...plan.result.appliedPromoCodes.flatMap((c) => (c.promotion ? [c.promotion.id] : [])),
  ])
  const wanted = short(Object.entries(held.bundleGifts ?? {}).flatMap(([id, gifts]) => gifts.map((g) => ({ ...g, id }))))
  // An applied bundle now makes other or fewer bottles cheaper: telling the cashier to apply it would switch it off.
  const otherBottle = unique(wanted.map((g) => g.id).filter((id) => applied.has(id))).map((id) => {
    const code = plan.result.appliedPromoCodes.find((c) => c.promotion?.id === id)
    return code ? `Kode Promo ${code.code}` : `Promo ${env.promotions.find((p) => p.id === id)?.name}`
  }).filter((who) => !isNamed(plan.notes, who))
  // A size no longer sold did not come back at all: the restore's own note names it.
  const unpriced = wanted.filter((g) => !applied.has(g.id) &&
    env.products.find((p) => p.id === g.productId)?.variants.some((v) => v.size === g.variantSize))

  // A code can be taken off again, by one that does not combine with it. A code whose promotion is applied is not lost.
  const rung = new Set(plan.result.appliedPromoCodes.map((c) => c.code.toUpperCase()))
  const lostCodes = held.codes.filter((code) => {
    const linked = env.discountCodes.find((c) => c.code.toUpperCase() === code.toUpperCase())?.promotionId
    return !rung.has(code.toUpperCase()) && !(linked && applied.has(linked)) && !isNamed(plan.notes, `Kode Promo ${code}`)
  })
  const breakdown = new Set((order.discountBreakdown ?? []).map((d) => d.promotionId))
  const lapsed = held.promotions.filter((s) => {
    if (!breakdown.has(s.id) || applied.has(s.id)) return false
    const names = [s.name, env.promotions.find((p) => p.id === s.id)?.name]
    return !names.some((name) => isNamed(plan.notes, `Promo ${name}`))
  })
  return [
    ...giftNames(missing).map((n) => `Hadiah belum ada di keranjang: ${n}`),
    ...giftNames(unpriced).map((n) => `Harga bundling tidak terpasang, harga biasa: ${n}`),
    ...otherBottle.map((who) => `${who}: harga bundling berbeda dari transaksi asal`),
    ...lostCodes.map((code) => `Kode Promo ${code} tidak berlaku lagi`),
    ...lapsed.map((s) => `Promo ${s.name} tidak berlaku lagi`),
  ]
}

const LOCAL_GIFT_NOTE = 'Jika transaksi asal memakai pelanggan, pilih pelanggan dulu: hadiah harus dipilih ulang sesudahnya'

/** Reducer actions that open the replacement cart of `order`: the held-order restore (re-priced from today's
 *  catalogue), then VOID_DRAFT_START. The draft marker goes LAST because the restore's first action is CART_CLEAR,
 *  which drops any draft. The original's payment lines are seeded by OPEN_CHECKOUT (it wipes split lines otherwise). */
export function startVoidDraftActions(order: Order, draft: VoidDraft, env: HeldRestoreEnv, ctx: VoidStartContext): { actions: CashierAction[]; notes: string[]; lossless: boolean } {
  const sale = draft.sale ?? order
  const fromReceipt = 'orderUuid' in sale
  const sold = heldOrderFromVoidedOrder(order, ctx.now ?? Date.now(), env.promotions, env.discountCodes, fromReceipt)
  const returnedCodes = draft.kind === 'void_and_replace' && sold.codes.length > 0 ? sold.codes : undefined
  const restoreEnv = { ...env, discountCodes: withReturnedCodeUses(env.discountCodes, returnedCodes) }
  // A code-only promotion is never installed by itself: it comes back through its code, or not at all.
  // A receipt of this tablet names no customer, and picking one afterwards removes the gifts.
  const localGifts = fromReceipt && (Object.keys(sold.rewardPicks).length > 0 || !!sold.bundleGifts)
  const held: HeldOrder = {
    ...sold,
    promotions: sold.promotions.filter((s) => {
      const promo = env.promotions.find((p) => p.id === s.id)
      return !promo || (!isAutoDiscount(promo) && !promo.codeOnly)
    }),
    ...(localGifts ? { restoreNotes: [...(sold.restoreNotes ?? []), LOCAL_GIFT_NOTE] } : {}),
  }
  const plan = planSameSale(held, salePromotionIds(order, sold, env, fromReceipt), restoreEnv)
  const keptGroups = order.items.flatMap((it) =>
    it.refundGroup?.startsWith('same:') ? [{ key: it.refundGroup, productId: it.productId, variantSize: it.variantSize }] : [])
  const started: VoidDraft = {
    ...draft, replacementUuid: ctx.replacementUuid, startedShiftId: ctx.shiftId, sale,
    ...(returnedCodes ? { returnedCodes } : {}),
    ...(sold.customer && sold.reusePoints ? { reuse: { customerId: sold.customer.id, points: sold.reusePoints } } : {}),
    ...(keptGroups.length > 0 ? { keptGroups } : {}),
  }
  return {
    actions: [...plan.actions, { type: 'VOID_DRAFT_START', draft: started }],
    notes: [...plan.notes, ...missingNotes(order, sold, plan, env)],
    lossless: plan.lossless,
  }
}

/** What the replacement is due: the original total when the gap is booked as Penyesuaian koreksi (adjust or locked),
 *  else the cart's own total. `correction` is the signed amount added to the cart total (original - cart). */
export function voidPayable(draft: VoidDraft | null, choice: 'adjust' | 'settle', cartTotal: number): { correction: number; payable: number; correctionTarget?: 'original_total' } {
  if (!draft) return { correction: 0, payable: cartTotal }
  const r = replacementCorrection(draft, cartTotal, choice)
  return { ...r, payable: cartTotal + r.correction }
}

/** Why this draft can no longer be committed (the toast text), or null. An own-shift void must still be in the shift
 *  it began in, and that shift must still be open: the server refuses otherwise (ErrVoidShiftClosed), so the tablet
 *  never queues it. */
export function voidDraftRefusal(draft: VoidDraft, currentShift: Pick<Shift, 'id' | 'status'> | null, gate?: Omit<VoidAvailabilityInput, 'order'>): string | null {
  const dropped = voidDroppedMessage(draft.orderNumber)
  // A draft that lost its original can never build the void: refuse before a number is burned.
  if (!draft.sale && draft.kind !== 'create_replacement') return dropped
  if (draft.kind !== 'create_replacement') {
    const id = currentShift?.id ?? ''
    const open = !!currentShift && currentShift.status === 'open' && id !== ''
    const sameShift = draft.startedShiftId !== undefined && draft.startedShiftId === id && (draft.shiftId === null || draft.shiftId === id)
    if (!(open && sameShift)) return dropped
  }
  // The sale may have been voided, refunded or replaced since the cart opened (this tablet or a synced ack): a second
  // void would be refused as already voided and the paid replacement parked. `gate` is read fresh by the caller.
  if (gate && draft.sale) {
    const want = draft.kind === 'create_replacement' ? 'create_replacement' : 'void'
    if (voidAvailability({ order: draft.sale, ...gate, draftOpen: false }).kind !== want) return dropped
  }
  return null
}

/** A locked draft sends the amounts APPLIED (never tendered / change). Keeps the plan's shape. */
export function applyLockedTenders(plan: OkPlan, draft: VoidDraft, methods?: readonly CashFlagMethod[]): OkPlan {
  if (!isLocked(draft)) return plan
  const lines: TenderLine[] = lockedReplacementTenders(plan.lines, draft.originalTotal, methods)
  const amountPaid = lines.reduce((n, l) => n + l.amount, 0)
  return { ...plan, lines, amountPaid, change: 0, paymentMethod: lines.length > 1 ? SPLIT_METHOD_ID : (lines[0]?.method ?? plan.paymentMethod), split: lines.length > 1 }
}

export interface VoidEngine {
  enqueue(type: 'void' | 'order', payload: Record<string, unknown>, orderUuid: string): Promise<{ idempotencyKey: string; orderUuid: string }>
}

export type VoidCommit =
  | { status: 'queued'; type: 'void' | 'order'; orderUuid: string }
  | { status: 'refused'; message: string; dropDraft: boolean }

export interface VoidCommitInput {
  engine: VoidEngine
  draft: VoidDraft
  currentShift: Pick<Shift, 'id' | 'status'> | null
  /** The exact `order` payload the plain sale path would queue (buildSaleOrderPayload), built from the applied plan. */
  orderPayload: Record<string, unknown>
  /** The uuid of the replacement sale: the cart's own, kept for retries. */
  saleUuid: string
  choice: 'adjust' | 'settle'
  cartTotal: number
  methods?: readonly CashFlagMethod[]
  /** Fresh availability inputs (queues, synced voids, shift): the draft is dropped when its sale no longer permits it. */
  gate?: Omit<VoidAvailabilityInput, 'order'>
}

/** Queues the replacement cart. ONE outbox item: a `void` carrying the replacement (void_and_replace), or an `order`
 *  with replacesOrderId (create_replacement, the original is already voided). Refuses, queuing nothing, when the shift
 *  is gone or a locked draft's payment lines are not exactly what the store received. Run it inside the sale gate. */
export async function commitVoidDraftSale(i: VoidCommitInput): Promise<VoidCommit> {
  const { draft } = i
  const refusal = voidDraftRefusal(draft, i.currentShift, i.gate)
  if (refusal) return { status: 'refused', message: refusal, dropDraft: true }
  if (isLocked(draft)) {
    const problem = lockedTendersProblem((i.orderPayload.tenders ?? []) as TenderLine[], draft.originalTotal)
    if (problem) return { status: 'refused', message: problem, dropDraft: false }
  }
  const { correctionTarget } = voidPayable(draft, i.choice, i.cartTotal)
  if (draft.kind === 'create_replacement') {
    // replacesOrderNumber is display only (the reprint's "Pengganti untuk" line); the server ignores it.
    const payload = { ...i.orderPayload, replacesOrderId: draft.orderId, replacesOrderNumber: draft.orderNumber, correctionTarget: 'original_total', shiftId: draft.shiftId }
    await i.engine.enqueue('order', payload, i.saleUuid)
    return { status: 'queued', type: 'order', orderUuid: i.saleUuid }
  }
  if (!draft.sale) return { status: 'refused', message: voidDroppedMessage(draft.orderNumber), dropDraft: true }
  const payload = buildVoidPayload({
    order: draft.sale, reason: draft.reason, note: draft.note, mode: 'replace', stockChoices: draft.stockChoices,
    replacement: { ...i.orderPayload, orderUuid: i.saleUuid, ...(correctionTarget ? { correctionTarget } : {}) },
    methods: i.methods, giveaway: draft.giveaway, previewLines: draft.previewLines,
  })
  await i.engine.enqueue('void', payload, i.saleUuid)
  return { status: 'queued', type: 'void', orderUuid: i.saleUuid }
}

const two = (n: number): string => String(n).padStart(2, '0')

/** The DIBATALKAN slip: of a void_and_replace commit (the replacement's number is known: it was just rung), or of a
 *  "Batalkan saja" (no `replacementRef`). */
export function voidSlipData(i: { draft: Pick<VoidDraft, 'orderNumber' | 'originalTotal' | 'reason' | 'note'>; voidedBy: string; replacementRef?: string; at: Date }): VoidSlipData {
  const { draft, at } = i
  const label = VOID_REASONS.find((r) => r.code === draft.reason)?.label ?? draft.reason
  const note = draft.note.trim()
  return {
    orderRef: draft.orderNumber,
    total: draft.originalTotal,
    reasonLabel: label,
    ...(note ? { note } : {}),
    voidedBy: i.voidedBy,
    dateTime: `${two(at.getDate())}/${two(at.getMonth() + 1)}/${at.getFullYear()} ${two(at.getHours())}:${two(at.getMinutes())}`,
    ...(i.replacementRef ? { replacementRef: i.replacementRef } : {}),
  }
}
