import { useEffect } from 'react'
import { getKV, type LocalReceipt } from '@mandalika/sync'
import { useToast } from '../components/ui'
import { lastSaleShownKey, sayLastSale } from './lastSaleNotice'

/** Says once, at start, that the last sale was saved when its success view was never shown; `shownOrderId` is the sale on the success view. */
export function useLastSaleNotice({ outletId, receipts, shownOrderId }: {
  outletId: string
  receipts: () => readonly LocalReceipt[]
  shownOrderId: string | null
}): void {
  const { showToast } = useToast()

  useEffect(() => {
    if (outletId) sayLastSale(getKV(), outletId, receipts(), showToast, Date.now())
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per start and outlet
  }, [outletId])

  useEffect(() => {
    if (outletId && shownOrderId) getKV().set(lastSaleShownKey(outletId), shownOrderId)
  }, [outletId, shownOrderId])
}
