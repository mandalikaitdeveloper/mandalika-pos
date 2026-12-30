import { readJSON, type KV } from './storage'

/** Key in the app storage (not the journal): what this tablet's acknowledged refunds paid out, per shift and method.
 *  Older bundles ignore it. */
export const PAID_REFUNDS_KEY = 'mandalika.pos.paidRefunds'
/** Bound: newest entries only, and nothing older than the window (same as the synced-refund memory). */
export const PAID_REFUNDS_MAX = 500
export const PAID_REFUNDS_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** One acknowledged refund as the drawer sees it: the shift it was paid in, the method and the amount. */
export interface PaidRefund {
  refundKey: string
  /** Every id naming the order: the server id and/or the sale's client uuid. */
  orderIds: string[]
  shiftId: string
  /** The shift of the sale; null = the sale had none. Absent = not known (captured before it was recorded). */
  saleShiftId?: string | null
  method: string
  amount: number
  /** When the tablet first stored it: a copy of the server's figures taken before this does not hold it. */
  at: number
}

const isEntry = (e: unknown): e is PaidRefund => {
  if (!e || typeof e !== 'object') return false
  const v = e as PaidRefund
  return typeof v.refundKey === 'string' && v.refundKey !== ''
    && Array.isArray(v.orderIds) && v.orderIds.every((id) => typeof id === 'string' && id !== '')
    && typeof v.shiftId === 'string' && v.shiftId !== '' && typeof v.method === 'string' && v.method !== ''
    && typeof v.amount === 'number' && Number.isFinite(v.amount) && v.amount > 0 && typeof v.at === 'number'
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '')
const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** The payout a refund payload describes, or null when it names no shift, method or amount. Pure; the payload is read,
 *  never changed (A11 fingerprint). The method is the chosen payout method of a split order, else the sale's. */
export function paidRefundFromPayload(
  refundKey: string,
  shiftId: string | null | undefined,
  payload: Readonly<Record<string, unknown>>,
  extraOrderIds: readonly string[] = [],
  at: number = Date.now(),
): PaidRefund | null {
  const method = text(payload.payoutMethod) || text(payload.paymentMethod)
  const amount = finite(payload.refundAmount) ?? finite(payload.total)
  const orderIds = [...new Set([payload.orderId, payload.saleOrderUuid, ...extraOrderIds].filter((v): v is string => typeof v === 'string' && v !== ''))]
  const saleShiftId = payload.saleShiftId
  const entry = {
    refundKey, orderIds, shiftId: shiftId ?? '', method, amount: amount ?? 0, at,
    ...(saleShiftId === null || typeof saleShiftId === 'string' ? { saleShiftId } : {}),
  }
  return isEntry(entry) ? entry : null
}

/** Small persistent record of the payouts of acknowledged refunds, for the shift recap without a fresh server answer.
 *  Best effort and bounded; the server's figures are the authority. Kept beside the stored recap, not in the journal:
 *  nothing may depend on it to send or settle a refund. */
export class PaidRefunds {
  /** Serializes {@link addMany}: each call reads the stored list only after the previous write landed. */
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private kv: KV) {}

  entries(): PaidRefund[] {
    const raw = readJSON<unknown>(this.kv, PAID_REFUNDS_KEY, [])
    return this.live(Array.isArray(raw) ? raw.filter(isEntry) : [])
  }

  private live(entries: PaidRefund[]): PaidRefund[] {
    const cutoff = Date.now() - PAID_REFUNDS_TTL_MS
    return entries.filter((e) => e.at >= cutoff).slice(-PAID_REFUNDS_MAX)
  }

  /** Remember payouts. Resolves only once stored and REJECTS otherwise. A refund already stored (same key) keeps its
   *  first time. */
  addMany(incoming: readonly PaidRefund[]): Promise<void> {
    if (!incoming.length) return Promise.resolve()
    const run = this.chain.then(() => {
      const kept = this.entries()
      const keys = new Set(kept.map((e) => e.refundKey))
      const added = incoming.filter((e, i) => !keys.has(e.refundKey) && incoming.findIndex((x) => x.refundKey === e.refundKey) === i)
      if (!added.length) return undefined
      return this.kv.setDurable(PAID_REFUNDS_KEY, JSON.stringify(this.live([...kept, ...added])))
    })
    this.chain = run.catch(() => {})
    return run
  }

  /** Resolves when every addMany queued so far has settled. */
  idle(): Promise<unknown> {
    return this.chain
  }
}
