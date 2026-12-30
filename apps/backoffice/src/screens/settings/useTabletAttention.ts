import type { PosDevice } from '@mandalika/api'
import { api } from '../../api'
import { usePolledQuery } from '../../hooks/usePolledQuery'

const BADGE_POLL_MS = 5 * 60_000

/** Tablets in the number to look at; the server decides which (an old or closed outlet's mark is left out). */
export const countedTablets = (devices: readonly PosDevice[] | undefined): number =>
  (devices ?? []).filter((d) => d.attentionCounted === true).length

/**
 * The same list call as Pengaturan > Tablet POS, in the caller's scope. The outlet rides the request header,
 * so `outletId` is a dependency only.
 */
export function useTabletAttention(enabled: boolean, outletId: string | null): number {
  const q = usePolledQuery<number>(
    () => (enabled ? api.listPosDevices().then((r) => countedTablets(r.devices)) : Promise.resolve(0)),
    [enabled, outletId],
    BADGE_POLL_MS,
  )
  return q.data ?? 0
}
