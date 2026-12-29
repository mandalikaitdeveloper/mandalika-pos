import { useEffect } from 'react'
import type { User } from '@mandalika/api'
import { getKV, type KV } from '@mandalika/sync'
import { authStore } from '../api'
import { announceOtaOutlet } from '../otaUpdate'
import { readBinding, type TerminalState } from '../terminalBinding'

// Both sources are needed: right after a first sign-in the binding may not be readable yet, and a
// signed-out or mismatched tablet has no active outlet but is still bound to one.
const otaOutletId = (activeOutletId: string | null, kv: KV) => activeOutletId ?? readBinding(kv)?.outletId ?? null

/** Keep the updater told which outlet this tablet belongs to, once the session is restored. */
export function useOtaOutlet(ready: boolean, user: User | null, terminalState: TerminalState | null): void {
  useEffect(() => {
    if (!ready) return
    void announceOtaOutlet(otaOutletId(authStore.outletId, getKV()))
  }, [ready, user, terminalState])
}
