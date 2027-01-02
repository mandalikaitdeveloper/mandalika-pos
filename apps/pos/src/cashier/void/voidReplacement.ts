import type { components } from '@mandalika/api'
import type { CashFlagMethod } from '@mandalika/types'
import { variantLabel } from '@mandalika/types'
import type { BxgyRewardPick } from '../BxgyRewardModal'
import type { BundleGift } from '../bundleAssignment'
import type { HeldAdjustment, HeldOrder } from '../heldOrders'
import type { TenderLine } from '../tenderSplit'
import { appliedTenders, type LocalVoidSale, type VoidReasonCode } from './voidRules'

type Order = components['schemas']['Order']
type CartItem = components['schemas']['CartItem']
type DiscountCode = components['schemas']['DiscountCode']
type DiscountComponent = components['schemas']['DiscountComponent']
type Promotion = components['schemas']['Promotion']

/** A group of a promotion on the same products (same:<id>:1) of the replaced sale, by product and size. */
export interface KeptGroup {
  key: string
  productId: string
  variantSize: string
}

/** The open "Batalkan & perbaiki" / "Buat pengganti" flow: what is being voided and how its replacement settles. */
export interface VoidDraft {
  orderId: string
  saleOrderUuid?: string
  orderNumber: string
  originalTotal: number
  /** The original's payment lines as APPLIED amounts (what the store received). */
  originalTenders: TenderLine[]
  reason: VoidReasonCode
  note: string
  stockChoices: Record<string, 'restock' | 'skip_counted'>
  shiftId: string | null
  /** The server refuses a different amount (afterClose or another shift): the replacement always books the gap as a correction. */
  amountsLocked: boolean
  kind: 'void_and_replace' | 'create_replacement'
  /** Set by startVoidDraftActions. The replacement sale's order uuid: also the void item's key. saleUuidFor prefers it, so
   *  it stays the same across split cancel / a new split / retries. */
  replacementUuid?: string
  /** Set by startVoidDraftActions: the open shift's id when the draft began. Confirm refuses once it is not the open shift. */
  startedShiftId?: string | null
  /** Set by startVoidDraftActions: the original as the history row knew it (an Order, or a LocalVoidSale for a sale not
   *  synced yet). It feeds buildVoidPayload (restockLines, originalTenders, orderId or saleOrderUuid). */
  sale?: Order | LocalVoidSale
  /** The outlet giveaway unit the original took, when the caller knows it (an Order's items do not carry it). Only
   *  feeds the tablet's stock overlay; the server decides stock itself. Leave unset when unsure. */
  giveaway?: { productId: string; variantSize: string } | null
  /** The preview's counted lines, kept so the void payload can leave skip_counted lines out of the stock overlay. */
  previewLines?: { key: string; productId: string; variantSize: string; quantity: number }[]
  /** Set by startVoidDraftActions for "Batalkan & perbaiki": the codes of the voided sale, whose uses the void gives back. */
  returnedCodes?: string[]
  /** Set by startVoidDraftActions: the customer of the replaced sale and the points it used, which the replacement
   *  may use again. */
  reuse?: { customerId: string; points: number }
  /** Set by startVoidDraftActions: the groups the replacement keeps while it keeps the price of the sale. */
  keptGroups?: KeptGroup[]
}

const adjustment = (type: string | null | undefined, value: number | null | undefined): HeldAdjustment =>
  (value ?? 0) > 0 ? { value: value as number, type: type === 'percentage' ? 'percentage' : 'fixed' } : { value: 0, type: 'fixed' }

export const unique = (xs: string[]): string[] => [...new Set(xs.filter((x) => x !== ''))]

/** "bxgy:<promoId>:1" / "bundle:<promoId>:1" / "spin:<promoId>:1" (backend allocate.go groupKey) -> promoId, else null. */
const promoOfGroup = (group: string | null | undefined): string | null => {
  const m = /^(?:bxgy|bundle|spin):([^:]+):\d+$/.exec(group ?? '')
  return m ? m[1] : null
}

/** The manual discount's entry in a sale's `discountBreakdown`. */
export const isManualDiscount = (d: DiscountComponent): boolean => d.label === 'Diskon Manual' && !d.promotionId && d.codeVersion == null

