import { useEffect, useMemo, useState } from 'react'
import type { components } from '@mandalika/api'
import { api } from '../api'

type Reward = components['schemas']['LoyaltyPreviewReward']
type CartItem = components['schemas']['CartItem']

const REFRESH_DELAY_MS = 400

/** What the preview depends on: the PAID lines, the total and, in a correction, the replaced sale. A reward line
 *  (Rp0) is excluded so picking a reward never refetches; a changed paid line does. Pure. */
export function previewKey(cart: readonly Pick<CartItem, 'productId' | 'variantSize' | 'quantity' | 'isReward'>[], total: number, replacesOrderId = ''): string {
  return JSON.stringify([cart.filter((c) => !c.isReward).map((c) => [c.productId, c.variantSize, c.quantity]), total, replacesOrderId])
}

/** The last answer of the preview: for which customer and cart, and whether it could be loaded at all. */
export interface RewardAnswer { customerId: string; key: string; rewards: Reward[]; failed: boolean }

interface Input {
  customerId: string | null
  enabled: boolean
  online: boolean
  /** A sale is being saved or its success view is open: nothing is asked. */
  paused?: boolean
  /** Opening the checkout asks again. */
  checkoutOpen?: boolean
  cart: CartItem[]
  /** The total before points. */
  total: number
  replacesOrderId?: string
}

/** B3: the loyalty reward preview for the attached customer, fetched in the cart (online only) so the chip can
 *  say "N hadiah tersedia" and the checkout reads the same state instead of fetching again. Refreshes (debounced)
 *  when the paid lines change, because cart-dependent rewards (spend thresholds, product purchases) move with it.
 *  `answer` and `key` stay readable offline: an answer for this same cart is still about this cart. */
export function useLoyaltyRewards(input: Input) {
  const { customerId, enabled, online, paused = false, checkoutOpen = false, cart, total, replacesOrderId } = input
  const active = enabled && online && customerId !== null
  const fetching = active && !paused
  const key = useMemo(() => previewKey(cart, total, replacesOrderId), [cart, total, replacesOrderId])
  const [done, setDone] = useState<RewardAnswer | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (customerId === null) setDone(null)
  }, [customerId])

  useEffect(() => {
    if (!fetching || customerId === null) return
    let ignore = false
    const timer = setTimeout(() => {
      api
        .loyaltyPreview(customerId, cart, total, undefined, replacesOrderId)
        .then((r) => { if (!ignore) setDone({ customerId, key, rewards: r, failed: false }) })
        .catch(() => {
          // A failed re-ask says nothing new about a cart that already has a good answer.
          if (!ignore) setDone((prev) => (prev && !prev.failed && prev.customerId === customerId && prev.key === key ? prev : { customerId, key, rewards: [], failed: true }))
        })
    }, REFRESH_DELAY_MS)
    return () => {
      ignore = true
      clearTimeout(timer)
    }
    // The key stands for cart + total (paid lines only); depending on them directly would refetch on a reward pick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetching, customerId, key, checkoutOpen, attempt])

  const retry = () => { setDone(null); setAttempt((n) => n + 1) }
  /** After a sale: its answer must not serve the next cart. */
  const forget = () => setDone(null)

  const current = active && done !== null && done.customerId === customerId
  const loading = active && (!current || done.key !== key)
  // Keep the last answer for this customer while a changed cart is re-asked; loading until the first one lands.
  return { rewards: current ? done.rewards : [], loading, failed: current && !loading && done.failed, answer: done, key, retry, forget }
}
