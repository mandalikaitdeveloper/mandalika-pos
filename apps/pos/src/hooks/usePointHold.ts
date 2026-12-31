import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import { HOLD_DELAY_MS, HOLD_RENEW_MS, holdCovers, holdCoversView, holdRefusal, type HeldPoints } from '../cashier/pointHold'

interface Input {
  /** The confirmed hold, kept by the screen because the pricing needs it too. */
  held: HeldPoints | null
  setHeld: (next: HeldPoints | null | ((held: HeldPoints | null) => HeldPoints | null)) => void
  checkoutOpen: boolean
  online: boolean
  /** A sale is being saved or its success view is open: nothing is asked and nothing is released. */
  frozen: boolean
  /** A correction uses the points of the replaced sale, which only the void gives back. */
  isCorrection: boolean
  customerId: string | null
  /** The points the sale would be queued with (0 = none, also while loyalty is off). */
  points: number
  rate: number
  splitUuid: string | null
  /** Payment lines are entered: confirmed points then stay. */
  hasLines: boolean
  /** The uuid the sale of this cart will have. Read in timers and taps only, never while drawing. */
  saleUuid: () => string
  /** The open cart's own uuid, null before one exists. Read where `saleUuid` is. */
  cartUuid: () => string | null
  onRefused: (points: number, message: string) => void
}

export type PointStatus = 'checking' | 'held' | 'failed' | null

/** Has the server hold the points of the open sale while the checkout is open, so they are confirmed before the sale. */
export function usePointHold(input: Input) {
  const { held, setHeld, checkoutOpen, online, frozen, isCorrection, customerId, points, rate, splitUuid } = input
  const applies = !isCorrection && customerId !== null && points > 0
  const active = applies && checkoutOpen && online && !frozen
  const cleared = customerId === null || points === 0
  const key = JSON.stringify([customerId, points, rate, splitUuid])
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const [limit, setLimit] = useState<{ customerId: string; points: number } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const request = useRef(0)
  /** The sale uuid a hold was asked for and not released since. */
  const asked = useRef<string | null>(null)
  /** The last sale uuid asked for: the same cart under a new uuid releases it. After a restart the cart's own uuid
   *  stands in for it, under which the points were held before the split payment. */
  const last = useRef<string | null>(null)
  const latest = useRef({ key, input })
  latest.current = { key, input }

  const ask = () => {
    if (customerId === null) return
    const uuid = input.saleUuid()
    const want: HeldPoints = { uuid, splitUuid, customerId, rate, points }
    const mine = ++request.current
    const releaseOrderUuid = [last.current, splitUuid !== null ? input.cartUuid() : null]
      .find((u): u is string => u !== null && u !== uuid)
    last.current = uuid
    asked.current = uuid
    setFailedKey(null)
    // Only a renewal of the same hold stays confirmed while it is asked: the server may put a new number in its place.
    setHeld((h) => (h && h.points === points && holdCovers(h, want) ? h : null))
    // An answer for the open cart says nothing about a correction that has started since.
    const stale = () => mine !== request.current || latest.current.key !== key || latest.current.input.isCorrection
    api
      .holdPoints({ orderUuid: uuid, customerId, points, redemptionRate: rate, ...(releaseOrderUuid ? { releaseOrderUuid } : {}) })
      .then((r) => {
        if (stale()) return
        if (r.held) { setHeld(want); return }
        const now = latest.current.input
        // A renewal that is refused after money was entered changes nothing: the hold still proves this sale.
        if (now.frozen || (now.hasLines && holdCovers(now.held, want))) return
        setHeld(null)
        if (r.reason === 'not_enough') setLimit({ customerId, points: r.available })
        const refusal = holdRefusal(r.reason, r.available)
        now.onRefused(refusal.points, refusal.message)
      })
      .catch(() => { if (!stale()) setFailedKey(key) })
  }

  useEffect(() => {
    if (!active) return
    const first = setTimeout(ask, HOLD_DELAY_MS)
    const renewal = setInterval(ask, HOLD_RENEW_MS)
    return () => {
      clearTimeout(first)
      clearInterval(renewal)
    }
    // The key stands for customer, points, value and split uuid; a line or the sheet's content must not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, key, attempt])

  useEffect(() => {
    if (!cleared || frozen) return
    request.current++
    setHeld(null)
    setFailedKey(null)
    const orderUuid = asked.current
    if (orderUuid === null) return
    asked.current = null
    // Best effort: without an answer the server frees the points by itself after 30 minutes.
    api.holdPoints({ orderUuid, points: 0 }).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per clearing
  }, [cleared, frozen])

  useEffect(() => {
    setLimit((l) => (l && l.customerId !== customerId ? null : l))
  }, [customerId])

  /** Online the server has to have answered for this very number; offline a hold of at least this number stands. */
  const answered = (h: HeldPoints | null) => !online || h?.points === points
  const covered = applies && answered(held) && holdCoversView(held, { splitUuid, customerId, rate, points })
  const status: PointStatus = !applies ? null : covered ? 'held' : failedKey === key ? 'failed' : 'checking'

  return {
    status,
    /** What the server said can be held, after a refusal for too few points. Not for a correction, which may use the
     *  points of the replaced sale again. */
    available: !isCorrection && limit && limit.customerId === customerId ? limit.points : null,
    /** Whether the server holds the points of the sale as it is now. */
    confirmed: (): boolean => customerId !== null && answered(latest.current.input.held) &&
      holdCovers(latest.current.input.held, { uuid: latest.current.input.saleUuid(), customerId, rate, points }),
    /** Asks again after a request without an answer; one that is still out is left to answer. */
    retry: () => {
      if (failedKey !== key) return
      setFailedKey(null)
      setAttempt((n) => n + 1)
    },
    /** Right after the sale was queued: its hold belongs to it and is never released. */
    forget: () => {
      request.current++
      asked.current = null
      last.current = null
      setHeld(null)
      setFailedKey(null)
      setLimit(null)
    },
  }
}
