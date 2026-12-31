import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '../lib/hookHarness'
import type { HeldPoints } from '../cashier/pointHold'
import { usePointHold } from './usePointHold'

const holdPoints = vi.hoisted(() => vi.fn())
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('../lib/hookHarness')).hooks }))
vi.mock('../api', () => ({ api: { holdPoints } }))

const HELD = { held: true, reason: '', available: 0 }
const refuse = (reason: string, available = 0) => ({ held: false, reason, available })

let input = { checkoutOpen: true, online: true, frozen: false, isCorrection: false, customerId: 'c1' as string | null, points: 200, rate: 100, splitUuid: null as string | null, hasLines: false, saleUuid: 'cart-1', cartUuid: 'cart-1' }
const INITIAL = input
const onRefused = vi.fn()

function start(over: Partial<typeof input> = {}) {
  input = { ...INITIAL, ...over }
  let held: HeldPoints | null = null
  const setHeld = (next: HeldPoints | null | ((h: HeldPoints | null) => HeldPoints | null)) => { held = typeof next === 'function' ? next(held) : next }
  const render = mount(() => usePointHold({ ...input, held, setHeld, saleUuid: () => input.saleUuid, cartUuid: () => input.cartUuid, onRefused }))
  return async (change: Partial<typeof input> = {}, ms = 400) => {
    input = { ...input, ...change }
    render()
    await vi.advanceTimersByTimeAsync(ms)
    return render()
  }
}

beforeEach(() => { vi.useFakeTimers(); holdPoints.mockReset().mockResolvedValue(HELD); onRefused.mockReset() })
afterEach(() => { vi.useRealTimers() })

