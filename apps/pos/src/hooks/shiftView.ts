import type { Api, components } from '@mandalika/api'
import type { KV, OutboxType, PendingShiftOp } from '@mandalika/sync'
import { formatRupiah } from '../cashier/pricing'

type Shift = components['schemas']['Shift']

// Pure helpers behind useShift (A04): the header must never offer a second "Buka Shift"
// just because the last fetch failed, and an offline open/close must be visible at once.

export const OFFLINE_OPEN_MESSAGE =
  'Buka Shift butuh koneksi internet. Sambungkan internet lalu coba lagi. Setelah shift terbuka, penjualan tetap bisa dicatat saat offline.'
export const PENDING_CLOSE_MESSAGE =
  'Shift baru belum tersinkron ke server. Tunggu hingga online lalu coba tutup lagi.'

export const SHIFT_MOVED_MESSAGE = 'Data shift baru saja berubah. Periksa lagi, lalu tekan Tutup Shift.'

export const SHIFT_GONE_MESSAGE = 'Shift ini sudah ditutup dari tempat lain.'

/** A shift message without the notices that the shift changed elsewhere: they are about the moment they were raised,
 *  and go once the recap is left or a newer shift answer has loaded. A failure that still matters stays. */
export const withoutShiftNotice = (message: string | null): string | null =>
  message === SHIFT_MOVED_MESSAGE || message === SHIFT_GONE_MESSAGE ? null : message

export const shiftCacheKey = (outletId: string): string => `mandalika.pos.shift.${outletId}`

/** Last shift the server told us about for this outlet (null = it said "none"/nothing cached). */
export function readShiftCache(kv: KV, outletId: string | null): Shift | null {
  if (!outletId) return null
  const raw = kv.get(shiftCacheKey(outletId))
  if (!raw) return null
  try {
    const s = JSON.parse(raw) as Shift | null
    return s && typeof s === 'object' && typeof s.id === 'string' && s.id !== '' && s.status !== 'closed' ? s : null
  } catch {
    return null
  }
}

export function writeShiftCache(kv: KV, outletId: string | null, shift: Shift | null): void {
  if (!outletId) return
  if (shift && shift.status !== 'closed') kv.set(shiftCacheKey(outletId), JSON.stringify(shift))
  else kv.remove(shiftCacheKey(outletId))
}

/** A synthesized shift stands for an open that has not reached the server yet; it has no id. */
export const isPendingOpen = (s: Shift | null): boolean => s !== null && s.id === ''

export interface OverlayContext {
  outletId: string
  cashierId: string
  cashierName: string
}

/** The shift to show: the last known server shift with the still-unacknowledged opens and
 *  closes applied in order. Parked (review) operations are not applied: they will not be sent. */
export function overlayShift(server: Shift | null, ops: readonly PendingShiftOp[], ctx: OverlayContext): Shift | null {
  let shift = server
  for (const op of ops) {
    if (op.parked) continue
    if (op.type === 'shift_open') {
      if (shift) continue // the server already has one open: this open will be refused, not doubled
      const cash = typeof op.payload.startingCash === 'number' && Number.isFinite(op.payload.startingCash) ? op.payload.startingCash : 0
      shift = {
        id: '',
        outletId: ctx.outletId,
        outletName: typeof op.payload.outletName === 'string' ? op.payload.outletName : null,
        cashierId: ctx.cashierId,
        cashierName: ctx.cashierName,
        status: 'open',
        openedAt: op.clientCreatedAt,
        startingCash: cash,
        totalSales: 0, totalOrders: 0, totalRefunds: 0, cashSales: 0, cardSales: 0, transferSales: 0, qrisSales: 0,
        cashRefundsPaid: 0, refundsPaidByMethod: {},
      }
    } else if (shift && (shift.id === '' || op.payload.shiftId === shift.id)) {
      shift = null
    }
  }
  return shift
}

/** The open shift of the server that an opening made now would collide with: not one whose closing still waits here. */
export const shiftOpenOnServer = (server: Shift | null, ops: readonly PendingShiftOp[], ctx: OverlayContext): Shift | null =>
  server && overlayShift(server, ops, ctx)?.id === server.id ? server : null

/** The cashier waits for this answer with the window locked, so a dead connection counts as no answer sooner than the
 *  client's usual 35 seconds. */
export const ASK_SHIFT_TIMEOUT_MS = 10_000

/** The outlet's open shift as the server knows it now, asked right before an opening or a closing. */
export const askOpenShift = async (request: Api['request']): Promise<Shift | null> =>
  (await request<{ data: Shift | null }>('GET', '/api/v1/shifts/current', undefined, { timeoutMs: ASK_SHIFT_TIMEOUT_MS })).data

