import { describe, expect, it, vi } from 'vitest'
import { ApiError, type Order } from '@mandalika/api'
import { checkState, lineDifference, oldPriceNote, saleDifference, saleMarkNotes, saleMarkText, submitSaleCheck } from './saleMarks'

/** Every token the server stores in the three reason columns, and the older ones on existing sales. */
const tokens = [
  'list_price_differs', 'older_list_price', 'bundle_price_differs', 'not_in_price_list', 'replaces_marked_sale',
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

type Line = Order['items'][number]
const line = (patch: Partial<Line>): Line =>
  ({ productId: 'p', productName: 'Oud', variantSize: '50ml', price: 1000, quantity: 1, subtotal: 1000, ...patch }) as Line
const sale = (items: Line[], patch: Partial<Order> = {}): Order =>
  ({ status: 'completed', priceWarningReason: 'list_price_differs', items, ...patch }) as Order

describe('difference of a marked sale', () => {
  it('is the list price times the quantity less what was paid for the line, and unknown without a list price', () => {
    expect(lineDifference(line({ listPrice: 100000, quantity: 2, subtotal: 2000 }))).toBe(198000)
    expect(lineDifference(line({ listPrice: 100000, price: 110000, subtotal: 110000 }))).toBe(-10000)
    expect(lineDifference(line({ listPrice: 0 }))).toBe(-1000)
    expect(lineDifference(line({}))).toBeNull()
  })

  it('never nets a lower line against a higher one, and keeps the gifts apart', () => {
    expect(saleDifference(sale([
      line({ listPrice: 100000, subtotal: 1000 }),
      line({ listPrice: 100000, subtotal: 110000 }),
      line({ markReason: 'gift_no_reason', giftListPrice: 40000, quantity: 2, subtotal: 0 }),
    ]))).toEqual({ lower: 99000, higher: 10000, gift: 80000, unknown: false })
  })

  it('sums the pieces of one bundle first, because they are one price', () => {
    const piece = (patch: Partial<Line>) => line({ markReason: 'bundle_price_differs', ...patch })
    expect(saleDifference(sale([
      piece({ bundleGroup: 1, listPrice: 60000, subtotal: 50000 }),
      piece({ bundleGroup: 1, listPrice: 40000, subtotal: 45000 }),
      piece({ bundleGroup: 2, listPrice: 30000, subtotal: 40000 }),
    ]))).toEqual({ lower: 5000, higher: 10000, gift: 0, unknown: false })
  })

  it('does not net the items of a group that is no bundle, which are compared one by one', () => {
    const item = (subtotal: number) => line({ markReason: 'list_price_differs', bundleGroup: 1, listPrice: 100000, subtotal })
    expect(saleDifference(sale([item(50000), item(130000)], { discountWarningReason: 'bundle_invalid' })))
      .toEqual({ lower: 50000, higher: 30000, gift: 0, unknown: false })
  })

  it('counts the correction amount only when the sale replaced a marked one', () => {
    const items = [line({})]
    expect(saleDifference(sale(items, { priceWarningReason: 'replaces_marked_sale', correctionAmount: -99000 })).lower).toBe(99000)
    expect(saleDifference(sale(items, { priceWarningReason: 'list_price_differs,replaces_marked_sale', correctionAmount: 5000 })).higher).toBe(5000)
    expect(saleDifference(sale(items, { correctionAmount: -99000 }))).toEqual({ lower: 0, higher: 0, gift: 0, unknown: false })
  })

  it('says when an amount is not known', () => {
    const unknown = (order: Order) => saleDifference(order).unknown
    expect(unknown(sale([line({ markReason: 'not_in_price_list' })], { priceWarningReason: 'not_in_price_list' }))).toBe(true)
    // An older sale has the mark only on the sale, not on a line.
    expect(unknown(sale([line({})], { priceWarningReason: 'not_in_price_list' }))).toBe(true)
    expect(unknown(sale([line({ markReason: 'gift_no_reason' })]))).toBe(true)
    // A later correction of an older sale can mark one line while the price mark stays on the sale only.
    expect(unknown(sale([line({ markReason: 'gift_no_reason', giftListPrice: 5000 }), line({})],
      { priceWarningReason: 'not_in_price_list' }))).toBe(true)
    expect(unknown(sale([line({ markReason: 'bundle_price_differs', bundleGroup: 1 })]))).toBe(true)
    // A line taken over from the replaced sale keeps its list price, so its difference is known.
    expect(unknown(sale([line({ markReason: 'list_price_differs,not_in_price_list', listPrice: 5000 })],
      { priceWarningReason: 'list_price_differs,not_in_price_list' }))).toBe(false)
  })
})

describe('state of the check', () => {
  const check = { checkedAt: '2027-01-03T03:00:00Z', checkedByName: 'Rani', note: 'Sudah ditanya' }
  it('needs a price or gift mark', () => {
    expect(checkState(sale([]))).toBe('open')
    expect(checkState(sale([], { priceWarningReason: undefined, giftWarningReason: 'gift_no_reason' }))).toBe('open')
    expect(checkState(sale([], { priceWarningReason: undefined, discountWarningReason: 'expired' }))).toBeNull()
  })
  it('keeps an earlier check visible after a cancellation', () => {
    expect(checkState(sale([], { status: 'cancelled' }))).toBe('cancelled')
    expect(checkState(sale([], { markCheck: check }))).toBe('checked')
    expect(checkState(sale([], { markCheck: check, status: 'cancelled' }))).toBe('checked')
  })
})

describe('note on an earlier price', () => {
  const until = new Date(2027, 0, 3, 10, 15)
  const older = line({ markReason: 'older_list_price', listPrice: 120000, oldPriceUntil: until.toISOString() })
  const soldAt = (ms: number, field: 'clientCreatedAt' | 'createdAt' = 'clientCreatedAt') => {
    const at = new Date(until.getTime() + ms).toISOString()
    return sale([older], field === 'createdAt' ? { createdAt: at } : { createdAt: at, clientCreatedAt: at })
  }
  const head = 'Harga lama, berlaku sampai 3 Jan 2027 10:15.'
  const hours12 = 12 * 3_600_000

  it('names the tablet clock for a sale before the change, and the tablet for one soon after it', () => {
    expect(oldPriceNote(soldAt(-1), older)).toBe(`${head} Menurut jam tablet, barang dijual sebelum harga berubah.`)
    expect(oldPriceNote(soldAt(0), older)).toBe(`${head} Tablet mungkin belum memuat harga baru.`)
    expect(oldPriceNote(soldAt(hours12), older)).toBe(`${head} Tablet mungkin belum memuat harga baru.`)
    expect(oldPriceNote(soldAt(hours12 + 1), older)).toBe(head)
    expect(oldPriceNote(soldAt(-1, 'createdAt'), older)).toBe(`${head} Menurut jam tablet, barang dijual sebelum harga berubah.`)
  })

  it('goes by the time on the tablet, not by the time the server received an offline sale', () => {
    const order = sale([older], {
      clientCreatedAt: new Date(until.getTime() - 60_000).toISOString(),
      createdAt: new Date(until.getTime() + 2 * hours12).toISOString(),
    })
    expect(oldPriceNote(order, older)).toBe(`${head} Menurut jam tablet, barang dijual sebelum harga berubah.`)
  })

  it('is absent for a line sold at no earlier price', () => {
    expect(oldPriceNote(soldAt(0), line({ listPrice: 5000 }))).toBeNull()
  })
})

describe('sending the check', () => {
  const send = (error: Error) => submitSaleCheck({ checkSaleMarks: async () => { throw error } }, 'o1', 'Sudah ditanya')
  const ASK = 'Cek dulu apakah perubahan sudah tersimpan sebelum mengulang.'

  it('sends the trimmed reason', async () => {
    const checkSaleMarks = vi.fn(async () => {})
    await expect(submitSaleCheck({ checkSaleMarks }, 'o1', '  Sudah ditanya  ')).resolves.toEqual({ ok: true })
    expect(checkSaleMarks).toHaveBeenCalledWith('o1', 'Sudah ditanya')
  })

  it('gives the words of the server, and loads the sale again only after a conflict', async () => {
    await expect(send(new ApiError(409, 'Tanda ini sudah dicek oleh Rani.')))
      .resolves.toEqual({ ok: false, conflict: true, reload: true, message: 'Tanda ini sudah dicek oleh Rani.' })
    await expect(send(new ApiError(403, 'Harus orang lain.')))
      .resolves.toEqual({ ok: false, conflict: false, reload: false, message: 'Harus orang lain.' })
  })

  it.each([
    ['no answer', new ApiError(0, `Tidak ada jawaban dari server. ${ASK}`, 'network'), `Tidak ada jawaban dari server. ${ASK}`],
    ['no answer in time', new ApiError(0, `Server tidak menjawab tepat waktu. ${ASK}`, 'timeout'), `Server tidak menjawab tepat waktu. ${ASK}`],
    ['a server fault', new ApiError(503, 'Terjadi gangguan di server.'), `Terjadi gangguan di server. ${ASK}`],
    ['an unreadable answer', new ApiError(200, 'Terjadi gangguan di server.', 'invalid_response'), `Terjadi gangguan di server. ${ASK}`],
    ['an error of another kind', new TypeError('x'), `Tidak ada jawaban dari server. ${ASK}`],
  ])('says that the check may be saved, and loads the sale again, after %s', async (_name, error, message) => {
    await expect(send(error)).resolves.toEqual({ ok: false, conflict: false, reload: true, message })
  })
})
