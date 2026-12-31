import { describe, expect, it } from 'vitest'
import type { Order } from '@mandalika/api'
import { saleMarkNotes, saleMarkText } from './saleMarks'

/** Every token the server stores in the three reason columns, and the older ones on existing sales. */
const tokens = [
  'list_price_differs', 'not_in_price_list',
  'gift_promo_inactive', 'gift_promo_mismatch', 'gift_price_differs', 'gift_no_reason', 'gift_loyalty_unproven', 'gift_customer_gone', 'gift_yearly_taken',
  'points_unconfirmed', 'points_debt',
  'not_started', 'expired', 'below_min_purchase', 'wrong_day', 'outside_hours', 'wrong_outlet', 'usage_limit_reached', 'not_found',
  'not_combinable', 'code_only', 'reward_invalid', 'spin_wheel_invalid', 'bundle_invalid', 'requires_customer', 'wrong_customer',
  'per_customer_cap_reached', 'clock_skew', 'bundle_price_changed', 'bundle_basis_replaced', 'bundle_zero_piece', 'promo_not_reproduced',
]

describe('sale mark texts', () => {
  it('has words for every token', () => {
    for (const token of tokens) {
      const text = saleMarkText(token)
      expect(text, token).not.toContain('_')
      expect(text, token).toMatch(/^[A-Z].*\.$/)
    }
  })

  it('reads a comma list, and takes the note on points out whole', () => {
    expect(saleMarkText('not_found,points_shortfall (diminta 50, dipakai 3),clock_skew')).toBe(
      'Promo atau kode tidak ditemukan atau sudah dinonaktifkan. Jam tablet tidak cocok dengan jam server. Poin tidak cukup: diminta 50, dipakai 3.',
    )
  })

  it('gives the marks about points their words, also beside the note on points', () => {
    expect(saleMarkText('points_unconfirmed,points_debt,points_shortfall (diminta 50, dipakai 3)')).toBe(
      'Poin dipakai tanpa konfirmasi server saat transaksi. Saldo poin kurang. Kekurangannya menjadi utang poin pelanggan. Poin tidak cukup: diminta 50, dipakai 3.',
    )
  })

  it('ties the yearly gift to the year of the sale, not the year the mark is read', () => {
    expect(saleMarkText('gift_yearly_taken')).toBe('Hadiah ulang tahun atau hari jadi sudah diambil di tahun transaksi ini.')
  })

  it('shows a token it does not know as it is', () => {
    expect(saleMarkText('something_new,expired')).toBe('something_new Promo atau kode sudah berakhir saat transaksi.')
  })

  it('lists one note per mark, and none for a sale without marks', () => {
    const order = { discountWarningReason: 'expired', priceWarningReason: 'list_price_differs', giftWarningReason: 'gift_no_reason' } as Order
    expect(saleMarkNotes(order).map((n) => n.label)).toEqual(['Diskon', 'Harga', 'Hadiah'])
    expect(saleMarkNotes({} as Order)).toEqual([])
  })
})
