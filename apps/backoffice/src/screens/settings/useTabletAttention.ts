import { api } from '../../api'
import { badgeCount } from '../../hooks/badgeCount'
import { usePolledQuery } from '../../hooks/usePolledQuery'
import { countedTablets } from './tabletPosView'

const BADGE_POLL_MS = 5 * 60_000

/**
 * The same list call as Pengaturan > Tablet POS, in the caller's scope. The outlet rides the request header,
 * so `outletId` is a dependency only.
 */
export function useTabletAttention(enabled: boolean, outletId: string | null): number | null {
  const q = usePolledQuery<number>(
    () => (enabled ? api.listPosDevices().then((r) => countedTablets(r.devices)) : Promise.resolve(0)),
    [enabled, outletId],
    BADGE_POLL_MS,
    { retryFast: true },
  )
  return badgeCount(q, 0)
}