/** An opening by hand: another tablet may have opened the shift since the last answer, so the server is asked right
 *  before queueing. Without an answer nothing is queued. */
export async function askThenQueueOpening({ ask, ops, ctx, enqueue }: {
  ask: () => Promise<Shift | null>
  /** Read after the answer: a closing saved meanwhile counts. */
  ops: () => readonly PendingShiftOp[]
  ctx: OverlayContext
  enqueue: () => Promise<unknown>
}): Promise<{ answered: boolean; other: Shift | null }> {
  let server: Shift | null
  try {
    server = await ask()
  } catch {
    return { answered: false, other: null }
  }
  const other = shiftOpenOnServer(server, ops(), ctx)
  if (!other) await enqueue()
  return { answered: true, other }
}

/** A shift with a server id while the open-shift window is up and this tablet is not opening one: opened elsewhere. */
export const openedByAnother = (isOpening: boolean, shift: Shift | null): shift is Shift => !isOpening && !!shift?.id

export const openedElsewhereMessage = (s: Shift): string =>
  `Shift sudah dibuka di perangkat lain. Kas awal ${formatRupiah(s.startingCash)}.`

/** Changes whenever the set of unacknowledged shift operations changes (a shift ack removes one). */
export const opsSignature = (ops: readonly PendingShiftOp[]): string =>
  ops.map((o) => `${o.idempotencyKey}:${o.parked ? 'p' : 'q'}`).join('|')

export type OpsPlan = 'none' | 'apply' | 'fetch-then-apply'

/** How to move the DISPLAYED pending operations to the engine's current ones. Operations that
 *  left the queue (acknowledged) or were parked change what the header must show, and the
 *  overlay that was covering for them may only be dropped once a fresh server shift is known;
 *  otherwise the header flashes "Buka Shift" (or hides a shift) in the gap. Decided against what
 *  is displayed, not what was last observed, so a failed fetch is retried on the next tick. */
export function planOpsUpdate(shown: readonly PendingShiftOp[], next: readonly PendingShiftOp[]): OpsPlan {
  if (opsSignature(shown) === opsSignature(next)) return 'none'
  const nextByKey = new Map(next.map((o) => [o.idempotencyKey, o]))
  const settled = shown.some((o) => {
    const n = nextByKey.get(o.idempotencyKey)
    return !n || n.parked !== o.parked
  })
  return settled ? 'fetch-then-apply' : 'apply'
}

export interface AutoOpenInput {
  /** The outlet enables app_settings.autoOpenShift; undefined while the tablet has no settings yet. */
  enabled: boolean | undefined
  /** A shift fetch SUCCEEDED in this session. After an offline start the header only has a
   *  guess, and auto-opening on a guess is how a second shift got opened (A04). */
  fetchedThisSession: boolean
  /** A shift (server, cached or pending open) is already showing. */
  hasShift: boolean
  /** A shift close is saved on the tablet and not yet confirmed by the server. */
  closeWaiting: boolean
  isOpening: boolean
  online: boolean
}

const SHIFT_WORK: ReadonlySet<OutboxType> = new Set<OutboxType>(['order', 'refund', 'void', 'cash_flow'])

/** Whether a sale, refund, void or cash entry was queued that was not yet waiting when the app started. */
export const savedNewWork = (
  items: readonly { type: OutboxType; idempotencyKey: string }[],
  waitingAtStart: ReadonlySet<string>,
): boolean => items.some((i) => SHIFT_WORK.has(i.type) && !waitingAtStart.has(i.idempotencyKey))

/** The one automatic opening of an app start or sign-in. It is used up by the first decision, whether or not a shift
 *  was opened, by any close or manual opening, and by work saved under a shown shift: another tablet may close that
 *  shift before the server answers, and after a close the app never opens a shift by itself. */
export function createAutoOpenChance() {
  let spent = false
  return {
    spend: (): void => { spent = true },
    take(i: AutoOpenInput): boolean {
      if (spent) return false
      if (i.closeWaiting) { spent = true; return false }
      if (!i.fetchedThisSession) return false
      if (i.hasShift || i.enabled === false) { spent = true; return false }
      if (i.enabled === undefined || !i.online || i.isOpening) return false
      spent = true
      return true
    },
  }
}

/** "Buka Shift" needs the server AND a shift answer from it this session: offline, or online
 *  before the first successful GET /shifts/current, the header only has a guess. */
export const canOpenShift = (online: boolean, fetchedThisSession: boolean): boolean => online && fetchedThisSession
