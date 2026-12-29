import type { LocalReceipt } from '@mandalika/sync'
import { queuedTimeText } from '../lib/queuedSales'
import { formatRupiah } from './pricing'

// After a sudden stop nothing tells the cashier whether the last sale was saved. The tablet remembers the sale whose
// success view it showed; a newer receipt at the next start was saved without the cashier seeing it.

export const lastSaleShownKey = (outletId: string) => `mandalika.pos.lastSaleShown.${outletId}`

export type LastSaleCheck = { kind: 'none' } | { kind: 'baseline'; uuid: string } | { kind: 'notice'; receipt: LocalReceipt }

/** `receipts` is newest first; `shown` is the stored marker, null on a tablet that never had one. */
export function checkLastSale(receipts: readonly LocalReceipt[], shown: string | null, now: number): LastSaleCheck {
  // A receipt dated after now (a wrong clock) would stay "newest" for ever and repeat the notice.
  const newest = receipts.find((r) => !(Date.parse(r.capturedAt) > now))
  if (shown === null) return { kind: 'baseline', uuid: newest?.orderUuid ?? '' }
  if (!newest || newest.orderUuid === shown) return { kind: 'none' }
  return { kind: 'notice', receipt: newest }
}

export function lastSaleNoticeText(r: LocalReceipt, now: number): string {
  const parts = [r.orderNumber, typeof r.quotedTotal === 'number' ? formatRupiah(r.quotedTotal) : '', queuedTimeText(r.capturedAt, now)]
  return `Penjualan terakhir sudah tersimpan: ${parts.filter(Boolean).join(' · ')}`
}
