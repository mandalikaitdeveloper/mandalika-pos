// C5 (D-19): the Capgo glue for the "Versi baru siap" prompt. Kept out of native.ts on purpose: that file
// owns the single OTA-ready confirm (A35), and App-level tests mock it with a fixed export list.
//
// The updater stays in its default `autoUpdate: true` mode (no native/APK change): it downloads in the
// background, emits `updateAvailable` and queues the bundle as "next". This module OBSERVES that queue and,
// when the cashier taps "Mulai ulang sekarang", calls reload() to apply the already-queued bundle. Nothing
// here ever applies an update on its own. Everything is a no-op off-device and never throws.
// It also names the tablet's outlet to the updater and asks it to check (for a new outlet, and every few
// hours while the app stays open); a check only downloads and queues.
//
// Capgo would also apply the queued bundle the moment the app goes to the background (installNext), which
// reloads the WebView and drops an open cart if the cashier switches to an EDC/e-wallet app mid-checkout.
// armOtaKillDelay() blocks that: while a `kill` delay condition is stored, installNext returns early. The
// condition is persisted natively but cleared on every launch (load() and onDestroy run checkCancelDelay
// KILLED), so it is re-armed from JS on every launch, and again on each `updateAvailable`. reload() does not
// look at delay conditions, so the "Mulai ulang sekarang" path still applies the queued bundle.
// Consequence (verified in the 8.50.2 source): installNext on background is the ONLY automatic apply and a
// cold start applies nothing, so with the delay armed a queued bundle would wait for the button forever.
// startupOta() therefore applies it ONCE on a cold start, from boot() before storage hydrate and before any
// UI or cart exists (the app was fully closed): an update applies on the next launch, or when the cashier
// taps the button, never on backgrounding. Guards: nothing usable queued, the queued id is the running one,
// the current bundle is not yet confirmed (status != success), or a persistent per-bundle marker says an
// apply was already tried (a failed native reload re-loads the WebView and would otherwise loop).
// A version that failed to start is not tried again. The updater takes such a bundle back and reports it
// once (getFailedUpdate); startupOta keeps its version and checksum, because a new download of the same file
// has a new bundle id. That version is then not applied, announced or started by the button. A higher
// version is applied as always. So is the same number with another checksum, but while the failed copy is
// queued the plugin finds it by its number and does not download the new file: a fix needs a higher number.
// The updater does not record every failed start: the 30 s wait inside its reload() can put the old bundle
// back, and queue the tried one again, before its own check has run. So a bundle an apply was tried for, at
// the start or by the button, that is queued and not running counts as failed too. The price: a good bundle
// that was once too slow, or interrupted right after the marker was written, needs a higher version here.
// A failed copy stays queued: the
// plugin refuses to delete the queued bundle, queueing another one instead would change that bundle's status,
// and while the copy is there it is not downloaded again. So only the plugin could still apply it, if the app
// went to the background before the kill delay was armed.
// (directUpdateFinish also ignores delays; unused here: no `directUpdate`.)

import { Capacitor } from '@capacitor/core'

export interface OtaPending {
  version: string
}

export type OtaWatch = (onReady: (pending: OtaPending) => void) => Promise<() => void>

interface BundleView {
  id: string
  status?: string
  version?: string
  checksum?: string
}

export interface FailedBundle {
  version: string
  checksum: string
}

export type ColdApplyDecision = 'apply' | 'none' | 'builtin' | 'unusable' | 'same' | 'current-unconfirmed' | 'failed-before' | 'already-tried'

const isFailedBundle = (bundle: { version?: string; checksum?: string }, failed: FailedBundle[]): boolean =>
  failed.some((f) => f.version === bundle.version && f.checksum === (bundle.checksum ?? ''))

/** Pure: may the queued bundle be applied now, at a cold start? */
export function decideColdApply(o: { next: BundleView | null | undefined; current: BundleView | null | undefined; triedId: string | null; failed?: FailedBundle[] }): ColdApplyDecision {
  const { next, current, triedId, failed = [] } = o
  if (!next?.id) return 'none'
  if (next.id === BUILTIN_BUNDLE_ID) return 'builtin'
  if (next.status !== 'pending' && next.status !== 'success') return 'unusable'
  if (!current?.id) return 'current-unconfirmed'
  if (next.id === current.id) return 'same'
  // A freshly applied bundle is `pending` until notifyAppReady; reloading away from it is not ours to decide.
  if (current.id !== BUILTIN_BUNDLE_ID && current.status !== 'success') return 'current-unconfirmed'
  if (isFailedBundle(next, failed)) return 'failed-before'
  if (triedId === next.id) return 'already-tried'
  return 'apply'
}

