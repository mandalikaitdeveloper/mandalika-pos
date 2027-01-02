import { ApiError, type Api, type Order } from '@mandalika/api'
import { format, parseISO } from 'date-fns'
import { id as idLocale } from 'date-fns/locale'
import { csvDateTime, saleTimeOf } from '../screens/orderTimes'
import { isAmbiguousFailure } from '../screens/warehouses/stockWrite'

/** Words for every reason a sale can be marked with (orders.discount/price/gift warning reasons). */
const TEXT: Record<string, string> = {
  list_price_differs: 'Harga jual berbeda dari daftar harga.',
  older_list_price: 'Harga jual memakai harga lama dari daftar harga.',
  bundle_price_differs: 'Harga bundle berbeda dari harga bundle saat transaksi diterima server. Bisa terjadi bila harga bundle atau grup harga outlet baru diubah.',
  not_in_price_list: 'Barang atau ukuran ini tidak ada di daftar harga.',
  replaces_marked_sale: 'Transaksi ini menggantikan transaksi yang bertanda.',
  gift_promo_inactive: 'Promo hadiah sudah dinonaktifkan atau dihapus sebelum transaksi masuk.',
  gift_promo_mismatch: 'Hadiah tidak cocok dengan aturan promonya (tanggal, jam, outlet, kode, barang, atau jumlah).',
  gift_price_differs: 'Harga hadiah berbeda dari perhitungan promo saat ini.',
  gift_no_reason: 'Barang ditandai hadiah tanpa promo atau syarat loyalti.',
  gift_loyalty_unproven: 'Syarat hadiah loyalti tidak terbukti.',
  gift_customer_gone: 'Pelanggan sudah tidak ada, jadi hak hadiah loyalti tidak bisa diperiksa.',
  gift_yearly_taken: 'Hadiah ulang tahun atau hari jadi sudah diambil di tahun transaksi ini.',
  points_unconfirmed: 'Poin dipakai tanpa konfirmasi server saat transaksi.',
  points_debt: 'Saldo poin kurang. Kekurangannya menjadi utang poin pelanggan.',
  not_started: 'Promo atau kode belum mulai berlaku saat transaksi.',
  expired: 'Promo atau kode sudah berakhir saat transaksi.',
  below_min_purchase: 'Belanja di bawah minimum promo atau kode.',
  wrong_day: 'Promo tidak berlaku pada hari transaksi.',
  outside_hours: 'Promo tidak berlaku pada jam transaksi.',
  wrong_outlet: 'Promo tidak berlaku di outlet ini.',
  usage_limit_reached: 'Kuota kode sudah habis.',
  not_found: 'Promo atau kode tidak ditemukan atau sudah dinonaktifkan.',
  not_combinable: 'Promo atau kode ini tidak boleh digabung.',
  code_only: 'Promo ini hanya berlaku lewat kode.',
  reward_invalid: 'Hadiah tidak cocok dengan aturan promo.',
  spin_wheel_invalid: 'Hadiah spin wheel tidak cocok dengan jumlah putaran.',
  bundle_invalid: 'Isi bundle tidak cocok dengan aturan.',
  requires_customer: 'Kode ini butuh pelanggan terdaftar.',
  wrong_customer: 'Kode ini milik pelanggan lain.',
  per_customer_cap_reached: 'Pelanggan sudah mencapai batas pemakaian kode.',
  clock_skew: 'Jam tablet tidak cocok dengan jam server.',
  bundle_price_changed: 'Harga bundle di tablet berbeda dari harga sekarang.',
  bundle_basis_replaced: 'Pembagian harga bundle memakai harga katalog.',
  bundle_zero_piece: 'Ada isi bundle dengan harga Rp0.',
  promo_not_reproduced: 'Promo transaksi asal tidak bisa diulang persis.',
}

/** The one reason with numbers. It has a comma of its own, so it is taken out before the list is split. */
const POINTS = /points_shortfall \(diminta (\d+), dipakai (\d+)\)/g

/** A comma-joined reason in words; a token without words is shown as it is. */
export function saleMarkText(reason: string | null | undefined): string {
  if (!reason) return ''
  const points: string[] = []
  const rest = reason.replace(POINTS, (_, asked: string, used: string) => {
    points.push(`Poin tidak cukup: diminta ${asked}, dipakai ${used}.`)
    return ''
  })
  return [...rest.split(',').filter(Boolean).map((token) => TEXT[token] ?? token), ...points].join(' ')
}

