import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, errorText } from '@mandalika/api'

export interface PolledQuery<T> {
  data: T | undefined
  error: string | null
  loading: boolean
  refetch: () => Promise<void>
}

/** The first wait of `retryFast`; each further failure doubles it. */
const RETRY_FIRST_MS = 15_000

/** No answer, a timeout, a busy or a broken server: the next try may well succeed. A refusal stays one. */
const mayPass = (e: unknown): e is ApiError => e instanceof ApiError && (e.status === 0 || e.status === 429 || e.status >= 500)

/**
 * Polling replacement for Firestore `onSnapshot`: runs `fetcher` on mount and
 * every `intervalMs` while the tab is visible. `deps` re-run the fetch when
 * they change (e.g. active outlet switch). Errors are surfaced, not thrown.
 *
 * `retryFast` is for cheap reads with a long interval (menu badges, the choices of a form), never for a report:
 * after a failure that may pass it tries again after 15, 30, 60 seconds and so on while that is shorter than the
 * interval, never before the server's Retry-After, and again when the tab becomes visible.
 */
export function usePolledQuery<T>(
  fetcher: () => Promise<T>,
  deps: ReadonlyArray<unknown> = [],
  intervalMs = 12000,
  { retryFast = false }: { retryFast?: boolean } = {},
): PolledQuery<T> {
  const [data, setData] = useState<T | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const fetcherRef = useRef(fetcher)
  fetcherRef.current = fetcher
  const generation = useRef(0)
  const request = useRef(0)
  const active = useRef(false)
  const retry = useRef<{ failures: number; due: boolean; notBefore: number; timer?: ReturnType<typeof setTimeout> }>(
    { failures: 0, due: false, notBefore: 0 },
  )

  const run = useCallback(async (owner: number) => {
    // A queued interval callback from a cleaned-up effect must not start work.
    if (!active.current || owner !== generation.current) return
    const token = ++request.current
    clearTimeout(retry.current.timer)
    retry.current.due = false
    const mayPublish = () => active.current && owner === generation.current && token === request.current
    try {
      const r = await fetcherRef.current()
      if (mayPublish()) {
        setData(r)
        setError(null)
        retry.current.failures = 0
      }
    } catch (e: unknown) {
      if (!mayPublish()) return
      setError(errorText(e, 'Gagal memuat data.'))
      if (!retryFast || !mayPass(e)) {
        retry.current.failures = 0
        return
      }
      const pause = e.retryAfterMs ?? 0
      const wait = Math.max(RETRY_FIRST_MS * 2 ** retry.current.failures, pause)
      retry.current.failures += 1
      retry.current.due = true
      retry.current.notBefore = Date.now() + pause
      // A wait as long as the interval is the interval's own job.
      if (wait < intervalMs) {
        retry.current.timer = setTimeout(() => {
          if (document.visibilityState === 'visible') void run(owner)
        }, wait)
      }
    } finally {
      if (mayPublish()) setLoading(false)
    }
    // Callers give a fixed interval and option, so the first render's values stay right.
    // eslint-disable-next-line react-hooks/exhaustive-deps, react-doctor/exhaustive-deps
  }, [])

  useEffect(() => {
    const owner = ++generation.current
    active.current = true
    // Clear data from the previous deps (e.g. the prior outlet) so a context
    // switch shows the loading skeleton instead of stale numbers from another
    // scope. The interval poll keeps deps stable, so it stays stale-while-revalidate.
    setData(undefined)
    setError(null)
    setLoading(true)
    void run(owner)
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void run(owner)
    }, intervalMs)
    const onVisible = () => {
      if (document.visibilityState === 'visible' && retry.current.due && Date.now() >= retry.current.notBefore) void run(owner)
    }
    if (retryFast) document.addEventListener('visibilitychange', onVisible)
    return () => {
      active.current = false
      ++generation.current
      clearInterval(id)
      if (retryFast) document.removeEventListener('visibilitychange', onVisible)
      clearTimeout(retry.current.timer)
      retry.current = { failures: 0, due: false, notBefore: 0 }
    }
    // `deps` is a caller-forwarded array, not an inline literal, so neither
    // linter can statically check it — intentional for a generic polling hook.
    // eslint-disable-next-line react-hooks/exhaustive-deps, react-doctor/exhaustive-deps
  }, deps)

  const refetch = useCallback(() => run(generation.current), [run])
  return { data, error, loading, refetch }
}
