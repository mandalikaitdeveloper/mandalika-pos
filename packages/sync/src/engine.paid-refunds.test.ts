import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine, type ApiLike } from './engine'
import { JournalOutboxStore } from './journalOutboxStore'
import { PAID_REFUNDS_KEY, paidRefundFromPayload } from './paidRefunds'
import { JOURNAL_KV_KEY } from './journalOutboxStore'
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

  it('lives in the app storage next to the recap, never in the journal, and the acked row is pruned', async () => {
    vi.useRealTimers()
    const fj = createFakeJournal()
    const { kv: prefs, store: stored } = controllableKV()
    const store = await JournalOutboxStore.open(fj.plugin, prefs)
    const engine = new SyncEngine({ request: okAll }, {}, prefs, { actor: () => ({ outletId: 'out', userId: 'u', shiftId: 'A' }), outboxStore: store })
    await engine.enqueue('refund', payload)
    vi.stubGlobal('navigator', { onLine: true })
    await engine.flushNow()
    expect(stored.has(PAID_REFUNDS_KEY)).toBe(true)
    expect(fj.persisted.meta.has(PAID_REFUNDS_KEY)).toBe(false)
    expect(fj.persisted.rows.size).toBe(0)
  })

  it('never holds a sent refund in the queue when it cannot be written', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { kv, ctl } = controllableKV()
    ctl.modeFor = (key) => (key === PAID_REFUNDS_KEY ? 'reject' : undefined)
    const engine = engineOn(kv)
    await engine.enqueue('refund', payload)
    vi.stubGlobal('navigator', { onLine: true })
    await engine.flushNow()
    expect(ctl.attempts.some((a) => a.key === PAID_REFUNDS_KEY)).toBe(true)
    expect(engine.outbox.all()).toEqual([])
    expect(engine.syncedRefundOrderIds().has('o1')).toBe(true)
  })

  it.each([['the payout is stored', false], ['the payout could not be stored either', true]])(
    'counts a confirmed refund once while its row waits for another write: %s', async (_what, payoutFails) => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const { kv, store, ctl } = controllableKV()
      ctl.modeFor = (key) => (key === JOURNAL_KV_KEY || (payoutFails && key === PAID_REFUNDS_KEY) ? 'reject' : undefined)
      const engine = engineOn(kv)
      await engine.enqueue('refund', payload)
      vi.stubGlobal('navigator', { onLine: true })
      await engine.flushNow()
      expect(engine.outbox.all().map((i) => i.status)).toEqual(['acked'])
      expect(store.has(PAID_REFUNDS_KEY)).toBe(!payoutFails)
      expect(engine.paidRefunds()).toHaveLength(1)
    })

  it('names the order by the id the server gave, for a sale that was not sent yet', async () => {
    const withId = (async (_m: string, _p: string, body: Body) => ({
      data: { processed: body.items.length, version: 0, results: body.items.map((i) => ({ idempotencyKey: i.idempotencyKey, status: 'ok', orderId: 'srv1' })) },
    })) as unknown as ApiLike['request']
    const engine = new SyncEngine({ request: withId }, {}, controllableKV().kv, { actor: () => ({ outletId: 'out', userId: 'u', shiftId: 'A' }) })
    await engine.enqueue('refund', { ...payload, orderId: undefined, saleOrderUuid: 'u1' })
    vi.stubGlobal('navigator', { onLine: true })
    await engine.flushNow()
    expect(engine.paidRefunds().map((p) => [...p.orderIds].sort())).toEqual([['srv1', 'u1']])
  })

  it('takes a refund that was sent past the queue (a sale of another outlet)', async () => {
    const { kv } = controllableKV()
    const engine = engineOn(kv)
    await engine.notePaidRefund('r1', 'A', { orderId: 'o9', saleShiftId: null, paymentMethod: 'cash', refundAmount: 50000 })
    await engine.notePaidRefund('r1', 'A', { orderId: 'o9', saleShiftId: null, paymentMethod: 'cash', refundAmount: 50000 })
    await engine.notePaidRefund('r2', null, { orderId: 'o9', saleShiftId: null, paymentMethod: 'cash', refundAmount: 50000 })
    expect(engineOn(kv).paidRefunds()).toEqual([
      { refundKey: 'r1', orderIds: ['o9'], shiftId: 'A', saleShiftId: null, method: 'cash', amount: 50000, at: Date.now() }])
  })
})