/** The discount, price and gift marks of a sale, each with its reason in words. */
export function saleMarkNotes(order: Order): { label: 'Diskon' | 'Harga' | 'Hadiah'; text: string }[] {
  return ([
    ['Diskon', order.discountWarningReason],
    ['Harga', order.priceWarningReason],
    ['Hadiah', order.giftWarningReason],
  ] as const).flatMap(([label, reason]) => (reason ? [{ label, text: saleMarkText(reason) }] : []))
}

type Line = Order['items'][number]

export const hasToken = (reason: string | null | undefined, token: string) => !!reason && reason.split(',').includes(token)

export const isMarkedGift = (line: Line) => !!line.markReason?.split(',').some((token) => token.startsWith('gift_'))

/** Rupiah below the list price (negative: above it) for the whole line; null when the line has no list price. */
export function lineDifference(line: Line): number | null {
  return line.listPrice == null ? null : Math.round(line.listPrice * line.quantity - line.subtotal)
}

/** A line that should have a difference, but has no price to compare with. */
function hasUnknownPrice(order: Order): boolean {
  if (order.items.some((line) => line.listPrice == null
    && (hasToken(line.markReason, 'not_in_price_list') || hasToken(line.markReason, 'bundle_price_differs')))) return true
  // An older sale has this mark on the sale only, not on a line.
  return hasToken(order.priceWarningReason, 'not_in_price_list') && !order.items.some((l) => hasToken(l.markReason, 'not_in_price_list'))
}

/** What the marked lines of a sale add up to. Lower, higher and the value of the gifts are never netted. */
export function saleDifference(order: Order): { lower: number; higher: number; gift: number; unknown: boolean } {
  // The pieces of one bundle are one price, so they are summed before they count as lower or higher. The items of a
  // group that is no bundle are compared one by one and are not netted.
  const bundles = new Map<number, number>()
  const amounts: number[] = []
  let gift = 0
  let unknown = hasUnknownPrice(order)
  for (const line of order.items) {
    const difference = lineDifference(line)
    const group = line.bundleGroup ?? 0
    if (difference !== null) {
      if (group > 0 && hasToken(line.markReason, 'bundle_price_differs')) bundles.set(group, (bundles.get(group) ?? 0) + difference)
      else amounts.push(difference)
    }
    if (isMarkedGift(line)) {
      if (line.giftListPrice == null) unknown = true
      else gift += Math.round(line.giftListPrice * line.quantity)
    }
  }
  if (hasToken(order.priceWarningReason, 'replaces_marked_sale')) amounts.push(-(order.correctionAmount ?? 0))
  const all = [...amounts, ...bundles.values()]
  return {
    lower: all.reduce((sum, n) => sum + Math.max(n, 0), 0),
    higher: all.reduce((sum, n) => sum + Math.max(-n, 0), 0),
    gift,
    unknown,
  }
}

/**
 * The lines that carry the sentence about a group that is no bundle: the first compared line of each such group.
 * `bundle_invalid` is a mark of the whole sale, so a group counts only when one of its lines was compared with the
 * price of the single item (a valid bundle is not).
 */
export function firstKeptLines(order: Order): ReadonlySet<number> {
  const first = new Map<number, number>()
  if (!hasToken(order.discountWarningReason, 'bundle_invalid')) return new Set()
  order.items.forEach((line, i) => {
    const group = line.bundleGroup ?? 0
    const compared = line.listPrice != null || hasToken(line.markReason, 'not_in_price_list')
    if (group > 0 && compared && !hasToken(line.markReason, 'bundle_price_differs') && !first.has(group)) first.set(group, i)
  })
  return new Set(first.values())
}

/** Whether the price and gift marks of a sale still wait for a second person; null when it has no such mark. */
export function checkState(order: Order): 'open' | 'checked' | 'cancelled' | null {
  if (!order.priceWarningReason && !order.giftWarningReason) return null
  if (order.markCheck) return 'checked'
  return order.status === 'cancelled' ? 'cancelled' : 'open'
}

const CHECK_STATE = { open: 'Belum dicek', checked: 'Sudah dicek', cancelled: 'Dibatalkan' } as const

