import { useEffect } from 'react'
import { api } from '../../api'
import { usePolledQuery } from '../../hooks/usePolledQuery'
import { LATE_SALES_CHANGED } from './lateSales'

const BADGE_POLL_MS = 60_000

/**
 * Count lines with a late sale still to look at, in the caller's scope. The outlet rides the request header,
 * so `outletId` is a dependency only. An answer that is not a number (an older server) counts as none.
 * `count` is null when nothing could be loaded; `known` is true once a number or such an answer has arrived.
 */
export function useLateSalesCount(enabled: boolean, outletId: string | null): { count: number | null; known: boolean } {
  const q = usePolledQuery<number>(
    () => (enabled ? api.getOpenLateSaleCount() : Promise.resolve(0)),
    [enabled, outletId],
    BADGE_POLL_MS,
    { retryFast: true },
  )
  const { refetch } = q
  useEffect(() => {
    const onChange = () => { void refetch() }
    window.addEventListener(LATE_SALES_CHANGED, onChange)
    return () => window.removeEventListener(LATE_SALES_CHANGED, onChange)
  }, [refetch])
  if (typeof q.data === 'number') return { count: q.data, known: true }
  if (q.error) return { count: null, known: false }
  return { count: 0, known: !q.loading }
}