const TRIED_KEY = 'mandalika.pos.otaColdApplyTried'
const STEP_TIMEOUT_MS = 1500
const RELOAD_WAIT_MS = 8000
const RELOAD_SETTLE_MS = 2000

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
/** Bound a bridge call: boot must never hang on the updater. */
const bounded = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([p.catch(() => fallback), sleep(ms).then(() => fallback)])

/** The bundle id a cold apply was already attempted for. `undefined` = storage unavailable (then never apply). */
function readTried(): string | null | undefined {
  try {
    return globalThis.localStorage.getItem(TRIED_KEY)
  } catch {
    return undefined
  }
}
function writeTried(id: string): boolean {
  try {
    globalThis.localStorage.setItem(TRIED_KEY, id)
    return globalThis.localStorage.getItem(TRIED_KEY) === id
  } catch {
    return false
  }
}

const FAILED_KEY = 'mandalika.pos.otaFailedBundles'
const FAILED_KEEP = 5

/** The versions that failed to start on this tablet, newest first. Empty when storage cannot tell. */
function readFailed(): FailedBundle[] {
  try {
    const list: unknown = JSON.parse(globalThis.localStorage.getItem(FAILED_KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((f): f is FailedBundle => typeof f?.version === 'string' && typeof f?.checksum === 'string') : []
  } catch {
    return []
  }
}

/** Keep a version that failed to start. */
function keepFailed(bundle: { version?: string; checksum?: string } | null | undefined): void {
  if (!bundle?.version) return
  const entry = { version: bundle.version, checksum: bundle.checksum ?? '' }
  const rest = readFailed().filter((f) => !isFailedBundle(f, [entry]))
  globalThis.localStorage.setItem(FAILED_KEY, JSON.stringify([entry, ...rest].slice(0, FAILED_KEEP)))
}

/** Ask for the bundle that was just taken back and keep it at once: the plugin reports it only once. */
async function rememberFailedUpdate(plugin: { getFailedUpdate(): Promise<{ bundle?: { version: string; checksum?: string } } | null> }): Promise<void> {
  keepFailed((await plugin.getFailedUpdate())?.bundle)
}

const BUILTIN_BUNDLE_ID = 'builtin'
const noop = () => {}

/** Stop Capgo applying a queued bundle on background; only the gated button (reload) applies it. Native only, never throws. */
export async function armOtaKillDelay(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
    await armWith(CapacitorUpdater)
  } catch {
    /* plugin absent or older shell: the old background-apply rule stays */
  }
}

const armWith = (plugin: { setMultiDelay(o: { delayConditions: Array<{ kind: 'kill' }> }): Promise<void> }) =>
  plugin.setMultiDelay({ delayConditions: [{ kind: 'kill' }] })

/**
 * Boot step, first thing in boot(): arm the kill delay, then apply a bundle queued by an earlier session once.
 * Always resolves (bounded), never throws, no-op off-device. If it requests a reload it waits for the WebView
 * to be replaced instead of continuing into storage hydrate; if the reload does not happen, boot continues.
 */
export async function startupOta(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  try {
    // One bounded import, reused for arm + probe + reload: boot never waits on the plugin chunk unboundedly.
    const mod = await bounded(import('@capgo/capacitor-updater'), STEP_TIMEOUT_MS, null)
    if (!mod) return
    const { CapacitorUpdater } = mod
    await bounded(armWith(CapacitorUpdater), STEP_TIMEOUT_MS, undefined)
    const probe = Promise.all([CapacitorUpdater.getNextBundle(), CapacitorUpdater.current()]).then(([next, cur]) => ({ next, current: cur.bundle }))
    // Asked alongside the probe under the same limit, so the longest start stays as it was; not asked while the answer could not be kept.
    const remembered = readTried() === undefined ? undefined : bounded(rememberFailedUpdate(CapacitorUpdater), STEP_TIMEOUT_MS, undefined)
    const [seen] = await Promise.all([bounded(probe, STEP_TIMEOUT_MS, null), remembered])
    const triedId = readTried()
    if (!seen || triedId === undefined) return
    const decision = decideColdApply({ next: seen.next, current: seen.current, triedId, failed: readFailed() })
    // Tried before, queued and not running: it was taken back, recorded by the updater or not.
    if (decision === 'already-tried') keepFailed(seen.next)
    if (decision !== 'apply') return
    // Marker BEFORE the reload: if the native reload fails and re-enters boot(), this id is never retried.
    if (!writeTried(seen.next!.id)) return
    // Settle after a rejection too: a failed native reload re-loads the WebView, so this page is still dying.
    const settle = () => sleep(RELOAD_SETTLE_MS)
    const flow = CapacitorUpdater.reload().then(settle, settle)
    await Promise.race([flow, sleep(RELOAD_WAIT_MS)])
  } catch {
    /* the updater is unavailable or errored: boot normally */
  }
}

/**
 * Report each downloaded-and-queued bundle, including one queued before this screen mounted (the event is
 * not replayed). Resolves to an unsubscribe. Off-device, or if the plugin is absent, reports nothing.
 */
export const watchOtaUpdates: OtaWatch = async (onReady) => {
  if (!Capacitor.isNativePlatform()) return noop
  try {
    const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
    const handle = await CapacitorUpdater.addListener('updateAvailable', ({ bundle }) => {
      void armOtaKillDelay() // a bundle was just queued: make sure the delay is in place before any background
      if (bundle?.id && bundle.id !== BUILTIN_BUNDLE_ID && !isFailedBundle(bundle, readFailed())) onReady({ version: bundle.version })
    })
    try {
      const [next, current] = await Promise.all([CapacitorUpdater.getNextBundle(), CapacitorUpdater.current()])
      if (next && next.id !== BUILTIN_BUNDLE_ID && next.id !== current.bundle.id && !isFailedBundle(next, readFailed())) onReady({ version: next.version })
    } catch {
      /* older shell without getNextBundle: the event alone still works */
    }
    return () => {
      void handle.remove().catch(noop)
    }
  } catch {
    return noop
  }
}

const BUSY_RETRY_MS = 30_000
const BUSY_RETRIES = 5

let announced: string | undefined
let announcement = 0

/**
 * Tell the updater which outlet this tablet belongs to (none = ''), so the server can offer it that
 * outlet's releases, and with an outlet ask for a check right away: the check at app start can run before
 * the outlet is set. The same outlet again does nothing. An older shell keeps the start-up check alone.
 * `already_running` only means the updater's checking thread is still alive (8.50.2), not that a request or
 * a download is, so the two checks can overlap. If they are offered different versions, the file that
 * finishes last is queued, and a pilot release may then arrive one restart later.
 */
export async function announceOtaOutlet(outletId: string | null): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  const customId = outletId ?? ''
  if (customId === announced) return
  announced = customId
  const mine = ++announcement // a newer call takes over, retries included
  try {
    const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
    try {
      await CapacitorUpdater.setCustomId({ customId })
    } catch (err) {
      if (mine === announcement) announced = undefined // not set: the next call tries again
      throw err
    }
    if (!customId) return
    for (let retry = 0; mine === announcement; retry++) {
      const { status } = await CapacitorUpdater.triggerUpdateCheck()
      if (status !== 'already_running' || retry === BUSY_RETRIES) return
      await sleep(BUSY_RETRY_MS)
    }
  } catch {
    /* plugin absent or older shell */
  }
}

