import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine, type ApiLike } from './engine'
import { JournalOutboxStore } from './journalOutboxStore'
import { PAID_REFUNDS_KEY, paidRefundFromPayload } from './paidRefunds'
import { createFakeJournal } from './testFixtures/fakeJournal'
import { controllableKV } from './testFixtures/controllableKV'

// The shift recap without a fresh server answer needs to know what an acknowledged refund took out of the drawer.

type Body = { items: { idempotencyKey: string }[] }
const okAll = (async (_m: string, _p: string, body: Body) => ({
  data: { processed: body.items.length, version: 0, results: body.items.map((i) => ({ idempotencyKey: i.idempotencyKey, status: 'ok' })) },
})) as unknown as ApiLike['request']

beforeEach(() => {
  vi.stubGlobal('navigator', { onLine: false })
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-11T03:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const engineOn = (kv: ReturnType<typeof controllableKV>['kv']) => new SyncEngine({ request: okAll }, {}, kv, {
  actor: () => ({ outletId: 'out', userId: 'u', shiftId: 'A' }),
})

const payload = { orderId: 'o1', reason: 'rusak', paymentMethod: 'cash', payoutMethod: 'qris', total: 100000, saleShiftId: 'OLD' }

describe('payouts of acknowledged refunds', () => {
  it('reads the chosen method and the amount paid out, and needs a shift', () => {
    expect(paidRefundFromPayload('k', 'A', { ...payload, refundAmount: 40000 }, [], 5)).toEqual(
      { refundKey: 'k', orderIds: ['o1'], shiftId: 'A', saleShiftId: 'OLD', method: 'qris', amount: 40000, at: 5 })
    expect(paidRefundFromPayload('k', null, payload)).toBeNull()
    expect(paidRefundFromPayload('k', 'A', { orderId: 'o1' })).toBeNull()
    expect(paidRefundFromPayload('k', 'A', { ...payload, saleShiftId: undefined })).not.toHaveProperty('saleShiftId')
  })

  it('is kept once the refund has left the queue, with the time it was first stored', async () => {
    const { kv, store } = controllableKV()
    const engine = engineOn(kv)
    await engine.enqueue('refund', payload)
    expect(engine.paidRefunds()).toEqual([])
    vi.stubGlobal('navigator', { onLine: true })
    await engine.flushNow()
    const kept = [expect.objectContaining({ shiftId: 'A', method: 'qris', amount: 100000, at: Date.now() })]
    expect(engine.paidRefunds()).toEqual(kept)
    expect(engine.queuedRefunds()).toEqual([])
    expect(store.has(PAID_REFUNDS_KEY)).toBe(true)
    expect(engineOn(kv).paidRefunds()).toEqual(kept)
  })

  it('is stored through the journal too, and the acked row is pruned', async () => {
    vi.useRealTimers()
    const fj = createFakeJournal()
    const prefs = controllableKV().kv
    const store = await JournalOutboxStore.open(fj.plugin, prefs)
    const engine = new SyncEngine({ request: okAll }, {}, prefs, { actor: () => ({ outletId: 'out', userId: 'u', shiftId: 'A' }), outboxStore: store })
    await engine.enqueue('refund', payload)
    vi.stubGlobal('navigator', { onLine: true })
    await engine.flushNow()
    expect(fj.persisted.meta.has(PAID_REFUNDS_KEY)).toBe(true)
    expect(fj.persisted.rows.size).toBe(0)
  })
})