describe('usePointHold', () => {
  it('asks the server to hold the points of this sale', async () => {
    const step = start()
    const out = await step()
    expect(holdPoints).toHaveBeenCalledExactlyOnceWith({ orderUuid: 'cart-1', customerId: 'c1', points: 200, redemptionRate: 100 })
    expect([out.status, out.confirmed()]).toEqual(['held', true])
  })

  it.each([
    { checkoutOpen: false }, { online: false }, { isCorrection: true }, { frozen: true }, { customerId: null }, { points: 0 },
  ])('asks nothing with %o', async (over) => {
    await start(over)()
    expect(holdPoints).not.toHaveBeenCalled()
  })

  it('is not confirmed while the answer is out, and failed without one until it is asked again', async () => {
    holdPoints.mockRejectedValueOnce(new Error('x'))
    const step = start()
    expect((await step({}, 0)).status).toBe('checking')
    const failed = await step()
    expect([failed.status, failed.confirmed()]).toEqual(['failed', false])
    failed.retry()
    expect((await step()).status).toBe('held')
    expect(holdPoints).toHaveBeenCalledTimes(2)
  })

  it('does not drop a request that is still out when asked again', async () => {
    let answer!: (v: unknown) => void
    holdPoints.mockReturnValueOnce(new Promise((r) => { answer = r }))
    const step = start()
    const out = await step()
    out.retry()
    await step()
    expect(holdPoints).toHaveBeenCalledTimes(1)
    answer(HELD)
    expect((await step({}, 0)).status).toBe('held')
  })

  it('names the uuid the cart had before, so its own hold does not block it', async () => {
    const step = start()
    await step()
    const out = await step({ splitUuid: 's1', saleUuid: 's1' })
    expect(holdPoints).toHaveBeenLastCalledWith({ orderUuid: 's1', customerId: 'c1', points: 200, redemptionRate: 100, releaseOrderUuid: 'cart-1' })
    expect(out.status).toBe('held')
  })

  it('releases when the points or the customer are taken off, not when the checkout closes', async () => {
    const step = start()
    await step()
    await step({ checkoutOpen: false })
    expect(holdPoints).toHaveBeenCalledTimes(1)
    await step({ points: 0 })
    expect(holdPoints).toHaveBeenLastCalledWith({ orderUuid: 'cart-1', points: 0 })
    await step({ customerId: null })
    expect(holdPoints).toHaveBeenCalledTimes(2)
  })

  it('never releases the hold of a sale that was queued', async () => {
    const step = start()
    const out = await step()
    await step({ frozen: true })
    out.forget()
    await step({ frozen: false, checkoutOpen: false, customerId: null, points: 0 })
    expect(holdPoints).toHaveBeenCalledTimes(1)
  })

  it('ignores a late answer for an older number', async () => {
    let answer!: (v: unknown) => void
    holdPoints.mockReturnValueOnce(new Promise((r) => { answer = r }))
    const step = start()
    await step()
    await step({ points: 100 }, 100)
    answer(refuse('not_enough', 0))
    await step({}, 0)
    expect(onRefused).not.toHaveBeenCalled()
  })

  it('lowers the points to what the server has, and remembers that limit for this customer', async () => {
    holdPoints.mockResolvedValueOnce(refuse('not_enough', 120))
    const step = start()
    const out = await step()
    expect(onRefused).toHaveBeenCalledExactlyOnceWith(120, 'Saldo poin sekarang 120. Jumlah poin disesuaikan, cek total.')
    expect(out.available).toBe(120)
    expect((await step({ points: 120 })).status).toBe('held')
    expect((await step({ points: 0 })).available).toBe(120)
    expect((await step({ customerId: 'c2' })).available).toBeNull()
  })

  it('does not carry the limit of the open cart into a correction', async () => {
    holdPoints.mockResolvedValueOnce(refuse('not_enough', 30))
    const step = start()
    expect((await step()).available).toBe(30)
    expect((await step({ isCorrection: true })).available).toBeNull()
  })

  it.each([{ isCorrection: true }, { frozen: true }])('ignores a refusal that arrives with %o', async (change) => {
    let answer!: (v: unknown) => void
    holdPoints.mockReturnValueOnce(new Promise((r) => { answer = r }))
    const step = start()
    await step()
    await step(change, 0)
    answer(refuse('not_enough', 30))
    await step({}, 0)
    expect(onRefused).not.toHaveBeenCalled()
  })

  it('names the own uuid of the cart when a split starts before anything was asked, as after a restart', async () => {
    holdPoints.mockRejectedValueOnce(new Error('x'))
    const step = start({ splitUuid: 's1', saleUuid: 's1' })
    const failed = await step()
    const body = { orderUuid: 's1', customerId: 'c1', points: 200, redemptionRate: 100, releaseOrderUuid: 'cart-1' }
    expect(holdPoints).toHaveBeenLastCalledWith(body)
    // Asked again without an answer the first time: the cart's hold is still named.
    failed.retry()
    await step()
    expect(holdPoints).toHaveBeenCalledTimes(2)
    expect(holdPoints).toHaveBeenLastCalledWith(body)
  })

  it('names no release for a split whose uuid is the cart\'s own', async () => {
    await start({ splitUuid: 'cart-1' })()
    expect(holdPoints).toHaveBeenCalledExactlyOnceWith({ orderUuid: 'cart-1', customerId: 'c1', points: 200, redemptionRate: 100 })
  })

  it('renews every 20 minutes, and a renewal without an answer keeps the confirmation', async () => {
    const step = start()
    await step()
    holdPoints.mockRejectedValueOnce(new Error('x'))
    const out = await step({}, 20 * 60_000)
    expect(holdPoints).toHaveBeenCalledTimes(2)
    expect([out.status, out.confirmed()]).toEqual(['held', true])
  })

  it('keeps confirmed points when a payment is entered and the renewal is refused', async () => {
    const step = start()
    await step()
    holdPoints.mockResolvedValueOnce(refuse('not_enough', 0))
    const out = await step({ hasLines: true }, 20 * 60_000)
    expect(onRefused).not.toHaveBeenCalled()
    expect(out.status).toBe('held')
  })

  it('online: a changed number is unconfirmed until the server answers for it', async () => {
    const step = start()
    await step()
    expect((await step({ points: 150 }, 0)).confirmed()).toBe(false)
    holdPoints.mockRejectedValueOnce(new Error('x'))
    const failed = await step()
    expect([failed.status, failed.confirmed()]).toEqual(['failed', false])
    // The server may have taken the lower number: the higher one is asked for again.
    expect((await step({ points: 200 }, 0)).confirmed()).toBe(false)
  })

  it('keeps the confirmation for fewer points offline, not for more or for another sale', async () => {
    const step = start()
    await step()
    expect((await step({ online: false, points: 150 })).confirmed()).toBe(true)
    expect((await step({ points: 250 })).confirmed()).toBe(false)
    expect((await step({ points: 200, saleUuid: 'cart-2' })).confirmed()).toBe(false)
  })
})
