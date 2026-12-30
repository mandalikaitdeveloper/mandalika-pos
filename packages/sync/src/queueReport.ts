/** Data the tablet has not sent yet, as the version poll reports it. 'unknown' = the queue could not be read. */
export type QueueReport = { count: number; oldestAgeSec: number } | { count: 'unknown' }

// The limits the server accepts; a report outside them is dropped whole.
const MAX_COUNT = 100_000
const MAX_AGE_SEC = 31_622_400 // 366 days

/** What still has to be sent. The age is measured on this tablet's own clock, so a clock that is merely wrong does
 *  no harm; one corrected while an item waits shows in the age until that item is sent. */
export function queueReport(pending: readonly { clientCreatedAt: string }[], nowMs: number): { count: number; oldestAgeSec: number } {
  let oldestMs = nowMs
  for (const item of pending) {
    const at = Date.parse(item.clientCreatedAt)
    if (at < oldestMs) oldestMs = at // an unreadable time (NaN) is never older
  }
  return {
    count: Math.min(pending.length, MAX_COUNT),
    oldestAgeSec: Math.min(Math.floor((nowMs - oldestMs) / 1000), MAX_AGE_SEC),
  }
}
