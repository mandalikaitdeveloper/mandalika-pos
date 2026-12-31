import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { KNOWN_CUSTOMERS_KEY, KNOWN_CUSTOMERS_TTL_MS, KnownCustomers, OUTBOX_KEY, type KV } from '@mandalika/sync'
import { applyStoredDeletions, forgetDeletedCustomers, withoutDeleted } from './forgetDeletedCustomers'
import { HeldOrdersStore, HELD_ORDERS_TTL_MS, heldOrdersKey, type HeldOrder } from './heldOrders'
import { planHeldRestore } from './heldRestore'
import { openCartKey } from './openCartDraft'
import { splitDraftKey, SPLIT_DRAFT_TTL_MS, type SplitDraft } from './splitDraft'

// A customer deleted at head office (the pull lists the ids) disappears from what the tablet keeps. A sale in
// progress, a paid part and the waiting queue are never touched.

const memKV = () => {
  const m = new Map<string, string>()
  const kv: KV = {
    get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k), keys: () => [...m.keys()],
    setDurable: async (k, v) => void m.set(k, v), removeDurable: async (k) => void m.delete(k),
  }
  return { kv, m }
}
const gone = { id: 'c-gone', name: 'Sari Dewi', phone: '081234567890', points: 7 }
const living = { id: 'c-live', name: 'Budi', phone: '081298765432', points: 3 }
const code = (text: string, customerId?: string) => ({ id: `id-${text}`, code: text, type: 'fixed' as const, value: 100, isActive: true, ...(customerId ? { customerId } : {}) })
const snapshotWith = (kv: KV, over: Record<string, unknown>) => kv.set('mandalika.pos.snapshot', JSON.stringify({ version: 1, ...over }))
const line = { productId: 'p1', productName: 'Parfum', variantSize: '30ml', price: 1000, quantity: 2, subtotal: 2000 }
const held = (id: string, over: Partial<HeldOrder> = {}): HeldOrder => ({
  v: 1, id, name: gone.name, heldAt: Date.now() - 1000, lines: [line], customer: { ...gone }, salesman: null, notes: 'bungkus kado',
  discount: { value: 100, type: 'fixed' }, surcharge: { value: 0, type: 'fixed' }, stagedDiscountType: 'fixed',
  promotions: [{ id: 'pr', name: 'Promo' }], codes: ['KODE'], rewardPicks: {}, loyaltyDropped: false, ...over,
})
const split = (savedAt: number): SplitDraft => ({
  v: 1, orderUuid: 'u-1', savedAt, held: held('u-1', { name: 'Pembayaran terpisah belum selesai' }),
  tenders: [{ method: 'qris', amount: 1000, reference: 'R1' }], total: 2000,
})
const list = (kv: KV, key: string) => new HeldOrdersStore(kv, key).list()

