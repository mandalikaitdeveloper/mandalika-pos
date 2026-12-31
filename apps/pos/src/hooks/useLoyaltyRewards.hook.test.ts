import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CartItem } from '@mandalika/api'
import { mount } from '../lib/hookHarness'
import { useLoyaltyRewards } from './useLoyaltyRewards'

const preview = vi.hoisted(() => vi.fn())
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('../lib/hookHarness')).hooks }))
vi.mock('../api', () => ({ api: { loyaltyPreview: preview } }))

const line: CartItem = { productId: 'p', productName: 'P', variantSize: 'M', price: 100000, quantity: 1, subtotal: 100000 }
const reward = { conditionId: 'k', conditionName: 'Gift', products: [] }
const base = { customerId: 'c1', enabled: true, online: true, paused: false, checkoutOpen: false, cart: [line], total: 100000 } as Parameters<typeof useLoyaltyRewards>[0]

let input = base
function start(over: Partial<typeof base> = {}) {
  input = { ...base, ...over }
  const render = mount(() => useLoyaltyRewards(input))
  return async (change: Partial<typeof base> = {}) => {
    input = { ...input, ...change }
    render()
    await vi.advanceTimersByTimeAsync(400)
    return render()
  }
}

beforeEach(() => { vi.useFakeTimers(); preview.mockReset().mockResolvedValue([reward]) })
afterEach(() => { vi.useRealTimers() })

describe('useLoyaltyRewards', () => {
  it('asks for the sale a correction replaces', async () => {
    const step = start({ replacesOrderId: 'o1' })
    const out = await step()
    expect(preview).toHaveBeenLastCalledWith('c1', [line], 100000, undefined, 'o1')
    expect([out.loading, out.failed, out.rewards]).toEqual([false, false, [reward]])
    expect(out.answer).toEqual({ customerId: 'c1', key: out.key, rewards: [reward], failed: false })
  })

  it('tells a list that could not be loaded from an empty one, and asks again', async () => {
    preview.mockRejectedValueOnce(new Error('x'))
    const step = start()
    const out = await step()
    expect([out.failed, out.loading, out.rewards]).toEqual([true, false, []])
    out.retry()
    const again = await step()
    expect([again.failed, again.rewards]).toEqual([false, [reward]])
  })

  it('asks again when the checkout opens, and a failure keeps the answer for the same cart', async () => {
    const step = start()
    await step()
    preview.mockRejectedValueOnce(new Error('x'))
    const out = await step({ checkoutOpen: true })
    expect(preview).toHaveBeenCalledTimes(2)
    expect([out.failed, out.rewards]).toEqual([false, [reward]])
  })

  it('keeps the answer for this cart while offline', async () => {
    const step = start()
    const first = await step()
    const out = await step({ online: false })
    expect(out.rewards).toEqual([])
    expect(out.answer).toEqual(first.answer)
    expect(out.key).toBe(first.key)
  })

  it('asks nothing while a sale is being saved or shown, and forgets the answer of the sold cart', async () => {
    const step = start()
    const first = await step()
    await step({ paused: true, checkoutOpen: true })
    first.forget()
    const out = await step()
    expect(preview).toHaveBeenCalledTimes(1)
    expect(out.answer).toBeNull()
  })

  it('forgets the answer when the customer is taken off', async () => {
    const step = start()
    await step()
    expect((await step({ customerId: null })).answer).toBeNull()
  })
})
