/**
 * Manages the current shift: fetches via API, open/close via engine.enqueue.
 *
 * A04: the header must be trustworthy offline. The last shift the server reported is
 * persisted per outlet and shown after a restart; pending (unacknowledged) shift opens
 * and closes are overlaid on it; it is re-fetched on mount, when the server becomes
 * reachable again and when a shift operation is acknowledged; and auto-open only fires
 * after a fetch succeeded in this session. Opening a shift needs the server (online).
 */

import { useCallback, use, useEffect, useMemo, useRef, useState } from 'react'
import type { components } from '@mandalika/api'
import { getKV } from '@mandalika/sync'
import { api, authStore } from '../api'
import { useAuth } from '../auth'
import { SyncContext } from '../cashier/SyncProvider'
import type { ShiftClosing } from '../cashier/recapDrawer'
import { pendingVoidReviewBlock, shiftCloseVoidBlock } from '../cashier/void/voidRecap'
import { createSubmitGate, notSavedMessage } from '../lib/durableSubmit'
import {
  OFFLINE_OPEN_MESSAGE,
  PENDING_CLOSE_MESSAGE,
  SHIFT_GONE_MESSAGE,
  SHIFT_MOVED_MESSAGE,
  withoutShiftNotice,
  canOpenShift,
  isPendingOpen,
  overlayShift,
  planOpsUpdate,
  readShiftCache,
  createAutoOpenChance,
  savedNewWork,
  shiftOpenOnServer,
  writeShiftCache,
} from './shiftView'

type Shift = components['schemas']['Shift']

export interface ShiftState {
  currentShift: Shift | null
  isLoadingShift: boolean
  isOpeningShift: boolean
  isClosingShift: boolean
  /** Server reachable AND GET /shifts/current has succeeded this session. "Buka Shift" needs both. */
  canOpenShift: boolean
  /** Resolve true once the shift op is durably queued; false if not saved, offline or already in flight. */
  openShift: (startingCash: number, outletName?: string) => Promise<boolean>
  closeShift: (closing: ShiftClosing) => Promise<boolean>
  /** Persistent error when a shift op could not be stored on the device. */
  shiftError: string | null
  /** Drops the "changed elsewhere" notices only (withoutShiftNotice). */
  dismissShiftNotice: () => void
  /** The automatic opening asks the screen for the opening window; taken once it is shown or has no use any more. */
  openAsked: boolean
  takeOpenAsked: () => void
  /** Set when an opening found a shift that another tablet had opened. */
  openedElsewhere: Shift | null
  clearOpenedElsewhere: () => void
  clearShiftError: () => void
  /** Resolves true when the server answered (the shown shift is then authoritative). */
  refreshShift: () => Promise<boolean>
}

const POLL_MS = 2000

