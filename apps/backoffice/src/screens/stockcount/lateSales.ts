import type { StockCount, StockCountLateSale } from '@mandalika/api'
import type { NavUser } from '../../lib/navAccess'

/** Fired after marks may have appeared or been resolved, so the counter is read again. */
export const LATE_SALES_CHANGED = 'mandalika:late-sales-changed'
export const notifyLateSalesChanged = () => window.dispatchEvent(new Event(LATE_SALES_CHANGED))

/** The most marks one close request takes. */
export const MAX_CLOSE = 200

/** Who may count stock, and so sees and settles the late sales of a count. */
export function canCountStock(user: NavUser | null): boolean {
  if (!user) return false
  return user.role === 'admin' || (user.permissions ?? []).includes('manage_stock_count')
}

export const saleLineKey = (s: { productId: string; variantSize: string }) => `${s.productId}|${s.variantSize}`

const isOpen = (s: StockCountLateSale) => !s.resolution

/** The count lines with a late sale still to look at. A server without the marks sends none. */
export function openLateSaleLines(sc: Pick<StockCount, 'lateSales'>): Set<string> {
  return new Set((sc.lateSales ?? []).filter(isOpen).map(saleLineKey))
}

export type LateGroup = 'sale' | 'return' | 'receipt'

/** What was stored late. A server that sends no kind marks sales and, with a transferId, receipts. */
export function lateGroup(s: StockCountLateSale): LateGroup {
  if (s.transferId) return 'receipt'
  return s.kind === 'refund' || s.kind === 'void' ? 'return' : 'sale'
}

export function lateSaleLabel(s: StockCountLateSale): string {
  if (s.transferId) return `Terima ${s.orderNumber ?? 'transfer'}`
  const number = s.orderNumber ?? '—'
  if (s.kind === 'refund') return `Refund ${number}`
  return s.kind === 'void' ? `Batal ${number}` : number
}

const LATE_AFTER = 'sebelum barang dihitung, tetapi baru masuk sesudahnya, jadi stoknya mungkin'
const LATE_ACTION = 'Hitung ulang baris ini, atau tutup tanda bila stok sudah benar.'
const LATE_TEXT: Record<LateGroup, string> = {
  sale: `Penjualan ini terjadi ${LATE_AFTER} terpotong dua kali. ${LATE_ACTION}`,
  return: `Refund atau pembatalan ini dibuat ${LATE_AFTER} tercatat dua kali. ${LATE_ACTION}`,
  receipt: `Penerimaan transfer ini dikonfirmasi ${LATE_AFTER} tercatat dua kali. ${LATE_ACTION}`,
}

/** The advice above the open marks. Mixed kinds go wrong in different directions, so none is named. */
export function lateAdvice(open: StockCountLateSale[]): string | null {
  const groups = new Set(open.map(lateGroup))
  if (groups.size === 0) return null
  const [only] = groups
  return groups.size === 1 ? LATE_TEXT[only] : `Data ini terjadi ${LATE_AFTER} tidak tepat. ${LATE_ACTION}`
}

/** What closing the marks of a line says; "penjualan" only when every one of them is a sale. */
export function closeConsequence(sales: StockCountLateSale[], closes: string[]): string {
  const others = sales.some((s) => lateGroup(s) !== 'sale' && closes.includes(s.movementId))
  return `${closes.length} ${others ? 'catatan' : 'penjualan'} di baris ini ditandai selesai. Stok tidak berubah; lakukan bila stok sudah benar.`
}

export interface LateSaleRow {
  sale: StockCountLateSale
  productName: string
  /** On the first open row of a line: the open marks of that line, closed together. */
  closes: string[] | null
}

/** One row per sale, the sales of a line together, in the order of the count's lines. */
export function lateSaleRows(sc: Pick<StockCount, 'lateSales' | 'items'>): LateSaleRow[] {
  const sales = sc.lateSales ?? []
  const order = new Map(sc.items.map((it, n) => [saleLineKey(it), n]))
  const names = new Map(sc.items.map((it) => [saleLineKey(it), it.productName]))
  const rank = (s: StockCountLateSale) => order.get(saleLineKey(s)) ?? sc.items.length
  const offered = new Set<string>()
  return [...sales]
    .sort((a, b) => rank(a) - rank(b) || saleLineKey(a).localeCompare(saleLineKey(b)))
    .map((sale) => {
      const key = saleLineKey(sale)
      const first = isOpen(sale) && !offered.has(key)
      if (first) offered.add(key)
      return {
        sale,
        productName: names.get(key) ?? '—',
        closes: first ? sales.filter((s) => isOpen(s) && saleLineKey(s) === key).map((s) => s.movementId) : null,
      }
    })
}

export function lateSaleStatus(s: StockCountLateSale): string {
  if (s.resolution === 'recounted') return 'Sudah dihitung ulang'
  if (s.resolution === 'closed') return `Ditutup: ${s.note ?? ''} (${s.resolvedByName ?? '-'})`
  return 'Perlu hitung ulang'
}
