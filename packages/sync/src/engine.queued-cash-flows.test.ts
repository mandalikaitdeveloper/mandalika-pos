import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine, type ActorContext, type ApiLike } from './engine'
import { controllableKV } from './testFixtures/controllableKV'

// The shift recap needs the cash entries the server does not have yet: they are in no server answer.

type Body = { items: { idempotencyKey: string; payload: { description?: string } }[] }
const api = (request: unknown): ApiLike => ({ request: request as ApiLike['request'] })

beforeEach(() => {
  vi.stubGlobal('navigator', { onLine: false }) // enqueue must not auto-flush
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-11T03:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function make(request: unknown = vi.fn()) {
  const { kv } = controllableKV()
  let shiftId: string | null = 'shift-1'
  const actor = (): ActorContext => ({ outletId: 'outlet-a', userId: 'user-a', shiftId })
  const engine = new SyncEngine(api(request), {}, kv, { actor })
  return { engine, setShift: (id: string | null) => { shiftId = id } }
}

const entry = (description: string, over: Record<string, unknown> = {}) => ({ shiftId: 'shift-1', type: 'in', amount: 50_000, description, ...over })

describe('queuedCashFlows', () => {
  it('lists queued entries oldest first, with the shift of the capture, and only cash entries', async () => {
    const { engine, setShift } = make()
    const first = await engine.enqueue('cash_flow', entry('pertama', { shiftId: 'typed-in-payload' })) // the capture decides
    await engine.enqueue('order', { total: 1 })
    setShift(null) // a shift opened offline has no id yet
    const second = await engine.enqueue('cash_flow', entry('kedua', { shiftId: null, type: 'out', amount: 'x' }))
    expect(engine.queuedCashFlows()).toEqual([
      { idempotencyKey: first.idempotencyKey, shiftId: 'shift-1', parked: false, type: 'in', amount: 50_000, description: 'pertama', capturedAt: '2026-10-11T03:00:00.000Z' },
      { idempotencyKey: second.idempotencyKey, shiftId: null, parked: false, type: 'out', amount: 0, description: 'kedua', capturedAt: '2026-10-11T03:00:00.000Z' },
    ])
  })

  it('drops an acknowledged entry, marks a refused one as parked, and leaves the payload as captured', async () => {
    const request = vi.fn(async (_m: string, _p: string, body: Body) => ({
      data: {
        processed: 1, version: 0,
        results: body.items.map((i) => i.payload.description === 'diterima'
          ? { idempotencyKey: i.idempotencyKey, status: 'ok' }
          : { idempotencyKey: i.idempotencyKey, status: 'error', error: 'ditolak', code: 'rejected', retryable: false }),
      },
    }))
    const { engine } = make(request)
    await engine.enqueue('cash_flow', entry('diterima'))
    await engine.enqueue('cash_flow', entry('ditolak'))
    const before = structuredClone(engine.outbox.all()[1].payload)
    vi.stubGlobal('navigator', { onLine: true })
    await engine.flushNow()
    expect(engine.queuedCashFlows()).toMatchObject([{ description: 'ditolak', parked: true }])
    expect(engine.outbox.all().find((i) => i.payload.description === 'ditolak')?.payload).toEqual(before)
  })
})

it('queuedCashFlows skips an acknowledged row that is still stored (a skipped prune)', () => {
  const row = (idempotencyKey: string, status: string, seq: number) =>
    ({ idempotencyKey, status, seq, type: 'cash_flow', payload: entry(idempotencyKey), clientCreatedAt: '2026-10-11T02:00:00.000Z' })
  const { kv } = controllableKV()
  kv.set('mandalika.pos.outbox', JSON.stringify([row('dev:done', 'acked', 1), row('dev:wait', 'pending', 2)]))
  const engine = new SyncEngine(api(vi.fn()), {}, kv, { actor: null })
  expect(engine.queuedCashFlows().map((c) => c.idempotencyKey)).toEqual(['dev:wait'])
})
