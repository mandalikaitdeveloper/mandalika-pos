import { readJSON, type KV } from './storage'

/** Key in the app storage (not the journal): the cash entries this tablet saw the server acknowledge, with the id the
 *  server gave each. Older bundles ignore it. */
export const SENT_CASH_FLOWS_KEY = 'mandalika.pos.sentCashFlows'
/** Bound: newest entries only, and nothing older than the window (same as the payout memory). */
export const SENT_CASH_FLOWS_MAX = 500
export const SENT_CASH_FLOWS_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** One acknowledged cash entry. A server list is matched against it by `flowId` only. */
export interface SentCashFlow {
  /** Idempotency key of the queued entry. */
  key: string
  flowId: string
  /** Shift stamped at capture; null when the shift had no id yet. */
  shiftId: string | null
  type: string
  amount: number
  description: string
  capturedAt: string
  /** When the tablet first stored it. */
  at: number
}

const isEntry = (e: unknown): e is SentCashFlow => {
  if (!e || typeof e !== 'object') return false
  const v = e as SentCashFlow
  return typeof v.key === 'string' && v.key !== '' && typeof v.flowId === 'string' && v.flowId !== ''
    && (v.shiftId === null || typeof v.shiftId === 'string') && typeof v.type === 'string'
    && typeof v.amount === 'number' && Number.isFinite(v.amount) && typeof v.description === 'string'
    && typeof v.capturedAt === 'string' && typeof v.at === 'number'
}

/** Small persistent record of acknowledged cash entries, for the shift recap without a fresh server answer. Best effort
 *  and bounded; the server's figures are the authority. Nothing may depend on it to send or settle an entry. */
export class SentCashFlows {
  /** Serializes {@link addMany}: each call reads the stored list only after the previous write landed. */
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private kv: KV) {}

  entries(): SentCashFlow[] {
    const raw = readJSON<unknown>(this.kv, SENT_CASH_FLOWS_KEY, [])
    return this.live(Array.isArray(raw) ? raw.filter(isEntry) : [])
  }

  private live(entries: SentCashFlow[]): SentCashFlow[] {
    const cutoff = Date.now() - SENT_CASH_FLOWS_TTL_MS
    return entries.filter((e) => e.at >= cutoff).slice(-SENT_CASH_FLOWS_MAX)
  }

  /** Remember entries. Resolves only once stored and REJECTS otherwise. An entry already stored (same key) keeps its
   *  first time. */
  addMany(incoming: readonly SentCashFlow[]): Promise<void> {
    if (!incoming.length) return Promise.resolve()
    const run = this.chain.then(() => {
      const kept = this.entries()
      const keys = new Set(kept.map((e) => e.key))
      const added = incoming.filter((e, i) => !keys.has(e.key) && incoming.findIndex((x) => x.key === e.key) === i)
      if (!added.length) return undefined
      return this.kv.setDurable(SENT_CASH_FLOWS_KEY, JSON.stringify(this.live([...kept, ...added])))
    })
    this.chain = run.catch(() => {})
    return run
  }

  /** Resolves when every addMany queued so far has settled. */
  idle(): Promise<unknown> {
    return this.chain
  }
}