export function useShift(): ShiftState {
  const engine = use(SyncContext)
  if (!engine) throw new Error('useShift must be used within SyncProvider')
  const { user } = useAuth()
  const outletId = authStore.outletId

  // Last shift the server reported for this outlet (survives restarts); null = none known.
  const [serverShift, setServerShift] = useState<Shift | null>(() => readShiftCache(getKV(), outletId))
  const [fetchedThisSession, setFetchedThisSession] = useState(false)
  // Show "Memuat shift…" only while the first attempt runs and nothing is known yet.
  const [isLoadingShift, setIsLoadingShift] = useState(() => readShiftCache(getKV(), outletId) === null)
  const [isOpeningShift, setIsOpeningShift] = useState(false)
  const [isClosingShift, setIsClosingShift] = useState(false)
  const [openAsked, setOpenAsked] = useState(false)
  const takeOpenAsked = useCallback(() => setOpenAsked(false), [])
  const [openedElsewhere, setOpenedElsewhere] = useState<Shift | null>(null)
  const clearOpenedElsewhere = useCallback(() => setOpenedElsewhere(null), [])
  const [shiftError, setShiftError] = useState<string | null>(null)
  const [ops, setOps] = useState(() => engine.pendingShiftOps())
  const [online, setOnline] = useState(() => engine.isReachable())
  // One gate for open + close: a ref flips synchronously, unlike the state flags.
  const gate = useRef(createSubmitGate())
  const clearShiftError = useCallback(() => setShiftError(null), [])
  const dismissShiftNotice = useCallback(() => setShiftError(withoutShiftNotice), [])
  // One automatic opening per mount, and a mount is one app start or one sign-in.
  const autoOpen = useRef(createAutoOpenChance())
  const [keysAtStart] = useState(() => new Set(engine.outbox.all().map((i) => i.idempotencyKey)))
  const shiftShown = useRef(false)

  const refreshShift = useCallback(async (): Promise<boolean> => {
    try {
      const r = await api.request<{ data: Shift | null }>('GET', '/api/v1/shifts/current')
      setServerShift(r.data)
      writeShiftCache(getKV(), outletId, r.data)
      setShiftError(withoutShiftNotice)
      setFetchedThisSession(true)
      return true
    } catch {
      // offline or a server hiccup: keep the last known shift, never conclude "no shift"
      return false
    } finally {
      setIsLoadingShift(false)
    }
  }, [outletId])

  // On mount.
  useEffect(() => {
    void refreshShift()
  }, [refreshShift])

  // The displayed pending operations (overlay). Moved to the engine's only per planOpsUpdate:
  // acknowledged or parked operations are dropped from the overlay AFTER a successful refetch.
  const shownOps = useRef(ops)
  const applyOps = useCallback((next: typeof ops) => {
    shownOps.current = next
    setOps(next)
  }, [])
  const fetching = useRef(false)
  const lastOnline = useRef(engine.isReachable())
  useEffect(() => {
    const t = setInterval(() => {
      // Before any fetch below: work under a shown shift means no automatic opening any more.
      if (shiftShown.current && savedNewWork(engine.outbox.all(), keysAtStart)) autoOpen.current.spend()
      const nextOps = engine.pendingShiftOps()
      const nextOnline = engine.isReachable()
      if (nextOnline !== lastOnline.current) setOnline(nextOnline)
      const cameBack = nextOnline && !lastOnline.current
      lastOnline.current = nextOnline
      const plan = planOpsUpdate(shownOps.current, nextOps)
      if (plan === 'apply') applyOps(nextOps)
      const wantFetch = cameBack || plan === 'fetch-then-apply'
      if (!wantFetch || !nextOnline || fetching.current) return
      fetching.current = true
      void refreshShift()
        .then((ok) => { if (ok && plan === 'fetch-then-apply') applyOps(nextOps) }) // else retried next tick
        .finally(() => { fetching.current = false })
    }, POLL_MS)
    return () => clearInterval(t)
  }, [engine, refreshShift, applyOps, keysAtStart])

  const overlayContext = useMemo(
    () => ({ outletId: outletId ?? '', cashierId: user?.id ?? '', cashierName: user?.displayName ?? '' }),
    [outletId, user],
  )
  const currentShift = useMemo(() => overlayShift(serverShift, ops, overlayContext), [serverShift, ops, overlayContext])

  // Captured items carry the shift id when it is known (a pending open has none yet).
  useEffect(() => {
    shiftShown.current = currentShift !== null
    authStore.shiftId = currentShift && !isPendingOpen(currentShift) ? currentShift.id : null
    return () => { authStore.shiftId = null }
  }, [currentShift])

  const openShift = useCallback(
    async (startingCash: number, outletName?: string): Promise<boolean> => {
      if (gate.current.isBusy()) return false
      if (!engine.isReachable() || !fetchedThisSession) {
        // Without a fresh answer from the server we cannot know whether a shift is already
        // open, and two opens at one outlet are what this prevents. Selling offline works
        // once a shift is open.
        setShiftError(OFFLINE_OPEN_MESSAGE)
        return false
      }
      autoOpen.current.spend() // opened by hand: the window never comes by itself again
      setOpenAsked(false)
      setIsOpeningShift(true)
      setShiftError(null)
      const outcome = await gate.current.run(async () => {
        // Another tablet may have opened the shift since the last answer: ask right before queueing.
        let server: Shift | null
        try {
          server = (await api.request<{ data: Shift | null }>('GET', '/api/v1/shifts/current')).data
        } catch {
          return { answered: false, other: null }
        }
        const other = shiftOpenOnServer(server, engine.pendingShiftOps(), overlayContext)
        if (!other) await engine.enqueue('shift_open', { startingCash, outletName })
        return { answered: true, other }
      })
      if (outcome.status !== 'saved') {
        setIsOpeningShift(false)
        if (outcome.status === 'failed') setShiftError(notSavedMessage('Buka shift', outcome.error))
        return false
      }
      const { answered, other } = outcome.value
      if (!answered || other) {
        if (other) {
          setServerShift(other)
          writeShiftCache(getKV(), outletId, other)
          setOpenedElsewhere(other)
        } else setShiftError(OFFLINE_OPEN_MESSAGE)
        setIsOpeningShift(false)
        return false
      }
      applyOps(engine.pendingShiftOps()) // show it at once, before the next poll
      // Refresh after a short delay to pick up the newly opened shift
      setTimeout(() => {
        void refreshShift().finally(() => setIsOpeningShift(false))
      }, 1500)
      return true
    },
    [engine, refreshShift, fetchedThisSession, applyOps, outletId, overlayContext],
  )

  // Ask for the opening window when the outlet enables it (app_settings.autoOpenShift), but only on facts: a fetch
  // succeeded this session and nothing is showing. The cashier types the opening cash; nothing opens by itself.
  const autoOpenSetting = engine.getSnapshot().appSettings?.autoOpenShift
  const closeWaiting = ops.some((o) => o.type === 'shift_close' && !o.parked)
  useEffect(() => {
    const open = autoOpen.current.take({
      enabled: autoOpenSetting,
      fetchedThisSession,
      hasShift: currentShift !== null,
      closeWaiting,
      isOpening: isOpeningShift,
      online,
    })
    if (open) setOpenAsked(true)
  }, [autoOpenSetting, fetchedThisSession, currentShift, closeWaiting, isOpeningShift, online])

  const closeShift = useCallback(
    async (closing: ShiftClosing): Promise<boolean> => {
      if (!currentShift || gate.current.isBusy()) return false
      if (isPendingOpen(currentShift)) {
        // Opened offline-pending: the server has no id to close yet.
        setShiftError(PENDING_CLOSE_MESSAGE)
        return false
      }
      // A void still in the outbox (queued or parked) must settle first: its money is not on the server yet.
      const voidBlock = shiftCloseVoidBlock(engine.queuedVoids(), currentShift.id)
      if (voidBlock) {
        setShiftError(voidBlock)
        return false
      }
      // One shift serves the whole outlet: another tablet's parked void (waiting for head office) holds this close too.
      // Online, ask the server first; offline the queued close waits at the server instead (retryable).
      setIsClosingShift(true) // before the await: a second tap must not start another close
      setShiftError(null)
      if (engine.isReachable()) {
        try {
          const r = await api.request<{ data: Shift | null }>('GET', '/api/v1/shifts/current')
          if (r.data?.id !== currentShift.id) {
            // Another tablet closed the shift shown here: a closing for it would drop the counts without a word.
            await refreshShift()
            setShiftError(r.data ? SHIFT_MOVED_MESSAGE : SHIFT_GONE_MESSAGE)
            setIsClosingShift(false)
            return false
          }
          const otherTabletBlock = pendingVoidReviewBlock(r.data.pendingVoidReviews)
          if (otherTabletBlock) {
            setShiftError(otherTabletBlock)
            setIsClosingShift(false)
            return false
          }
        } catch {
          // unreachable after all: queue the close, the server backstop holds it
        }
      }
      const outcome = await gate.current.run(() => engine.enqueue('shift_close', {
        shiftId: currentShift.id,
        ...closing,
      }))
      if (outcome.status !== 'saved') {
        setIsClosingShift(false)
        if (outcome.status === 'failed') setShiftError(notSavedMessage('Tutup shift', outcome.error))
        return false
      }
      autoOpen.current.spend() // before the header can show "no shift"
      applyOps(engine.pendingShiftOps())
      setTimeout(() => {
        void refreshShift().finally(() => setIsClosingShift(false))
      }, 1500)
      return true
    },
    [engine, currentShift, refreshShift, applyOps],
  )

  return {
    currentShift,
    isLoadingShift,
    isOpeningShift,
    isClosingShift,
    canOpenShift: canOpenShift(online, fetchedThisSession),
    openShift,
    closeShift,
    shiftError,
    clearShiftError,
    dismissShiftNotice,
    openAsked,
    takeOpenAsked,
    openedElsewhere,
    clearOpenedElsewhere,
    refreshShift,
  }
}