/** Whether an entry of `discountBreakdown` is a discount code: it has a `codeVersion`. A code cached without a version
 *  has none; it is an entry with no promotion, or one whose name is a known code of the same promotion, itself without a
 *  version or for a code-only promotion. An order read without `discountCode` used no code; a receipt of this tablet
 *  (`fromReceipt`) never names it. A promotion applied directly may carry the same name as a code. */
export function isCodeDiscount(
  d: DiscountComponent, orderCode: string | null | undefined, codes: readonly DiscountCode[],
  promotions: readonly Promotion[], fromReceipt: boolean,
): boolean {
  if (d.codeVersion != null) return true
  if (isManualDiscount(d) || (!fromReceipt && !orderCode)) return false
  if (!d.promotionId) return true
  return codes.some((c) => c.code === d.label && c.promotionId === d.promotionId &&
    (c.version == null || !!promotions.find((p) => p.id === d.promotionId)?.codeOnly))
}

/** A sale line as a cart line, from a fixed field list: nothing the server or the receipt adds to a line is copied. */
function cartLine(it: Order['items'][number]): CartItem {
  const extra = {
    isBundle: it.isBundle, bundleGroup: it.bundleGroup, bundleRole: it.bundleRole, bundlePrice: it.bundlePrice,
    bundleBasisPrice: it.bundleBasisPrice, bundleLine: it.bundleLine, bundleSize: it.bundleSize,
    bundleDiscount: it.bundleDiscount, bundlePromotionId: it.bundlePromotionId,
  }
  return {
    productId: it.productId, productName: it.productName, variantSize: it.variantSize,
    price: it.price, quantity: it.quantity, subtotal: it.subtotal,
    ...Object.fromEntries(Object.entries(extra).filter(([, v]) => v != null)),
  }
}

/** Units by name and size, for a note. */
export function giftNames(units: readonly { productName: string; variantSize: string; quantity: number }[]): string[] {
  const counts = new Map<string, number>()
  for (const u of units) {
    const name = [u.productName, variantLabel(u.variantSize)].filter(Boolean).join(' ')
    counts.set(name, (counts.get(name) ?? 0) + u.quantity)
  }
  return [...counts].map(([name, n]) => `${name} \u00d7${n}`)
}

/** The voided sale gives its code uses back, so its replacement may use them again. */
export function withReturnedCodeUses(codes: DiscountCode[], returned: readonly string[] | undefined): DiscountCode[] {
  if (!returned || returned.length === 0) return codes
  const names = new Set(returned.map((c) => c.toUpperCase()))
  return codes.map((c) => (names.has(c.code.toUpperCase()) && c.usageCount > 0 ? { ...c, usageCount: c.usageCount - 1 } : c))
}

/** The voided sale as a cart draft, for the replacement. Same shape as a held order, so the existing planHeldRestore
 *  rebuilds it. Built ONLY from what the order read JSON (backend/internal/read/orders.go) or the local receipt carries:
 *  - set-bundle pieces keep their bundle fields (bundleGroup/Role/Line/Size); the restore re-prices them from today's offer;
 *  - a gift line names its promotion (`rewardPromotionId`, else the promotion of its refundGroup). A bundle's gift goes
 *    back as a paid bottle and into bundleGifts, so the bundle is applied again; any other gift becomes rewardPicks;
 *    a gift with no promotion is a loyalty reward (or unknown): left out and named;
 *  - promotions and codes come from `discountBreakdown`; a sale without it falls back to the refund groups and
 *    `discountCode`. Automatic promotions are sorted out by startVoidDraftActions;
 *  - the customer comes back as id + name only (no phone, points or segment), with a restore note to pick again,
 *    except for a sale with gifts, which picking again would remove;
 *  - a receipt of this tablet holds the surcharge as an amount only: it is named, not entered again. */
