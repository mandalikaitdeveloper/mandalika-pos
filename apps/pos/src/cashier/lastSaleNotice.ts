import type { KV, LocalReceipt } from '@mandalika/sync'
import type { ToastController } from '../components/ui/toastController'
import { queuedTimeText } from '../lib/queuedSales'
import { highestUsedSeq, NUMBER_RE } from './orderRef'
import { formatRupiah } from './pricing'

// After a sudden stop nothing tells the cashier whether the last sale was saved. The tablet remembers the sale whose
// success view it showed; a newer receipt at the next start was saved without the cashier seeing it.

export const lastSaleShownKey = (outletId: string) => `mandalika.pos.lastSaleShown.${outletId}`

export type LastSaleCheck = { kind: 'none' } | { kind: 'baseline'; uuid: string } | { kind: 'notice'; receipt: LocalReceipt }

const NOTICE_MS = 8000

/** The last sale made: the highest receipt number of the device part that the newest receipt by time carries. The
 *  number only goes up, so a corrected clock between two sales does not change which one is last. */
function lastSale(receipts: readonly LocalReceipt[], now: number): LocalReceipt | undefined {
  // A receipt dated after now (a wrong clock) must not pick the device part for ever.
  const newest = receipts.find((r) => !(Date.parse(r.capturedAt) > now))
  const dev = newest && NUMBER_RE.exec(newest.orderNumber)?.[1]
  if (!dev) return newest
  const top = highestUsedSeq(dev, receipts.map((r) => r.orderNumber))
  return receipts.find((r) => highestUsedSeq(dev, [r.orderNumber]) === top)
}

/** `receipts` is newest first; `shown` is the stored marker, null on a tablet that never had one. */
export function checkLastSale(receipts: readonly LocalReceipt[], shown: string | null, now: number): LastSaleCheck {
  const newest = lastSale(receipts, now)
  if (shown === null) return { kind: 'baseline', uuid: newest?.orderUuid ?? '' }
  if (!newest || newest.orderUuid === shown) return { kind: 'none' }
  return { kind: 'notice', receipt: newest }
}

/** The start check: notes or says the last sale. Tone `ok`, so the toast of a product tap (`info`) cannot replace it. */
export function sayLastSale(kv: Pick<KV, 'get' | 'set'>, outletId: string, receipts: readonly LocalReceipt[], showToast: ToastController['show'], now: number): void {
  const key = lastSaleShownKey(outletId)
  const check = checkLastSale(receipts, kv.get(key), now)
  if (check.kind === 'baseline') kv.set(key, check.uuid)
  if (check.kind !== 'notice') return
  // Null = a warning was on screen and this toast was dropped: keep the marker, so the next start says it.
  const shown = showToast(lastSaleNoticeText(check.receipt, now), { tone: 'ok', duration: NOTICE_MS })
  if (shown !== null) kv.set(key, check.receipt.orderUuid)
}

export function lastSaleNoticeText(r: LocalReceipt, now: number): string {
  const parts = [r.orderNumber, typeof r.quotedTotal === 'number' ? formatRupiah(r.quotedTotal) : '', queuedTimeText(r.capturedAt, now)]
  return `Penjualan terakhir sudah tersimpan: ${parts.filter(Boolean).join(' · ')}`
}
