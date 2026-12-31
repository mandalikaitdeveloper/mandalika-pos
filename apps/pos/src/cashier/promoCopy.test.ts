import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import { codeRefusalText, noDiscountHint } from './promoCopy'

type Promotion = components['schemas']['Promotion']
type CartItem = components['schemas']['CartItem']

const item = { productId: 'p1', productName: 'Alpha', variantSize: 'M', quantity: 1, price: 150000, subtotal: 150000 } as CartItem
const promo = (over: Partial<Promotion>) => ({ id: 'pr', type: 'percentage', value: 10, ...over }) as Promotion
const tiered = promo({ type: 'tiered', value: 0, tieredConfig: { tiers: [{ minSubtotal: 200000, kind: 'fixed', value: 20000 }] } })
/** Rupiah text uses a no-break space. */
const plain = (s: string | null) => s?.replace(/\s/g, ' ') ?? null

describe('noDiscountHint', () => {
  it('says how much more the first tier needs', () => {
    expect(plain(noDiscountHint(tiered, [item], 150000))).toBe('Belum ada potongan. Belanja Rp 50.000 lagi (mulai Rp 200.000).')
  })
  it('is silent once a tier takes something off', () => {
    expect(noDiscountHint(tiered, [item], 200000)).toBeNull()
  })
  it('names no amount for a tiered promo without tiers', () => {
    expect(noDiscountHint(promo({ type: 'tiered', tieredConfig: null }), [item], 150000)).toBe('Belum ada potongan')
  })
  it('covers other promotions that take nothing off yet', () => {
    expect(noDiscountHint(promo({ applicableProductIds: ['other'] }), [item], 150000)).toBe('Belum ada potongan')
    expect(noDiscountHint(promo({ type: 'bogo' }), [item], 150000)).toBe('Belum ada potongan')
    expect(noDiscountHint(promo({}), [item], 150000)).toBeNull()
  })
  it('is silent for promotions that work through their own lines', () => {
    const separate = promo({ type: 'buy_x_get_y', bxgyConfig: { buyProductIds: ['p1'], getProductIds: ['p2'], buyQuantity: 1, getQuantity: 1, getDiscountKind: 'percentage', getDiscountValue: 100 } as Promotion['bxgyConfig'] })
    for (const p of [promo({ type: 'bundle' }), promo({ type: 'spin_wheel' }), promo({ type: 'bundle_discount' }), separate]) {
      expect(noDiscountHint(p, [item], 150000), p.type).toBeNull()
    }
  })
})

describe('codeRefusalText', () => {
  it('adds the missing amount when the minimum is all that is in the way', () => {
    expect(plain(codeRefusalText({ reason: 'Belum memenuhi minimum belanja', minimum: 200000 }, 150000)))
      .toBe('Belum memenuhi minimum belanja. Belanja Rp 50.000 lagi (minimum Rp 200.000).')
  })
  it('names what more shopping cannot solve first, and otherwise the reason', () => {
    expect(codeRefusalText({ reason: 'Belum memenuhi minimum belanja', other: 'Tidak berlaku di outlet ini' }, 0)).toBe('Tidak berlaku di outlet ini')
    expect(codeRefusalText({ reason: 'Kode tidak ditemukan' }, 0)).toBe('Kode tidak ditemukan')
  })
})