export function heldOrderFromVoidedOrder(
  order: Order, now: number, knownPromotions: readonly Promotion[] = [], knownCodes: readonly DiscountCode[] = [],
  fromReceipt = false,
): HeldOrder {
  const entries = order.discountBreakdown ?? []
  const isCode = (d: DiscountComponent) => isCodeDiscount(d, order.discountCode, knownCodes, knownPromotions, fromReceipt)
  const direct = entries.filter((d) => d.promotionId && !isCode(d))
  const named = new Set(entries.flatMap((d) => (d.promotionId ? [d.promotionId] : [])))
  const lines: CartItem[] = []
  const rewardPicks: Record<string, BxgyRewardPick[]> = {}
  const bundleGifts: Record<string, BundleGift[]> = {}
  const giftPromoIds: string[] = []
  const groupPromoIds: string[] = []
  const loyalty: Order['items'] = []
  const unknownGifts: Order['items'] = []
  const kindOf = (id: string, group: string | null | undefined): string =>
    entries.find((d) => d.promotionId === id)?.kind ?? knownPromotions.find((p) => p.id === id)?.type ??
    (promoOfGroup(group) === id && group?.startsWith('bundle:') ? 'bundle' : 'buy_x_get_y')
  for (const it of order.items) {
    // The outlet giveaway of a local receipt (flagged by localReceiptOrder) is added by the server again, never re-rung.
    if ((it as { isGiveaway?: boolean }).isGiveaway) continue
    if (it.bundleGroup != null) {
      lines.push(cartLine(it))
      continue
    }
    const groupPromo = promoOfGroup(it.refundGroup)
    if (groupPromo) groupPromoIds.push(groupPromo)
    if (!it.rewardPromotionId && it.isReward !== true && it.price !== 0) {
      lines.push(cartLine(it))
      continue
    }
    const promoId = it.rewardPromotionId ?? groupPromo
    if (!promoId) {
      ;(it.price === 0 ? loyalty : unknownGifts).push(it)
      continue
    }
    giftPromoIds.push(promoId)
    const bottle = { productId: it.productId, productName: it.productName, variantSize: it.variantSize, net: it.price }
    if (kindOf(promoId, it.refundGroup) === 'bundle') {
      lines.push(cartLine(it))
      bundleGifts[promoId] = [...(bundleGifts[promoId] ?? []), { ...bottle, quantity: it.quantity }]
    } else {
      rewardPicks[promoId] = [...(rewardPicks[promoId] ?? []), ...Array.from({ length: it.quantity }, () => bottle)]
    }
  }
  const promotions = [
    ...direct.map((d) => ({ id: d.promotionId as string, name: d.label })),
    ...unique(giftPromoIds).filter((id) => !named.has(id)).map((id) => ({ id, name: knownPromotions.find((p) => p.id === id)?.name ?? 'hadiah' })),
    ...(named.size === 0 ? unique(groupPromoIds).filter((id) => !giftPromoIds.includes(id)).map((id) => ({ id, name: knownPromotions.find((p) => p.id === id)?.name ?? id })) : []),
  ]
  const codes = [...(order.discountCode ? [order.discountCode] : []), ...entries.filter(isCode).map((d) => d.label)]
  const hasGifts = giftPromoIds.length > 0
  const discount = adjustment(order.discountType, order.discountValue)
  const restoreNotes: string[] = []
  // The voided sale's redeemed points come back with the same customer (the server restores them when it voids), so the
  // replacement redeems them again; the cashier can lower or remove them. Only a customer picked again loses them.
  // Capped at the voided sale's own redemption, never a cached balance; the server is authoritative on the final clamp
  // (refuse-vs-clamp for "Buat pengganti" is an owner decision still pending).
  const reusePoints = order.customerId ? Math.max(0, Math.floor(order.pointsRedeemed ?? 0)) : 0
  if (order.customerId) {
    if (reusePoints > 0) restoreNotes.push(`Poin ${reusePoints} dipakai lagi${hasGifts ? '' : '; segmen terbaru terpasang jika pelanggan dipilih ulang'}`)
    else if (!hasGifts) restoreNotes.push('Pilih ulang pelanggan agar segmen terbaru terpasang')
  }
  if (order.discountCode && !entries.some((d) => d.codeVersion != null)) restoreNotes.push('Kode Promo lain (jika ada) harus dipasang ulang di Promo & Diskon')
  if ((order.surchargeAmount ?? 0) > 0 && !order.surchargeValue) restoreNotes.push('Biaya tambahan transaksi asal belum terpasang')
  restoreNotes.push(...giftNames(loyalty).map((n) => `Hadiah loyalti belum ada di keranjang: ${n}`))
  restoreNotes.push(...giftNames(unknownGifts).map((n) => `Hadiah belum ada di keranjang: ${n}`))
  return {
    v: 1,
    id: `void-${order.id}`,
    name: `Pengganti #${order.orderNumber}`,
    heldAt: now,
    lines,
    // points = the redeemable balance known here: only what the void gives back (the live balance is not on an Order).
    customer: order.customerId ? { id: order.customerId, name: order.customerName ?? '', phone: '', points: reusePoints } : null,
    salesman: order.salesmanId ? { id: order.salesmanId, name: order.salesmanName ?? '' } : null,
    notes: order.notes ?? '',
    discount,
    surcharge: adjustment(order.surchargeType, order.surchargeValue),
    stagedDiscountType: discount.type,
    promotions: [...new Map(promotions.map((p) => [p.id, p])).values()],
    codes: unique(codes),
    rewardPicks,
    ...(Object.keys(bundleGifts).length > 0 ? { bundleGifts } : {}),
    loyaltyDropped: (!order.customerId && ((order.pointsRedeemed ?? 0) > 0 || (order.pointsRedemptionAmount ?? 0) > 0)) || loyalty.length > 0,
    ...(restoreNotes.length > 0 ? { restoreNotes } : {}),
    ...(reusePoints > 0 ? { reusePoints } : {}),
  }
}

