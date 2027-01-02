import { useEffect } from 'react'
import { api } from '../../api'
import { badgeCount } from '../../hooks/badgeCount'
import { usePolledQuery } from '../../hooks/usePolledQuery'
import { SALE_MARKS_CHANGED } from '../../lib/saleMarks'

const BADGE_POLL_MS = 60_000

/**
 * Sales in the caller's scope whose price or gift marks nobody has checked yet. The outlet rides the request
 * header, so `outletId` is a dependency only (switching outlets refetches). Null when it could not be loaded.
 */
export function useOpenSaleMarks(enabled: boolean, outletId: string | null): number | null {
  const q = usePolledQuery<number>(
    () => (enabled ? api.getOpenSaleMarkCount() : Promise.resolve(0)),
    [enabled, outletId],
    BADGE_POLL_MS,
    { retryFast: true },
  )
  const { refetch } = q
  useEffect(() => {
    const onChange = () => { void refetch() }
    window.addEventListener(SALE_MARKS_CHANGED, onChange)
    return () => window.removeEventListener(SALE_MARKS_CHANGED, onChange)
  }, [refetch])
  return badgeCount(q, 0)
}
