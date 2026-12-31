import type { components } from '@mandalika/api'
import type { RewardAnswer } from '../hooks/useLoyaltyRewards'

type CartItem = components['schemas']['CartItem']

export type GiftCheck = { state: 'ok' } | { state: 'gone' | 'unknown'; lines: CartItem[] }

export const giftNamesText = (lines: readonly CartItem[]): string => [...new Set(lines.map((l) => l.productName))].join(', ')

/** Whether the loyalty gifts in the cart still fit. Only a successful answer for exactly this cart and customer can
 *  say that a gift is gone; a failed or missing answer says nothing. */
export function checkLoyaltyGifts(cart: readonly CartItem[], customerId: string | null, key: string, answer: RewardAnswer | null): GiftCheck {
  const gifts = cart.filter((c) => c.isReward && c.rewardConditionId)
  if (gifts.length === 0) return { state: 'ok' }
  if (!answer || answer.failed || answer.customerId !== customerId || answer.key !== key) return { state: 'unknown', lines: gifts }
  const listed = (g: CartItem) => answer.rewards.some((r) =>
    r.conditionId === g.rewardConditionId && r.products.some((p) => p.id === g.productId && p.variants.some((v) => v.size === g.variantSize)))
  const gone = gifts.filter((g) => !listed(g))
  return gone.length > 0 ? { state: 'gone', lines: gone } : { state: 'ok' }
}
