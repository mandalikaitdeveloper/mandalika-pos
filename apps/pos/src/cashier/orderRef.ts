// Client-authoritative order number, shown on the success screen + printed
// receipt AND sent to the server as the canonical order_number, so the receipt
// and the transaction history always match.
//
// Format: {OUTLET}-{DEV}{SEQ}  e.g.  JKT-AA0042
//   OUTLET — assigned outlet code (from the sync snapshot); 'OUT' if unknown.
//   DEV    — the server-assigned device code at this outlet (2+ letters, never
//            reused; see deviceCode.ts). Until the tablet has one it falls back to
//            the legacy 1 base36 char hashed from the deviceId (e.g. JKT-A0042),
//            which can never equal a coded number.
//   SEQ    — monotonic counter in durable storage (survives reload), one per
//            device code; the legacy counter is used only in the fallback.
// The hard uniqueness key remains order_uuid (idempotency = deviceId:orderUuid),
// so even a cosmetic number clash can never corrupt data or fail a flush.

import { getKV, type KV } from '@mandalika/sync'
import { readDeviceCode } from './deviceCode'

const SEQ_KEY = 'mandalika.pos.orderSeq'

/** Stable 1-char base36 device tag from the deviceId. */
function deviceTag(deviceId: string): string {
  let h = 0
  for (const ch of deviceId) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return (h % 36).toString(36).toUpperCase()
}

/** Sanitise an outlet code to A–Z0–9, max 4 chars. */
function outletPart(code: string | null | undefined): string {
  const c = (code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4)
  return c || 'OUT'
}

export interface PeekedOrderNo {
  orderNo: string
  /** KV key of the counter this number draws from. */
  seqKey: string
  /** The counter value this number uses (the value to store). */
  next: number
}

/** Highest SEQ among `orderNumbers` that carry device `code` ({OUTLET}-{CODE}{SEQ}); 0 if none.
 *  Codes are unique fleet-wide, so any outlet prefix is accepted. */
export function highestUsedSeq(code: string, orderNumbers: readonly string[]): number {
  const re = new RegExp('^[A-Z0-9]+-' + code + '([0-9]+)$')
  let max = 0
  for (const n of orderNumbers) {
    const m = re.exec(n)
    if (m) max = Math.max(max, parseInt(m[1], 10) || 0)
  }
  return max
}

/**
 * Format the next order number from the stored counter WITHOUT advancing it.
 * `boundOutletId` is the terminal's bound outlet: a device code registered for
 * another outlet is ignored. `usedOrderNumbers` (outbox and receipt archive) raise
 * the counter floor, so a counter that was rolled back never re-issues one of them.
 */
export function peekOrderNo(
  outletCode: string | null | undefined,
  deviceId: string,
  boundOutletId: string | null = null,
  kv: KV = getKV(),
  usedOrderNumbers: readonly string[] = [],
): PeekedOrderNo {
  const code = readDeviceCode(kv, boundOutletId)
  const seqKey = code ? `${SEQ_KEY}.${code}` : SEQ_KEY
  const stored = parseInt(kv.get(seqKey) ?? '0', 10) || 0
  const dev = code ?? deviceTag(deviceId)
  const next = Math.max(stored, highestUsedSeq(dev, usedOrderNumbers)) + 1
  return { orderNo: `${outletPart(outletCode)}-${dev}${String(next).padStart(4, '0')}`, seqKey, next }
}

/**
 * Take the next order number and write the counter before the sale is queued. Never
 * rejects and never blocks a sale: if the write fails the in-memory mirror is still
 * advanced and the error is returned for reporting.
 *
 * Guarantees: the number is above the stored counter and above every number of this device part in
 * `usedOrderNumbers` (outbox and receipt archive). On Android the counter write can be lost when the app
 * dies right after it; the sale is then still in the journal, and {@link raiseOrderSeqs} repairs the
 * counter at the next start, before receipts can be pruned.
 */
