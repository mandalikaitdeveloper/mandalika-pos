import type { components } from '@mandalika/api'
import { checkLoyaltyGifts, giftNamesText } from './loyaltyGiftCheck'
import type { RewardAnswer } from '../hooks/useLoyaltyRewards'

type CartItem = components['schemas']['CartItem']

export interface LoyaltyConfirmInput {
  cart: CartItem[]
  customerId: string | null
  rewardsKey: string
  answer: RewardAnswer | null
  online: boolean
  rewardsLoading: boolean
  /** The points the sale would be queued with. */
  redeemedPoints: number
  isCorrection: boolean
  /** The server holds these points for this sale. */
  pointsConfirmed: boolean
}

export type LoyaltyConfirm =
  | { ok: true }
  | { ok: false; removeGifts: CartItem[]; message: string; askPointsAgain: boolean }

export const giftGoneMessage = (lines: readonly CartItem[]): string => `Hadiah ${giftNamesText(lines)} dihapus karena syaratnya tidak terpenuhi lagi.`

/** The loyalty checks of the confirm tap. A sale without points and without a loyalty gift always passes, and every
 *  refusal has a way out by taking the gift or the points off. */
export function confirmLoyalty(i: LoyaltyConfirmInput): LoyaltyConfirm {
  const stop = (message: string, removeGifts: CartItem[] = [], askPointsAgain = false): LoyaltyConfirm =>
    ({ ok: false, removeGifts, message, askPointsAgain })
  const gifts = checkLoyaltyGifts(i.cart, i.customerId, i.rewardsKey, i.answer)
  if (gifts.state === 'gone') return stop(giftGoneMessage(gifts.lines), gifts.lines)
  if (gifts.state === 'unknown') {
    return i.online && i.rewardsLoading
      ? stop('Hadiah masih diperiksa. Coba lagi sebentar.')
      : stop(`Hadiah ${giftNamesText(gifts.lines)} dihapus karena tidak bisa diperiksa. Cek keranjang, lalu konfirmasi lagi.`, gifts.lines)
  }
  if (i.redeemedPoints > 0 && !i.isCorrection && !i.pointsConfirmed) {
    return stop('Poin belum dikonfirmasi server. Coba lagi sebentar, atau hapus poinnya.', [], true)
  }
  return { ok: true }
}
