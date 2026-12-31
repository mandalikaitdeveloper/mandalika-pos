import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine, type ActorContext, type ApiLike } from './engine'
import { SENT_CASH_FLOWS_KEY } from './sentCashFlows'
import { SYNCED_REFUNDS_KEY } from './syncedRefunds'
import { controllableKV } from './testFixtures/controllableKV'

// The shift recap matches a cash entry it sent against the server's list by the entry's id.

type Item = { type: string; idempotencyKey: string; payload: Record<string, unknown> }
type Body = { items: Item[] }
const okRequest = () => vi.fn(async (_m: string, _p: string, body: Body) => ({
  data: {
    processed: body.items.length, version: 0,
    results: body.items.map((i) => ({ idempotencyKey: i.idempotencyKey, status: 'ok', orderId: `srv-${String(i.payload.description ?? '')}` })),
  },
}))
const api = (request: unknown): ApiLike => ({ request: request as ApiLike['request'] })
const actor = (): ActorContext => ({ outletId: 'outlet-a', userId: 'user-a', shiftId: 'shift-1' })
const entry = (description: string) => ({ shiftId: 'shift-1', type: 'out', amount: 5000, description })

beforeEach(() => {
  vi.stubGlobal('navigator', { onLine: false })
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-31T03:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const online = () => vi.stubGlobal('navigator', { onLine: true })
const expected = (key: string, description: string) => ({
  key, flowId: `srv-${description}`, shiftId: 'shift-1', type: 'out', amount: 5000, description,
  capturedAt: '2026-12-31T03:00:00.000Z', at: Date.parse('2026-12-31T03:00:00Z'),
})

describe('sentCashFlows', () => {
  it('keeps the server id before the row is pruned, after it and after a restart, once per key', async () => {
    const { kv, store, ctl } = controllableKV()
    // A failing refund memory keeps the acked rows in the queue.
    ctl.modeFor = (k) => (k === SYNCED_REFUNDS_KEY ? 'reject' : undefined)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const engine = new SyncEngine(api(okRequest()), {}, kv, { actor })
    await engine.enqueue('refund', { orderId: 'o1' })
    const { idempotencyKey } = await engine.enqueue('cash_flow', entry('parkir'))
    expect(engine.sentCashFlows()).toEqual([])
    online()
    await engine.flushNow()
    expect(engine.outbox.all().some((i) => i.type === 'cash_flow' && i.status === 'acked')).toBe(true)
    expect(engine.sentCashFlows()).toEqual([expected(idempotencyKey, 'parkir')])
    await engine.idle()

    ctl.modeFor = () => undefined
    const restarted = new SyncEngine(api(okRequest()), {}, kv, { actor })
    await restarted.idle()
    expect(restarted.sentCashFlows()).toEqual([expected(idempotencyKey, 'parkir')])
    expect(store.get(SENT_CASH_FLOWS_KEY)).toContain('srv-parkir')
  })

  it('keeps it when nothing else waits, so the row can be pruned at once', async () => {
    const { kv } = controllableKV()
    const engine = new SyncEngine(api(okRequest()), {}, kv, { actor })
    const { idempotencyKey } = await engine.enqueue('cash_flow', entry('parkir'))
    online()
    await engine.flushNow()
    expect(engine.outbox.all()).toEqual([])
    expect(engine.sentCashFlows()).toEqual([expected(idempotencyKey, 'parkir')])
  })

  it('never holds the queue when its own write fails', async () => {
    const { kv, ctl } = controllableKV()
    ctl.modeFor = (k) => (k === SENT_CASH_FLOWS_KEY ? 'reject' : undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const engine = new SyncEngine(api(okRequest()), {}, kv, { actor })
    await engine.enqueue('cash_flow', entry('parkir'))
    online()
    await engine.flushNow()
    expect(engine.outbox.all()).toEqual([])
    expect(error).toHaveBeenCalled()
  })

  it('stores nothing for an answer without an id, and sends the captured payload unchanged', async () => {
    const request = vi.fn(async (_m: string, _p: string, body: Body) => ({
      data: { processed: body.items.length, version: 0, results: body.items.map((i) => ({ idempotencyKey: i.idempotencyKey, status: 'ok' })) },
    }))
    const { kv } = controllableKV()
    const engine = new SyncEngine(api(request), {}, kv, { actor })
    await engine.enqueue('cash_flow', entry('parkir'))
    const captured = structuredClone(engine.outbox.all()[0]!.payload)
    online()
    await engine.flushNow()
    expect(engine.sentCashFlows()).toEqual([])
    expect((request.mock.calls[0]![2] as Body).items[0]!.payload).toStrictEqual(captured)
  })

  // A closing saved before the app was updated goes out exactly as it was saved.
  it('sends a stored closing without drawerMethods as it is', async () => {
    const request = okRequest()
    const { kv } = controllableKV()
    const payload = { shiftId: 'shift-1', closingCash: 300000, countedByMethod: { cash: 200000 } }
    kv.set('mandalika.pos.outbox', JSON.stringify([
      { idempotencyKey: 'dev:close', status: 'pending', seq: 1, type: 'shift_close', payload, clientCreatedAt: '2026-12-30T10:00:00.000Z', attempts: 0 },
    ]))
    const engine = new SyncEngine(api(request), {}, kv, { actor })
    online()
    await engine.flushNow()
    expect((request.mock.calls[0]![2] as Body).items[0]!.payload).toStrictEqual(payload)
  })
})
