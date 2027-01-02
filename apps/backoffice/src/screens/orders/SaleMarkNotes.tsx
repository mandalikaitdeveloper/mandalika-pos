import type { Order } from '@mandalika/api'
import { BRAND } from '../../lib/brand'
import {
  hasToken, isMarkedGift, lineDifference, oldPriceNote, saleDifference, saleMarkText,
} from '../../lib/saleMarks'

type Line = Order['items'][number]

const money = (n: number) => BRAND.currency.format(n)

/** The list price of a marked line and how far the line is from it. */
function priceText(line: Line): string | null {
  const bundle = hasToken(line.markReason, 'bundle_price_differs')
  if (line.listPrice == null) {
    if (hasToken(line.markReason, 'not_in_price_list')) return 'Tidak ada di daftar harga, selisih tidak diketahui'
    return bundle ? 'Selisih tidak diketahui' : null
  }
  const head = `${bundle ? 'Bagian harga bundle sekarang' : 'Harga daftar'} ${money(line.listPrice)}`
  const difference = lineDifference(line) ?? 0
  if (difference === 0) return head
  const amount = Math.abs(difference)
  const each = line.quantity > 1 && amount % line.quantity === 0 ? ` (${line.quantity} × ${money(amount / line.quantity)})` : ''
  return `${head} · ${difference > 0 ? 'lebih rendah' : 'lebih tinggi'} ${money(amount)}${each}`
}

/** What is written under a line of a sale about its price or gift mark. */
export function MarkedLineNotes({ order, line, kept }: { order: Order; line: Line; kept: boolean }) {
  const price = priceText(line)
  const old = oldPriceNote(order, line)
  const gift = isMarkedGift(line)
  const giftReason = line.markReason?.split(',').filter((token) => token.startsWith('gift_')).join(',')
  if (!kept && !price && !old && !gift) return null
  return (
    <span className="block text-xs text-warn-strong">
      {kept && <span className="block">Isi bundle tidak cocok dengan aturan, jadi tiap barang dibandingkan dengan harga satuannya.</span>}
      {price && <span className="block">{price}</span>}
      {old && <span className="block">{old}</span>}
      {gift && <>
        <span className="block">Hadiah: {saleMarkText(giftReason)}</span>
        <span className="block">
          {line.giftListPrice == null
            ? 'Nilai tidak diketahui karena barang tidak ada di daftar harga'
            : `Nilai menurut daftar harga ${money(line.giftListPrice * line.quantity)}`}
        </span>
      </>}
    </span>
  )
}

/** The rupiah of the marks of a sale, inside its message strip. */
export function MarkTotals({ order }: { order: Order }) {
  const { lower, higher, gift, unknown } = saleDifference(order)
  const correction = order.correctionAmount ?? 0
  // An unknown difference is a bundle price without its set price, or an item that is not in the price list.
  const bundle = order.items.some((line) => hasToken(line.markReason, 'bundle_price_differs') && line.listPrice == null)
  const outside = !bundle || hasToken(order.priceWarningReason, 'not_in_price_list')
    || order.items.some((line) => isMarkedGift(line) && line.giftListPrice == null)
  return (
    <div className="tabular-nums">
      {lower > 0 && <p>Lebih rendah dari daftar: {money(lower)}</p>}
      {higher > 0 && <p>Lebih tinggi dari daftar: {money(higher)}</p>}
      {gift > 0 && <p>Nilai hadiah bertanda: {money(gift)}</p>}
      {hasToken(order.priceWarningReason, 'replaces_marked_sale') && correction !== 0 && (
        <p>Termasuk penyesuaian koreksi <span className="whitespace-nowrap">{correction < 0 ? '-' : '+'}{money(Math.abs(correction))}</span></p>
      )}
      {bundle && <p>Belum termasuk barang yang selisihnya tidak diketahui.</p>}
      {unknown && outside && <p>Belum termasuk barang yang tidak ada di daftar harga.</p>}
      {order.giftWarningReason && !order.items.some(isMarkedGift) && (
        <p>Barang hadiahnya tidak tercatat per baris pada transaksi lama ini.</p>
      )}
    </div>
  )
}
