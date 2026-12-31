import { useEffect } from 'react'
import type { ErpOutboxList } from '@mandalika/api'
import { api } from '../../api'
import { badgeCount } from '../../hooks/badgeCount'
import { usePolledQuery } from '../../hooks/usePolledQuery'

/** Fired after a retry or a relay run so the sidebar badge refreshes at once. */
export const ERP_OUTBOX_CHANGED = 'mandalika:erp-outbox-changed'
const BADGE_POLL_MS = 60_000

/** ERP documents that need a look: given up on (`dead`), held, and waiting too long (`late`). */
export interface ErpWaitingCounts { dead: number; held: number; late: number; keyRefused: boolean }

const NONE: ErpWaitingCounts = { dead: 0, held: 0, late: 0, keyRefused: false }

/** The server decides what is late. With a refused key every pending and sending document is waiting for a person. */
export function erpWaitingCounts(r: ErpOutboxList): ErpWaitingCounts {
  const keyRefused = r.waiting?.keyRefused ?? false
  return {
    dead: r.counts?.dead ?? 0,
    held: r.counts?.held ?? 0,
    late: keyRefused ? (r.counts?.pending ?? 0) + (r.counts?.sending ?? 0) : r.waiting?.lateCount ?? 0,
    keyRefused,
  }
}

/** The same list call as the screen, one row; only the counts and the waiting state are read. */
export function useErpWaiting(enabled: boolean): ErpWaitingCounts | null {
  const q = usePolledQuery<ErpWaitingCounts>(
    () => (enabled
      ? api.listErpOutbox({ status: 'dead', page: 1, limit: 1 }).then(erpWaitingCounts)
      : Promise.resolve(NONE)),
    [enabled],
    BADGE_POLL_MS,
    { retryFast: true },
  )
  const { refetch } = q
  useEffect(() => {
    const onChange = () => { void refetch() }
    window.addEventListener(ERP_OUTBOX_CHANGED, onChange)
    return () => window.removeEventListener(ERP_OUTBOX_CHANGED, onChange)
  }, [refetch])
  return badgeCount(q, NONE)
}