/** The compared lines of a sale and the marked gifts without a value, as one export cell. */
function listPriceCell(order: Order): string {
  return order.items.flatMap((line) => {
    const item = `${line.productName} ${line.variantSize}`.trim()
    // Named, so that the sum of the gift values is not read as complete.
    const gift = isMarkedGift(line) && line.giftListPrice == null ? [`${item}: nilai hadiah tidak diketahui`] : []
    if (!order.priceWarningReason) return gift
    if (line.listPrice != null) {
      // The price of a bundle piece is its share of the bundle price, not the list price of the item.
      const share = hasToken(line.markReason, 'bundle_price_differs') ? 'bagian bundle ' : ''
      return [...gift, `${item}: ${share}${line.quantity} x ${line.listPrice}, dijual ${line.price}`]
    }
    if (hasToken(line.markReason, 'not_in_price_list')) return [...gift, `${item}: tidak ada di daftar harga`]
    return hasToken(line.markReason, 'bundle_price_differs') ? [...gift, `${item}: selisih tidak diketahui`] : gift
  }).join('; ')
}

/** The mark columns of the sales export. An amount is a number, and empty without its mark or when it is not known. */
export function saleMarkCsv(order: Order) {
  const { lower, higher, gift } = saleDifference(order)
  const price = !!order.priceWarningReason
  const unknown = hasUnknownPrice(order)
  // With a line that cannot be compared, only an amount that was found is written, never a zero.
  const priceAmount = (amount: number) => (price && (amount > 0 || !unknown) ? amount : '')
  const giftKnown = !!order.giftWarningReason && order.items.some((line) => isMarkedGift(line) && line.giftListPrice != null)
  const state = checkState(order)
  return {
    Tanda: saleMarkNotes(order).map(({ label, text }) => `${label}: ${text}`).join('; '),
    'Status Cek': state ? CHECK_STATE[state] : '',
    'Harga Daftar': listPriceCell(order),
    'Lebih Rendah dari Daftar': priceAmount(lower),
    'Lebih Tinggi dari Daftar': priceAmount(higher),
    'Nilai Hadiah Bertanda': giftKnown ? gift : '',
    'Dicek Oleh': order.markCheck?.checkedByName ?? '',
    'Waktu Dicek': csvDateTime(order.markCheck?.checkedAt),
    'Alasan Cek': order.markCheck?.note ?? '',
  }
}

/** A tablet can be without contact this long, so it can still hold a price that ended within it. */
const TABLET_OFFLINE_MS = 12 * 3_600_000

/** For a line sold at an earlier list price: until when it was valid, and what the sale time says about it. */
export function oldPriceNote(order: Order, line: Line): string | null {
  if (!hasToken(line.markReason, 'older_list_price') || !line.oldPriceUntil) return null
  const until = parseISO(line.oldPriceUntil)
  const after = saleTimeOf(order).getTime() - until.getTime()
  const note = `Harga lama, berlaku sampai ${format(until, 'd MMM yyyy HH:mm', { locale: idLocale })}.`
  if (after < 0) return `${note} Menurut jam tablet, barang dijual sebelum harga berubah.`
  return after <= TABLET_OFFLINE_MS ? `${note} Tablet mungkin belum memuat harga baru.` : note
}

/** Sent after a check (or the news that someone else was first), for the number of open marks. */
export const SALE_MARKS_CHANGED = 'mandalika:sale-marks-changed'

const CHECK_FIRST = 'Cek dulu apakah perubahan sudah tersimpan sebelum mengulang.'

export type SaleCheckFailure = { ok: false; conflict: boolean; reload: boolean; message: string }

/**
 * Close the price and gift marks of a sale. `conflict`: the sale is no longer open. `reload`: the sale must be loaded
 * again, after a conflict and when it is not known whether the check was saved.
 */
export async function submitSaleCheck(
  api: Pick<Api, 'checkSaleMarks'>, id: string, note: string,
): Promise<{ ok: true } | SaleCheckFailure> {
  try {
    await api.checkSaleMarks(id, note.trim())
    return { ok: true }
  } catch (e: unknown) {
    if (e instanceof ApiError && !isAmbiguousFailure(e) && e.message) {
      return { ok: false, conflict: e.status === 409, reload: e.status === 409, message: e.message }
    }
    // The words for a request without an answer already ask to look first; those for a server fault do not.
    const said = e instanceof ApiError && e.message ? e.message : 'Tidak ada jawaban dari server.'
    const message = said.includes(CHECK_FIRST) ? said : `${said} ${CHECK_FIRST}`
    return { ok: false, conflict: false, reload: true, message }
  }
}

/** The values of the list's "Tanda" filter. */
export const SALE_MARKS = [
  ['open', 'Belum dicek'],
  ['checked', 'Sudah dicek'],
  ['discount', 'Diskon perlu dicek'],
  ['price', 'Harga beda dari daftar'],
  ['gift', 'Hadiah perlu dicek'],
] as const