describe('forgetDeletedCustomers: held orders', () => {
  it('takes the customer and the name that came from it out, and keeps the rest, under every outlet', () => {
    const { kv } = memKV()
    const heldAt = new Date(2026, 9, 27, 9, 5).getTime()
    vi.useFakeTimers({ now: heldAt + 1000 })
    try {
      for (const key of [heldOrdersKey('here'), heldOrdersKey('elsewhere')]) {
        kv.set(key, JSON.stringify([held('a', { heldAt, reusePoints: 5 })]))
      }
      snapshotWith(kv, { discountCodes: [code('KODE')] })
      forgetDeletedCustomers([gone.id], kv)
      for (const key of [heldOrdersKey('here'), heldOrdersKey('elsewhere')]) {
        const { reusePoints: _points, ...kept } = held('a', { heldAt, reusePoints: 5 })
        void _points
        expect(list(kv, key)).toEqual([{ ...kept, customer: null, name: 'Pesanan 09:05' }])
        expect(kv.get(key)).not.toContain(gone.phone)
        expect(kv.get(key)).not.toContain(gone.name)
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a typed name, and the order of a living customer as it was', () => {
    const { kv } = memKV()
    const key = heldOrdersKey('o')
    const other = held('b', { customer: { ...living }, name: living.name })
    kv.set(key, JSON.stringify([held('a', { name: 'Meja 3' }), other]))
    forgetDeletedCustomers([gone.id], kv)
    const [a, b] = JSON.parse(kv.get(key)!) as HeldOrder[]
    expect(a).toMatchObject({ name: 'Meja 3', customer: null })
    expect(b).toEqual(other)
  })

  it('takes a personal code out with its customer, also one the list still carries', () => {
    const { kv } = memKV()
    const key = heldOrdersKey('o')
    const mine = held('a', { codes: ['SARIDEWI20', 'SARILAGI', 'kode'] })
    const other = held('b', { customer: { ...living }, name: living.name, codes: ['BUDI10'] })
    kv.set(key, JSON.stringify([mine, other]))
    // SARIDEWI20 is gone from the list; SARILAGI was read just before the deletion and still names her.
    snapshotWith(kv, { discountCodes: [code('KODE'), code('SARILAGI', gone.id), code('BUDI10', living.id)] })
    forgetDeletedCustomers([gone.id], kv)
    const [a, b] = JSON.parse(kv.get(key)!) as HeldOrder[]
    expect(a.codes).toEqual(['kode'])
    expect(b).toEqual(other)
  })

  it('keeps an entry it does not recognise', () => {
    const { kv } = memKV()
    const key = heldOrdersKey('o')
    const newer = { v: 2, id: 'z' }
    kv.set(key, JSON.stringify([newer, held('a')]))
    forgetDeletedCustomers([gone.id], kv)
    const [first, second] = JSON.parse(kv.get(key)!) as unknown[]
    expect(first).toEqual(newer)
    expect(second).toMatchObject({ id: 'a', customer: null })
  })

  it('a forgotten order still resumes, without a customer', () => {
    const { kv } = memKV()
    const key = heldOrdersKey('o')
    kv.set(key, JSON.stringify([held('a', { codes: [], promotions: [] })]))
    forgetDeletedCustomers([gone.id], kv)
    const products = [{ id: 'p1', name: 'Parfum', isActive: true, variants: [{ size: '30ml', price: 1000, stock: 9 }] }]
    const plan = planHeldRestore(list(kv, key)[0], { products: products as never, promotions: [], discountCodes: [], ctx: { now: new Date(), outletId: 'o' } })
    expect(plan.lossless).toBe(true)
    expect(plan.result.selectedCustomer).toBeNull()
    expect(plan.result.cart).toHaveLength(1)
  })

  it('removes expired orders from the storage too, with no list at all', () => {
    const { kv } = memKV()
    const key = heldOrdersKey('o')
    kv.set(key, JSON.stringify([held('old', { heldAt: Date.now() - HELD_ORDERS_TTL_MS - 1 }), held('new', { customer: { ...living }, name: 'n' })]))
    forgetDeletedCustomers(undefined, kv)
    expect((JSON.parse(kv.get(key)!) as HeldOrder[]).map((o) => o.id)).toEqual(['new'])
  })

  it('writes nothing when there is nothing to forget', () => {
    const { kv } = memKV()
    kv.set(heldOrdersKey('o'), JSON.stringify([held('a')]))
    new KnownCustomers(kv).remember(gone)
    const set = vi.spyOn(kv, 'set')
    forgetDeletedCustomers(undefined, kv)
    forgetDeletedCustomers([], kv)
    forgetDeletedCustomers(['nobody'], kv)
    expect(set).not.toHaveBeenCalled()
  })
})

describe('forgetDeletedCustomers: what is never touched', () => {
  it('leaves the waiting queue, the open cart and a split payment in progress byte for byte', () => {
    const { kv, m } = memKV()
    kv.set(OUTBOX_KEY, JSON.stringify([
      { type: 'order', payload: { orderUuid: 'u-9', customerId: gone.id, customerName: gone.name } },
      { type: 'customer_create', payload: { customerId: gone.id, name: gone.name, phone: gone.phone } },
    ]))
    kv.set(openCartKey('o'), JSON.stringify({ v: 1, saleUuid: 'u-2', userId: 'u', savedAt: Date.now(), held: held('u-2') }))
    kv.set(splitDraftKey('o'), JSON.stringify(split(Date.now())))
    const before = new Map(m)
    forgetDeletedCustomers([gone.id], kv)
    expect(m).toEqual(before)
  })

  it('takes the customer out of an expired split draft and keeps the record of the charge', () => {
    const { kv } = memKV()
    const old = split(Date.now() - SPLIT_DRAFT_TTL_MS - 1)
    kv.set(splitDraftKey('o'), JSON.stringify(old))
    forgetDeletedCustomers(undefined, kv)
    const after = JSON.parse(kv.get(splitDraftKey('o'))!) as SplitDraft
    expect(after).toEqual({ ...old, held: { ...old.held, customer: null, codes: [] } })
  })
})

describe('forgetDeletedCustomers: the customer memory', () => {
  it('forgets the listed customer and prunes the expired ones', () => {
    const { kv } = memKV()
    new KnownCustomers(kv, () => Date.now() - KNOWN_CUSTOMERS_TTL_MS - 1).remember({ ...living, id: 'c-old' })
    const memory = new KnownCustomers(kv)
    memory.remember(gone)
    memory.remember(living)
    forgetDeletedCustomers([gone.id], kv)
    expect(memory.recent(5).map((c) => c.id)).toEqual([living.id])
    expect(kv.get(KNOWN_CUSTOMERS_KEY)).not.toContain('c-old')
  })

  it('takes expired entries out of the storage with no list at all', () => {
    const { kv } = memKV()
    new KnownCustomers(kv, () => Date.now() - KNOWN_CUSTOMERS_TTL_MS - 1).remember(gone)
    forgetDeletedCustomers(undefined, kv)
    expect(kv.get(KNOWN_CUSTOMERS_KEY)).not.toContain(gone.id)
  })

  it('applies the list of the stored snapshot at start', () => {
    const { kv } = memKV()
    new KnownCustomers(kv).remember(gone)
    kv.set('mandalika.pos.snapshot', JSON.stringify({ version: 1, deletedCustomerIds: [gone.id] }))
    applyStoredDeletions(kv)
    expect(new KnownCustomers(kv).recent(5)).toEqual([])
  })

  it('a stored snapshot from an older server forgets nobody', () => {
    const { kv } = memKV()
    new KnownCustomers(kv).remember(gone)
    kv.set('mandalika.pos.snapshot', JSON.stringify({ version: 1 }))
    applyStoredDeletions(kv)
    expect(new KnownCustomers(kv).recent(5).map((c) => c.id)).toEqual([gone.id])
  })

  it('withoutDeleted keeps a listed customer out of a result kept on screen', () => {
    expect(withoutDeleted([gone, living], [gone.id])).toEqual([living])
    expect(withoutDeleted([gone, living], undefined)).toEqual([gone, living])
  })
})

describe('forgetDeletedCustomers wiring', () => {
  const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
  const screen = src('./CashierScreen.tsx')
  const main = src('../main.tsx')

  it('runs at start, after the storage is ready', () => {
    expect(main).toContain('applyStoredDeletions(getKV())')
    expect(main.indexOf('await bootStorage()')).toBeLessThan(main.indexOf('applyStoredDeletions(getKV())'))
  })

  it('runs again for the list of each applied pull, and the screen lets go of the person', () => {
    expect(screen).toContain('forgetDeletedCustomers(deletedCustomerIds)')
    expect(screen).toContain('}, [deletedCustomerIds])')
    // The held list on screen is read again only after the storage has let go.
    const forget = screen.indexOf('forgetDeletedCustomers(deletedCustomerIds)')
    expect(forget).toBeGreaterThan(-1)
    expect(screen.indexOf('heldOrders.refresh()')).toBeGreaterThan(forget)
    expect(screen).toContain('state, dispatch, deletedCustomerIds,')
    expect(screen).toContain('setProfileCustomer((p) => (p && deletedCustomerIds?.includes(p.id) ? null : p))')
    expect(screen).toContain('withoutDeleted(lookupResults, deletedCustomerIds)')
    expect(screen).toContain('withoutDeleted(localCustomers, deletedCustomerIds)')
  })

  it('never changes the selected customer', () => {
    const start = screen.indexOf('forgetDeletedCustomers(deletedCustomerIds)')
    expect(start).toBeGreaterThan(-1)
    const effect = screen.slice(start - 200, screen.indexOf('}, [deletedCustomerIds])'))
    expect(effect).not.toContain('dispatch')
    expect(effect).not.toContain('SET_CUSTOMER')
  })
})
