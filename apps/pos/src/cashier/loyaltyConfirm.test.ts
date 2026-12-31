import { describe, expect, it } from 'vitest'
import type { CartItem } from '@mandalika/api'
import { confirmLoyalty, type LoyaltyConfirmInput } from './loyaltyConfirm'

const paid: CartItem = { productId: 'p', productName: 'Scent', variantSize: 'M', price: 100000, quantity: 1, subtotal: 100000 }
const gift: CartItem = { productId: 'g', productName: 'Tester', variantSize: 'M', price: 0, quantity: 1, subtotal: 0, isReward: true, rewardConditionId: 'k' }
const listed = { conditionId: 'k', conditionName: 'Gift', products: [{ id: 'g', name: 'Tester', variants: [{ size: 'M', price: 0 }] }] }
const base: LoyaltyConfirmInput = {
  cart: [paid], customerId: 'c1', rewardsKey: 'k1', answer: null, online: true, rewardsLoading: false,
  redeemedPoints: 0, isCorrection: false, pointsConfirmed: false,
}
const run = (over: Partial<LoyaltyConfirmInput>) => confirmLoyalty({ ...base, ...over })

describe('confirmLoyalty', () => {
  it('lets a sale without points and without a loyalty gift through, online or not (loyalty off is such a sale)', () => {
    for (const online of [true, false]) expect(run({ online, customerId: null })).toEqual({ ok: true })
    expect(run({ rewardsLoading: true })).toEqual({ ok: true })
  })

  it('lets a confirmed gift through', () => {
    const answer = { customerId: 'c1', key: 'k1', failed: false, rewards: [listed] }
    expect(run({ cart: [paid, gift], answer })).toEqual({ ok: true })
  })

  it('takes out a gift that no longer fits, and says so', () => {
    const answer = { customerId: 'c1', key: 'k1', failed: false, rewards: [] }
    expect(run({ cart: [paid, gift], answer })).toEqual({
      ok: false, removeGifts: [gift], message: 'Hadiah Tester dihapus karena syaratnya tidak terpenuhi lagi.', askPointsAgain: false,
    })
  })

  it('waits for a gift that is still being checked', () => {
    expect(run({ cart: [paid, gift], rewardsLoading: true })).toEqual({
      ok: false, removeGifts: [], message: 'Hadiah masih diperiksa. Coba lagi sebentar.', askPointsAgain: false,
    })
  })

  it.each([{ online: false, rewardsLoading: false }, { online: true, rewardsLoading: false }, { online: false, rewardsLoading: true }])(
    'takes out a gift that cannot be checked (%o), so the sale can go on', (over) => {
      expect(run({ cart: [paid, gift], ...over })).toEqual({
        ok: false, removeGifts: [gift], message: 'Hadiah Tester dihapus karena tidak bisa diperiksa. Cek keranjang, lalu konfirmasi lagi.', askPointsAgain: false,
      })
    })

  it('holds back points the server has not confirmed, and asks again', () => {
    expect(run({ redeemedPoints: 100 })).toEqual({
      ok: false, removeGifts: [], message: 'Poin belum dikonfirmasi server. Coba lagi sebentar, atau hapus poinnya.', askPointsAgain: true,
    })
    expect(run({ redeemedPoints: 100, pointsConfirmed: true })).toEqual({ ok: true })
    // A correction uses the points of the replaced sale, which only the void gives back.
    expect(run({ redeemedPoints: 100, isCorrection: true })).toEqual({ ok: true })
  })
})
