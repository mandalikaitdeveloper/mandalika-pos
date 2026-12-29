import { useEffect } from 'react'
import { probeApiHost } from '../api'
import { startOtaPeriodicCheck } from '../otaUpdate'

/** A tablet can stay open for days: ask for updates while it does, once the app has started. */
export function useOtaPeriodicCheck(ready: boolean): void {
  useEffect(() => (ready ? startOtaPeriodicCheck(probeApiHost) : undefined), [ready])
}
