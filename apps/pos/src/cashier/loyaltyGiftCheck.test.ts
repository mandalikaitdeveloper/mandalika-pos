import { describe, expect, it } from 'vitest'
import type { CartItem } from '@mandalika/api'
import { checkLoyaltyGifts } from './loyaltyGiftCheck'
import type { RewardAnswer } from '../hooks/useLoyaltyRewards'

const paid: CartItem = { productId: 'p', productName: 'Scent', variantSize: 'M', price: 100000, quantity: 1, subtotal: 100000 }
const gift: CartItem = { productId: 'g', productName: 'Tester', variantSize: 'M', price: 0, quantity: 1, subtotal: 0, isReward: true, rewardConditionId: 'k' }
const answer: RewardAnswer = {
  customerId: 'c1', key: 'k1', failed: false,
  rewards: [{ conditionId: 'k', conditionName: 'Gift', products: [{ id: 'g', name: 'Tester', variants: [{ size: 'M', price: 0 }] }] }],
}
const check = (cart: CartItem[], over: Partial<RewardAnswer> | null = {}) =>
  checkLoyaltyGifts(cart, 'c1', 'k1', over === null ? null : { ...answer, ...over })

describe('checkLoyaltyGifts', () => {
  it('is fine without a loyalty gift, whatever the answer', () => {
    expect(check([paid], null)).toEqual({ state: 'ok' })
    expect(check([paid, { ...gift, rewardConditionId: undefined, rewardPromotionId: 'promo' }], null)).toEqual({ state: 'ok' })
  })
  it('keeps a gift the answer for this cart lists, product and size', () => {
    expect(check([paid, gift])).toEqual({ state: 'ok' })
  })
  it.each([
    ['the condition is gone', gift, { rewards: [] }],
    ['the size is not offered', { ...gift, variantSize: 'L' }, {}],
    ['another product', { ...gift, productId: 'x' }, {}],
  ])('takes the gift out when %s', (_name, line, over) => {
    expect(check([paid, line as CartItem], over)).toEqual({ state: 'gone', lines: [line] })
  })
  it.each([
    ['failed', { failed: true, rewards: [] }],
    ['for another cart', { key: 'k0' }],
    ['for another customer', { customerId: 'c2' }],
    ['missing', null],
  ])('knows nothing when the answer is %s', (_name, over) => {
    expect(check([paid, gift], over)).toEqual({ state: 'unknown', lines: [gift] })
  })
})