export async function reserveOrderNo(
  outletCode: string | null | undefined,
  deviceId: string,
  boundOutletId: string | null = null,
  kv: KV = getKV(),
  usedOrderNumbers: readonly string[] = [],
): Promise<{ orderNo: string; error?: unknown }> {
  const { orderNo, seqKey, next } = peekOrderNo(outletCode, deviceId, boundOutletId, kv, usedOrderNumbers)
  try {
    await kv.setDurable(seqKey, String(next))
    return { orderNo }
  } catch (error) {
    kv.set(seqKey, String(next))
    return { orderNo, error }
  }
}

/**
 * The number of a sale the tablet refused to store, kept for the next try of the SAME sale: same uuid, so same
 * idempotency key, so it can only ever be one sale. Any other sale takes a new number and leaves a gap; the counter
 * is never lowered, because a refused write is no proof that nothing reached the disk. A refused write that did reach
 * it is kept under that key with this number, so the number is used again then too. Memory only: a restart forgets.
 */
export function createSaleNumber() {
  let held: { saleUuid: string; orderNo: string } | null = null
  return {
    /** The number to use again, or null to reserve a new one. */
    again(saleUuid: string): string | null {
      return held?.saleUuid === saleUuid ? held.orderNo : null
    },
    keep(saleUuid: string, orderNo: string): void {
      held = { saleUuid, orderNo }
    },
    clear(): void {
      held = null
    },
  }
}

/** {OUTLET}-{DEV}{SEQ}: DEV is a device code (2+ letters) or the one-character fallback tag. */
export const NUMBER_RE = /^[A-Z0-9]+-([A-Z]{2,}|[A-Z0-9])([0-9]+)$/

/**
 * Raise every stored counter to the highest number of its device part in `usedOrderNumbers`; never lower one.
 * Run at app start: receipts can be removed from the tablet once they are sent. A failed write does not stop
 * the other counters; the number is kept for this start and the first error is thrown at the end.
 */
export async function raiseOrderSeqs(kv: KV, usedOrderNumbers: readonly string[]): Promise<void> {
  const highest = new Map<string, number>()
  for (const n of usedOrderNumbers) {
    const m = NUMBER_RE.exec(n)
    if (!m) continue
    const seqKey = m[1].length > 1 ? `${SEQ_KEY}.${m[1]}` : SEQ_KEY
    highest.set(seqKey, Math.max(highest.get(seqKey) ?? 0, parseInt(m[2], 10) || 0))
  }
  let failure: { error: unknown } | undefined
  for (const [seqKey, seq] of highest) {
    if (seq <= (parseInt(kv.get(seqKey) ?? '0', 10) || 0)) continue
    try {
      await kv.setDurable(seqKey, String(seq))
    } catch (error) {
      kv.set(seqKey, String(seq))
      failure ??= { error }
    }
  }
  if (failure) throw failure.error
}

/**
 * The reference shown on the "Pembayaran Berhasil" screen: the reserved order number
 * (the same value sent as `orderNumber` and printed as the receipt's `orderRef`), so
 * the screen, the printout and the history agree. The hashed {@link localOrderRef} is
 * only a fallback when no number exists (e.g. an old history entry); 'Disinkronisasi'
 * when there is neither.
 */
export function receiptRefLabel(orderNumber: string | null | undefined, orderUuid: string | null | undefined): string {
  if (orderNumber) return orderNumber
  return orderUuid ? localOrderRef(orderUuid) : 'Disinkronisasi'
}

/**
 * Legacy fallback — a stable 6-digit code hashed from the order uuid. Retained
 * for older receipts; new sales use {@link reserveOrderNo}.
 */
export function localOrderRef(orderUuid: string): string {
  let h = 0
  for (const ch of orderUuid.replace(/-/g, '')) {
    h = (h * 31 + parseInt(ch, 16) || 0) % 1_000_000
  }
  return `MND-${String(Math.abs(h)).padStart(6, '0')}`
}
