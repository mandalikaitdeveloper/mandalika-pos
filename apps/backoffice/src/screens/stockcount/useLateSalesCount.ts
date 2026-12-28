import { useEffect } from 'react'
import { api } from '../../api'
import { usePolledQuery } from '../../hooks/usePolledQuery'
import { LATE_SALES_CHANGED } from './lateSales'

const BADGE_POLL_MS = 60_000

/**
 * Count lines with a late sale still to look at, in the caller's scope. The outlet rides the request header,
 * so `outletId` is a dependency only. An answer that is not a number (an older server) counts as none.
 */
export function useLateSalesCount(enabled: boolean, outletId: string | null): number {
  const q = usePolledQuery<number>(
    () => (enabled ? api.getOpenLateSaleCount() : Promise.resolve(0)),
    [enabled, outletId],
    BADGE_POLL_MS,
  )
  const { refetch } = q
  useEffect(() => {
    const onChange = () => { void refetch() }
    window.addEventListener(LATE_SALES_CHANGED, onChange)
    return () => window.removeEventListener(LATE_SALES_CHANGED, onChange)
  }, [refetch])
  return typeof q.data === 'number' ? q.data : 0
}
