import type { components } from '@mandalika/api'
import { calcPromoDiscount, formatRupiah, pickTier, tieredNextTier } from './pricing'
import type { AutoPrompt } from './autoPromos'

type Promotion = components['schemas']['Promotion']
type CartItem = components['schemas']['CartItem']

export const BUNDLE_DISCOUNT_LABEL = 'Diskon Bundle'
export const BUNDLE_DISCOUNT_UNMET = 'Belum ada bundle yang cocok di keranjang'

/**
 * One line for a tiered promo (QA P-21): what it saves now and what the next tier needs, e.g.
 * "Hemat Rp 10.000 · belanja Rp 30.000 lagi untuk hemat 15%". Null when there is no next tier to point at
 * (the caller keeps the plain "hemat" fragment then).
 */
export function tieredOneLiner(promo: Pick<Promotion, 'type' | 'tieredConfig'>, subtotal: number, savings: number): string | null {
  if (promo.type !== 'tiered') return null
  const next = tieredNextTier(promo.tieredConfig, subtotal)
  if (!next) return null
  const gain = next.kind === 'percentage' ? `hemat ${next.value}%` : `potongan ${formatRupiah(next.value)}`
  const goal = `belanja ${formatRupiah(next.gap)} lagi untuk ${gain}`
  return savings > 0 ? `Hemat ${formatRupiah(savings)} · ${goal}` : goal.charAt(0).toUpperCase() + goal.slice(1)
}

/** The cart's quiet row for a qualifying auto promo that needs the cashier (gift to choose, or no stock). */
export function autoPromptLabel(p: AutoPrompt): string {
  if (p.reason === 'spin') return `Promo ${p.promotionName} berlaku · Catat hadiah spin wheel`
  return p.reason === 'pick-gift' ? `Promo ${p.promotionName} berlaku · Pilih hadiah` : `Promo ${p.promotionName} berlaku · Stok hadiah habis`
}

/**
 * Under an applied code or promotion that takes nothing off the cart yet. Null when it does, and for promotions that
 * work through their own lines (bundle, buy X get Y from separate sets, spin wheel, Diskon Bundle): 0 is normal there.
 * Only a tiered promo says what is missing.
 */
export function noDiscountHint(promo: Promotion, cart: CartItem[], subtotal: number): string | null {
  if (promo.type === 'bundle' || promo.type === 'spin_wheel' || promo.type === 'bundle_discount') return null
  if (promo.type === 'buy_x_get_y' && (promo.bxgyConfig?.getProductIds ?? []).length > 0) return null
  if (calcPromoDiscount(promo, cart, subtotal) > 0) return null
  const next = promo.type === 'tiered' && !pickTier(promo.tieredConfig, subtotal) ? tieredNextTier(promo.tieredConfig, subtotal) : null
  return next
    ? `Belum ada potongan. Belanja ${formatRupiah(next.gap)} lagi (mulai ${formatRupiah(next.minSubtotal)}).`
    : 'Belum ada potongan'
}

/** What the cashier reads when a typed code is refused. */
export function codeRefusalText(refusal: { reason: string; minimum?: number; other?: string }, subtotal: number): string {
  if (refusal.other) return refusal.other
  const { reason, minimum } = refusal
  return minimum === undefined ? reason : `${reason}. Belanja ${formatRupiah(minimum - subtotal)} lagi (minimum ${formatRupiah(minimum)}).`
}
