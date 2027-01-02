/*
 * Pure pieces of the "Pilih laporan" page: the three groups of reports, what a report page prints under its title,
 * and the label of a chooser link.
 */
import { format, isValid, parse } from 'date-fns'
import { id as idLocale } from 'date-fns/locale'
import type { RouteTab } from '../../lib/router/routes'

export interface ReportGroup {
  title: string
  /** The report tab keys in the order they are listed. */
  keys: readonly string[]
}

export const REPORT_GROUPS: readonly ReportGroup[] = [
  { title: 'Operasional outlet', keys: ['orders', 'shifts', 'refund', 'voids', 'oversell'] },
  { title: 'Analisis penjualan', keys: ['export', 'compare', 'weekly', 'sales', 'peak'] },
  { title: 'Promosi dan produk', keys: ['grants', 'codeReport', 'bundles'] },
]

// Include old menu names and terms staff use when looking for a report.
const aliases: Record<string, string> = {
  orders: 'order kasir pelanggan nota',
  export: 'qris unduh data ekspor pembayaran csv transaksi refund tunai kartu transfer',
  weekly: 'target mingguan botol',
  voids: 'void batal',
  codeReport: 'voucher kupon',
  oversell: 'stok negatif selisih persediaan',
  grants: 'bonus hadiah promo',
  bundles: 'paket bundel',
  peak: 'jam sibuk puncak',
  sales: 'tenaga penjual',
  shifts: 'sif',
  refund: 'retur pengembalian uang',
  compare: 'tren pertumbuhan',
}

export const reportDescriptions: Record<string, string> = {
  orders: 'Cek struk dan pembayaran.',
  shifts: 'Periksa jam kerja dan saldo kasir.',
  refund: 'Lihat nilai dan alasan pengembalian dana.',
  voids: 'Tinjau transaksi yang dibatalkan dan alasannya.',
  oversell: 'Cek stok kurang dan varian yang tidak ditemukan.',
  export: 'Lihat omzet per metode bayar dan unduh CSV.',
  compare: 'Lihat perubahan omzet dan jumlah transaksi.',
  weekly: 'Cek target dan jumlah botol terjual tiap outlet.',
  sales: 'Cek penjualan dan ulasan tiap anggota tim.',
  peak: 'Temukan hari dan jam dengan transaksi terbanyak.',
  grants: 'Lihat hadiah yang diterima pelanggan.',
  codeReport: 'Lihat penggunaan kode dan total potongan harga.',
  bundles: 'Lihat jumlah paket terjual dan omzet tiap paket.',
}

export interface ChooserGroup {
  title: string
  tabs: readonly RouteTab[]
}

/** The groups with only the reports this user may open (`tabs` is already permission-filtered); an empty group is left out. */
export function chooserGroups(tabs: readonly RouteTab[], search = ''): ChooserGroup[] {
  const term = search.trim().toLocaleLowerCase('id')
  const allowed = new Map(tabs.map(t => [t.key, t]))
  return REPORT_GROUPS.map(({ title, keys }) => ({
    title,
    tabs: keys.flatMap(key => {
      const tab = allowed.get(key)
      if (!tab) return []
      return [title, tab.label, reportDescriptions[key], aliases[key]].some(
        text => text?.toLocaleLowerCase('id').includes(term),
      ) ? [tab] : []
    }),
  })).filter(g => g.tabs.length > 0)
}

/** The open numbers a chooser link can carry; null = could not be loaded. */
export interface ChooserCounts {
  oversell: number | null
  saleMarks: number | null
}

/** The chooser link text: Stok Minus and Transaksi carry their open count ("Stok Minus (3)", "Transaksi (2 belum dicek)"),
 *  or "?" when it could not be loaded. */
export function chooserLabel(tab: RouteTab, { oversell, saleMarks }: ChooserCounts): string {
  if (tab.key === 'oversell' && oversell !== 0) return `${tab.label} (${oversell ?? '?'})`
  if (tab.key === 'orders' && saleMarks !== 0) return `${tab.label} (${saleMarks ?? '?'} belum dicek)`
  return tab.label
}

const day = (value: string): Date | null => {
  const d = parse(value, 'yyyy-MM-dd', new Date(0))
  return isValid(d) ? d : null
}

/** "5 Desember 2026", "8 November – 5 Desember 2026" (the year shows on both ends only when they differ). '' when a day is not a date. */
export function reportRangeLabel(from: string, to: string): string {
  const a = day(from)
  const b = day(to)
  if (!a || !b) return ''
  const f = (d: Date, pattern: string) => format(d, pattern, { locale: idLocale })
  if (from === to) return f(b, 'd MMMM yyyy')
  const sameYear = a.getFullYear() === b.getFullYear()
  return `${f(a, sameYear ? 'd MMMM' : 'd MMMM yyyy')} – ${f(b, 'd MMMM yyyy')}`
}