/** Whether the replacement must pay exactly what the store received. "Buat pengganti" is always locked (the server
 *  forces it), whatever the draft's flag says. */
export const isLocked = (d: Pick<VoidDraft, 'amountsLocked' | 'kind'>): boolean => d.amountsLocked || d.kind === 'create_replacement'

/** A wrong-payment-method void starts the replacement in single-method mode with nothing pre-filled, so the cashier picks
 *  the right method in one tap. Locked drafts still pay exactly what the store received (checked at confirm, not here). */
export const startsInSingleMethod = (d: Pick<VoidDraft, 'reason'>): boolean => d.reason === 'salah_metode_pembayaran'

/** The replacement starts with the original's applied payment lines (a copy). */
export function initialReplacementTenders(d: VoidDraft): TenderLine[] {
  return d.originalTenders.map((t) => ({ ...t }))
}

/** For a locked draft the replacement's lines must be the amounts APPLIED: the server refuses a cash line that still
 *  carries change. Trims the excess over `originalTotal` from cash lines (the same rule as the original tenders). */
export function lockedReplacementTenders(tenders: readonly TenderLine[], originalTotal: number, methods?: readonly CashFlagMethod[]): TenderLine[] {
  return appliedTenders(tenders, originalTotal, methods)
}

const groupThousands = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')

/** The server's ErrVoidAmountsLocked text when the applied lines do not add up to what the store received (so 3.3 can
 *  block confirm), else null. Compared in whole cents like the server's tender rules. */
export function lockedTendersProblem(tenders: readonly TenderLine[], originalTotal: number): string | null {
  const sum = tenders.reduce((n, t) => n + Math.round(t.amount * 100), 0)
  if (sum === Math.round(originalTotal * 100)) return null
  return `Jumlah pembayaran pengganti harus sama dengan yang diterima (Rp ${groupThousands(originalTotal)}).`
}

/** "adjust" (or a locked draft) books the gap between the original total and the cart as Penyesuaian koreksi.
 *  `cartTotal` is the amount due after points redemption (what the order payload's total will be); whole rupiah. */
export function replacementCorrection(
  d: VoidDraft, cartTotal: number, choice: 'adjust' | 'settle',
): { correctionTarget?: 'original_total'; correction: number } {
  if (choice === 'adjust' || isLocked(d)) return { correctionTarget: 'original_total', correction: d.originalTotal - Math.round(cartTotal) }
  return { correction: 0 }
}

/** Whether this draft is the one about `keys` (a sale's server id and/or client uuid). */
export const voidDraftNames = (d: Pick<VoidDraft, 'orderId' | 'saleOrderUuid'> | null, keys: readonly (string | undefined)[]): boolean =>
  !!d && keys.some((k) => !!k && (k === d.orderId || k === d.saleOrderUuid))

/** Whether a new "Batalkan & perbaiki" draft starts with locked amounts: the preview decides when there is one. Without
 *  it (offline, or an own sale not sent yet) it starts locked where the server would force it: for a sale with no shift id
 *  (O5), and for a caller without void_own_shift. An amount the server locks cannot be corrected once it is queued. */
export const defaultAmountsLocked = (
  preview: { amountsLocked: boolean } | null, sale: { shiftId?: string | null }, ownShiftRight: boolean,
): boolean => (preview ? preview.amountsLocked : !sale.shiftId || !ownShiftRight)
