import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PAID_REFUNDS_KEY, PAID_REFUNDS_MAX, PAID_REFUNDS_TTL_MS, PaidRefunds, type PaidRefund } from './paidRefunds'
import { controllableKV } from './testFixtures/controllableKV'

const NOW = new Date('2026-10-11T03:00:00Z').getTime()
const entry = (refundKey: string, over: Partial<PaidRefund> = {}): PaidRefund =>
  ({ refundKey, orderIds: ['o'], shiftId: 'A', saleShiftId: 'OLD', method: 'cash', amount: 1000, at: NOW, ...over })
const keys = (p: PaidRefunds) => p.entries().map((e) => e.refundKey)

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterEach(() => { vi.useRealTimers() })

describe('the stored payouts of sent refunds', () => {
  it('keeps both of two that arrive at the same moment', async () => {
    const { kv, ctl } = controllableKV()
    ctl.mode = 'hold'
    const store = new PaidRefunds(kv)
    const both = Promise.all([store.addMany([entry('a')]), store.addMany([entry('b')])])
    await vi.waitFor(() => expect(ctl.held).toHaveLength(1))
    ctl.held[0].resolve()
    await vi.waitFor(() => expect(ctl.held).toHaveLength(2))
    ctl.held[1].resolve()
    await both
    expect(keys(store)).toEqual(['a', 'b'])
  })

  it('goes on after a write that failed', async () => {
    const { kv, ctl } = controllableKV()
    const store = new PaidRefunds(kv)
    ctl.mode = 'reject'
    await expect(store.addMany([entry('a')])).rejects.toThrow()
    ctl.mode = 'ok'
    await store.addMany([entry('b')])
    expect(keys(store)).toEqual(['b'])
  })

  it('keeps the first time of a refund that is noted again', async () => {
    const store = new PaidRefunds(controllableKV().kv)
    await store.addMany([entry('a')])
    await store.addMany([entry('a', { at: NOW + 5000 }), entry('b'), entry('b')])
    expect(store.entries()).toEqual([entry('a'), entry('b')])
  })

  it('drops what is older than the window and all but the newest', async () => {
    const store = new PaidRefunds(controllableKV().kv)
    await store.addMany([entry('old', { at: NOW - PAID_REFUNDS_TTL_MS - 1 }), entry('edge', { at: NOW - PAID_REFUNDS_TTL_MS })])
    expect(keys(store)).toEqual(['edge'])
    await store.addMany(Array.from({ length: PAID_REFUNDS_MAX }, (_, i) => entry(`n${i}`)))
    expect(store.entries()).toHaveLength(PAID_REFUNDS_MAX)
    expect(keys(store)[0]).toBe('n0')
  })

  it.each([
    ['not a list', '{"a":1}'], ['not JSON', '{'], ['an entry without a method', JSON.stringify([entry('x', { method: '' })])],
    ['an entry with a broken amount', JSON.stringify([{ ...entry('x'), amount: '5' }])], ['an entry of nothing', '[null]'],
  ])('ignores stored data that is %s', (_what, raw) => {
    expect(new PaidRefunds(controllableKV({ [PAID_REFUNDS_KEY]: raw }).kv).entries()).toEqual([])
  })
})