/** How often a running app asks for an update: the updater's own check runs only when the app is opened. */
export const OTA_CHECK_EVERY_MS = 4 * 60 * 60 * 1000

/**
 * Ask for an update every OTA_CHECK_EVERY_MS, first one interval from now (never during start-up), when the
 * server can be reached and the previous round is over. Returns a stop function. Native only, never throws.
 */
export function startOtaPeriodicCheck(isReachable: () => Promise<boolean>): () => void {
  if (!Capacitor.isNativePlatform()) return noop
  let busy = false
  const ask = async () => {
    if (!(await isReachable())) return
    const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
    await CapacitorUpdater.triggerUpdateCheck() // a version already downloading is not fetched again; another one can download alongside
  }
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    void ask()
      .catch(noop) // an older shell keeps the start-up check alone
      .finally(() => {
        busy = false
      })
  }, OTA_CHECK_EVERY_MS)
  return () => clearInterval(timer)
}

/**
 * Apply the queued bundle now. Resolves only if the reload did not happen (the WebView is destroyed on success).
 * Rejects, so that the screen says so, when the queued version failed to start on this tablet.
 */
export async function reloadToApplyOta(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return
  const { CapacitorUpdater } = await import('@capgo/capacitor-updater')
  // reload() applies whatever is queued now, which may no longer be the version the prompt named.
  const next = await bounded((async () => CapacitorUpdater.getNextBundle())(), STEP_TIMEOUT_MS, null)
  if (next && isFailedBundle(next, readFailed())) throw new Error('the queued version failed to start before')
  // The same marker as at a cold start. Storage that cannot keep it does not take the button away.
  if (next?.id && next.id !== BUILTIN_BUNDLE_ID) writeTried(next.id)
  await CapacitorUpdater.reload()
}
