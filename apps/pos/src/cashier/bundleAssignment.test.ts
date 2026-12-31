import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import { assignmentForGifts } from './bundleAssignment'
import { computeBundleFreed } from './bundle'

type CartItem = components['schemas']['CartItem']

const line = (productId: string, price: number, quantity = 1): CartItem => ({ productId, productName: `P-${productId}`, variantSize: 'S', price, quantity, subtotal: price * quantity })
const gift = (productId: string, net: number, quantity = 1) => ({ productId, productName: `P-${productId}`, variantSize: 'S', net, quantity })
const three = { slots: [{ productKeys: ['a', 'b', 'c', 'd'], quantity: 3 }], bundlePrice: 350 }
const paid = [line('a', 100), line('b', 120), line('c', 150), line('d', 180)]
const freedOf = (cfg: typeof three, cart: CartItem[], assignment: Parameters<typeof computeBundleFreed>[2]) =>
  computeBundleFreed(cfg, cart, assignment)!.map((f) => [f.productId, f.net])
const chosen = (cfg: typeof three, cart: CartItem[], gifts: ReturnType<typeof gift>[]) => {
  const found = assignmentForGifts(cfg, cart, gifts)!
  return { samePrice: found.samePrice, freed: freedOf(cfg, cart, found.assignment), refs: found.assignment[0].map((r) => r.productId).sort() }
}

describe('assignmentForGifts', () => {
  it('finds bottles that are not neighbours by price', () => {
    // 100 + 120 + 180 = 400: the cheapest bottle goes down to 50.
    expect(chosen(three, paid, [gift('a', 50)])).toEqual({ samePrice: true, freed: [['a', 50]], refs: ['a', 'b', 'd'] })
  })
  it('takes the same bottles at another price when the price changed', () => {
    const found = chosen(three, paid, [gift('a', 55)])
    expect(found.samePrice).toBe(false)
    expect(found.freed[0][0]).toBe('a')
  })
  it('is undefined when the gift is not among the paid bottles, or the bundle cannot be made', () => {
    expect(assignmentForGifts(three, paid, [gift('z', 0)])).toBeUndefined()
    expect(assignmentForGifts(three, [line('a', 100)], [gift('a', 0)])).toBeUndefined()
    expect(assignmentForGifts(null, paid, [gift('a', 0)])).toBeUndefined()
  })
  it('finds a choice that comes late among many, trying the given bottles first', () => {
    const many = Array.from({ length: 14 }, (_, i) => line(`k${i}`, 100 + i))
    const free = { slots: [{ productKeys: many.map((c) => c.productId), quantity: 5 }], bundlePrice: 0, maxApplications: 1 }
    const given = many.slice(9).map((c) => gift(c.productId, 0))
    expect(chosen(free, many, given).refs).toEqual(given.map((g) => g.productId).sort())
    const six = [line('a', 100), line('b', 120), line('c', 150), line('d', 180), line('e', 210), line('f', 260)]
    const cfg = { slots: [{ productKeys: six.map((c) => c.productId), quantity: 3 }], bundlePrice: 500, maxApplications: 1 }
    const then = computeBundleFreed(cfg, six, { 0: ['a', 'e', 'f'].map((productId) => ({ productId, variantSize: 'S' })) })!
    const found = chosen(cfg, six, then.map((f) => gift(f.productId, f.net, f.quantity)))
    expect(found).toMatchObject({ samePrice: true, refs: ['a', 'e', 'f'] })
  })
  it('chooses per slot', () => {
    const two = { slots: [{ productKeys: ['a', 'b'], quantity: 1 }, { productKeys: ['c', 'd'], quantity: 1 }], bundlePrice: 150, maxApplications: 1 }
    const found = assignmentForGifts(two, paid, [gift('b', 0), gift('d', 150)])!
    expect([found.assignment[0][0].productId, found.assignment[1][0].productId]).toEqual(['b', 'd'])
    expect(found.samePrice).toBe(true)
  })
})
