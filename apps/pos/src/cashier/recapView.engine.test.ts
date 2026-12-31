import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { components } from '@mandalika/api'
import { SyncEngine, type ApiLike, type KV } from '@mandalika/sync'
import { aggregate } from './recapAggregate'
import { localShiftData, recapView, type LoadedRecap } from './recapView'
import { recapFigures } from './refundRecap'

// The whole way of a refund: kept in the queue, confirmed by the server, read for the recap without a fresh answer.

type Shift = components['schemas']['Shift']
type Order = components['schemas']['Order']

const methods = [
  { id: 'cash', label: 'Tunai', isEnabled: true, isCash: true },
  { id: 'qris', label: 'QRIS', isEnabled: true, isCash: false },
]
const shift = { id: 'A', status: 'open', openedAt: '2026-12-28T01:00:00Z' } as Shift
const order = (id: string, total: number, over: Partial<Order> = {}): Order =>
  ({ id, orderNumber: `N-${id}`, status: 'completed', paymentMethod: 'cash', total, subtotal: total, discountAmount: 0, taxAmount: 0, items: [], ...over }) as unknown as Order
const memoryKV = (): KV => {
  const m = new Map<string, string>()
  return {
    get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, v) }, remove: (k) => { m.delete(k) },
    setDurable: async (k, v) => { m.set(k, v) }, removeDurable: async (k) => { m.delete(k) },
  }
}
const okAll = (async (_m: string, _p: string, body: { items: { idempotencyKey: string }[] }) => ({
  data: { processed: body.items.length, version: 0, results: body.items.map((i) => ({ idempotencyKey: i.idempotencyKey, status: 'ok' })) },
})) as unknown as ApiLike['request']

beforeEach(() => { vi.stubGlobal('navigator', { onLine: false }) })
afterEach(() => { vi.unstubAllGlobals() })

describe('a refund paid out of this drawer after the stored copy', () => {
  const byMethod = (engine: SyncEngine, orders: Order[]) => {
    const loaded: LoadedRecap = { shift, orders, flows: [], stale: true, savedAt: Date.now() - 60_000 }
    const v = recapView({ header: shift, loaded, local: localShiftData(engine), methods })
    return recapFigures(aggregate(v.orders ?? [], methods), v.shift, engine.queuedRefunds(), v.orders).byMethod
  }
  const sentLater = async (payload: Record<string, unknown>, orders: Order[]) => {
    const engine = new SyncEngine({ request: okAll }, {}, memoryKV(), { actor: () => ({ outletId: 'out', userId: 'u', shiftId: 'A' }) })
    await engine.enqueue('refund', payload)
    const queued = byMethod(engine, orders)
    vi.stubGlobal('navigator', { onLine: true })
    await engine.flushNow()
    expect(engine.queuedRefunds()).toEqual([])
    return { queued, confirmed: byMethod(engine, orders) }
  }

  it('of an older sale: is off the cash before and after the server confirmed it', async () => {
    const r = await sentLater({ orderId: 'old', paymentMethod: 'cash', total: 100000, saleShiftId: 'OLD' }, [order('o1', 600000)])
    expect(r).toEqual({ queued: { cash: 500000 }, confirmed: { cash: 500000 } })
  })

  it('of a split sale of this shift: leaves through the chosen method before and after', async () => {
    const split = order('o1', 100000, { shiftId: 'A', tenders: [{ method: 'cash', amount: 40000 }, { method: 'qris', amount: 60000 }] as Order['tenders'] })
    const r = await sentLater({ orderId: 'o1', paymentMethod: 'cash', payoutMethod: 'qris', total: 100000, saleShiftId: 'A' }, [split])
    expect(r.confirmed).toEqual(r.queued)
    expect(r.confirmed).toEqual({ cash: 40000, qris: -40000 })
  })
})

describe('two equal cash entries, one sent and one waiting', () => {
  it('count twice together, the sent one once although the copy holds it', async () => {
    const answered = (async (_m: string, _p: string, body: { items: { idempotencyKey: string }[] }) => ({
      data: { processed: body.items.length, version: 0, results: body.items.map((i) => ({ idempotencyKey: i.idempotencyKey, status: 'ok', orderId: 'flow-1' })) },
    })) as unknown as ApiLike['request']
    const engine = new SyncEngine({ request: answered }, {}, memoryKV(), { actor: () => ({ outletId: 'out', userId: 'u', shiftId: 'A' }) })
    const entry = { shiftId: 'A', type: 'in', amount: 5000, description: 'parkir' }
    await engine.enqueue('cash_flow', entry)
    vi.stubGlobal('navigator', { onLine: true })
    await engine.flushNow()
    await engine.idle()
    vi.stubGlobal('navigator', { onLine: false })
    await engine.enqueue('cash_flow', entry)
    const loaded: LoadedRecap = { shift, orders: [], flows: [{ id: 'flow-1', type: 'in', amount: 5000 } as never], stale: true, savedAt: Date.now() }
    const v = recapView({ header: shift, loaded, local: localShiftData(engine), methods })
    expect(v.flows.reduce((n, f) => n + f.amount, 0)).toBe(10000)
    // A copy made before the sent one arrived: it is added from what the tablet remembers.
    const older = recapView({ header: shift, loaded: { ...loaded, flows: [] }, local: localShiftData(engine), methods })
    expect(older.flows.reduce((n, f) => n + f.amount, 0)).toBe(10000)
  })
})
