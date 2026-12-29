import { useEffect } from 'react'
import { getKV, type LocalReceipt } from '@mandalika/sync'
import { useToast } from '../components/ui'
import { checkLastSale, lastSaleNoticeText, lastSaleShownKey } from './lastSaleNotice'

const NOTICE_MS = 8000

/** Says once, at start, that the last sale was saved when its success view was never shown; `shownOrderId` is the sale on the success view. */
export function useLastSaleNotice({ outletId, receipts, shownOrderId }: {
  outletId: string
  receipts: () => readonly LocalReceipt[]
  shownOrderId: string | null
}): void {
  const { showToast } = useToast()

  useEffect(() => {
    if (!outletId) return
    const key = lastSaleShownKey(outletId)
    const now = Date.now()
    const check = checkLastSale(receipts(), getKV().get(key), now)
    if (check.kind === 'baseline') getKV().set(key, check.uuid)
    if (check.kind !== 'notice') return
    // Null = a warning was on screen and this toast was dropped: keep the marker, so the next start says it.
    const shown = showToast(lastSaleNoticeText(check.receipt, now), { tone: 'info', duration: NOTICE_MS })
    if (shown !== null) getKV().set(key, check.receipt.orderUuid)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per start and outlet
  }, [outletId])

  useEffect(() => {
    if (outletId && shownOrderId) getKV().set(lastSaleShownKey(outletId), shownOrderId)
  }, [outletId, shownOrderId])
}
