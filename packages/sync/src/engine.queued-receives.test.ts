import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncEngine, type ApiLike } from './engine'
import { controllableKV } from './testFixtures/controllableKV'

// A receipt that waits on the tablet must not be offered a second time, and one the server took must leave the list.

type Body = { items: { idempotencyKey: string; payload: { transferId: string } }[] }
const transfers = [{ id: 't1', transferNo: 'TRF-1' }, { id: 't2', transferNo: 'TRF-2' }]
let answer: 'ok' | 'duplicate' | 'refused' | 'down'

beforeEach(() => {
  answer = 'ok'
  vi.stubGlobal('navigator', { onLine: false }) // enqueue must not auto-flush
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function make() {
  const polls: ((v: { data: unknown }) => void)[] = []
  const paths: string[] = []
  const state = { holdPolls: false }
  const request = vi.fn(async (_m: string, path: string, body?: Body) => {
    paths.push(path)
    if (path === '/api/v1/sync/inbound-transfers') {
      if (state.holdPolls) return new Promise<{ data: unknown }>((resolve) => { polls.push(resolve) })
      return { data: transfers.slice(1) }
    }
    if (path === '/api/v1/sync/batch') {
      if (answer === 'down') throw new Error('offline')
      return {
        data: {
          processed: 1, version: 0,
          results: body!.items.map((i) => answer === 'refused'
            ? { idempotencyKey: i.idempotencyKey, status: 'error', error: 'ditolak', code: 'rejected', retryable: false }
            : { idempotencyKey: i.idempotencyKey, status: answer }),
        },
      }
    }
    return { data: { version: 0 } }
  })
  const { kv } = controllableKV()
  kv.set('mandalika.pos.inboundTransfers', JSON.stringify(transfers))
  const engine = new SyncEngine({ request: request as ApiLike['request'] }, {}, kv, { actor: () => ({ outletId: 'outlet-a', userId: 'user-a', shiftId: null }) })
  const receive = (transferId: string) => engine.enqueueTransferReceive({ orderUuid: `uuid-${transferId}`, transferId, items: [], approvalGrantId: 'g' })
  const ids = () => engine.getInboundTransfers().map((t) => t.id)
  const goOnline = () => vi.stubGlobal('navigator', { onLine: true })
  return { engine, receive, ids, goOnline, paths, polls, state }
}

describe('queuedReceives', () => {
  it('lists a waiting receipt, also while it is retried', async () => {
    const m = make()
    await m.receive('t1')
    expect(m.engine.queuedReceives()).toEqual([{ transferId: 't1', parked: false }])
    answer = 'down'
    m.goOnline()
    await m.engine.flushNow()
    expect(m.engine.queuedReceives()).toEqual([{ transferId: 't1', parked: false }])
    expect(m.ids()).toEqual(['t1', 't2'])
  })

  it('marks a refused receipt as parked and keeps the transfer', async () => {
    const m = make()
    await m.receive('t1')
    answer = 'refused'
    m.goOnline()
    await m.engine.flushNow()
    expect(m.engine.queuedReceives()).toEqual([{ transferId: 't1', parked: true }])
    expect(m.ids()).toEqual(['t1', 't2'])
  })

  it.each(['ok', 'duplicate'] as const)('takes the transfer off the list once the server took the receipt (%s)', async (status) => {
    const m = make()
    await m.receive('t1')
    answer = status
    m.goOnline()
    await m.engine.flushNow()
    expect(m.engine.queuedReceives()).toEqual([])
    expect(m.ids()).toEqual(['t2'])
  })

  it('drops a poll answer asked before the acceptance, and takes a later one', async () => {
    const m = make()
    await m.receive('t1')
    m.goOnline()
    m.state.holdPolls = true
    const early = m.engine.pollInbound()
    await m.engine.flushNow()
    m.polls[0]({ data: transfers }) // asked while the transfer was still open
    await early
    expect(m.ids()).toEqual(['t2'])
    // A refused difference has to come back: the id is not hidden for good.
    const later = m.engine.pollInbound()
    m.polls[1]({ data: transfers })
    await later
    expect(m.ids()).toEqual(['t1', 't2'])
  })

  it('asks the server again after the acceptance, but never in flush-only mode', async () => {
    for (const flushOnly of [false, true]) {
      const m = make()
      await m.receive('t1')
      const stop = m.engine.start(3_600_000, { flushOnly })
      m.goOnline()
      await m.engine.flushNow()
      await vi.waitFor(() => expect(m.engine.queuedReceives()).toEqual([]))
      await Promise.resolve()
      expect(m.paths.includes('/api/v1/sync/inbound-transfers'), `flushOnly ${flushOnly}`).toBe(!flushOnly)
      expect(m.ids()).toEqual(['t2'])
      stop()
    }
  })
})
