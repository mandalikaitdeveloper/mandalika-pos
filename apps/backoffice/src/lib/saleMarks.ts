import type { Order } from '@mandalika/api'

/** Words for every reason a sale can be marked with (orders.discount/price/gift warning reasons). */
const TEXT: Record<string, string> = {
  list_price_differs: 'Harga jual berbeda dari daftar harga saat transaksi diterima server. Bisa terjadi bila tablet belum menerima harga baru.',
  not_in_price_list: 'Barang atau ukuran ini tidak ada di daftar harga saat transaksi diterima server.',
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

/** The values of the list's "Tanda" filter. */
export const SALE_MARKS = [
  ['discount', 'Diskon perlu dicek'],
  ['price', 'Harga beda dari daftar'],
  ['gift', 'Hadiah perlu dicek'],
] as const
