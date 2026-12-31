import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import type { QueuedVoid } from '@mandalika/sync'
import { aggregate, type PaymentMethodCfg } from './recapAggregate'
import { closedRecap, liveSalesTotal, closedRows, closingFromTyped, closingOf, drawerFigures, drawerMethodIds, drawerRows, DRAWER_ROW_ID } from './recapDrawer'
import { recapRows } from './recapRows'
import { recapFigures } from './refundRecap'
import { inRecapShift, voidRecapOverlay } from './void/voidRecap'

type Shift = components['schemas']['Shift']
type Order = components['schemas']['Order']
type CashFlow = components['schemas']['CashFlow']

const methods: PaymentMethodCfg[] = [
  { id: 'cash', label: 'Tunai', isEnabled: true, isCash: true },
  { id: 'qris', label: 'QRIS', isEnabled: true, isCash: false },
]
const shift = (over: Partial<Shift> = {}): Shift => ({
  id: 'A', outletId: 'out', cashierId: 'u', cashierName: 'K', status: 'open', openedAt: '2026-12-28T01:00:00Z',
  startingCash: 100000, totalSales: 0, totalOrders: 0, totalRefunds: 0, cashSales: 0, cardSales: 0, transferSales: 0, qrisSales: 0, ...over,
})
const order = (id: string, total: number, over: Partial<Order> = {}): Order => ({
  id, orderNumber: `N-${id}`, status: 'completed', paymentMethod: 'cash', total, subtotal: total, discountAmount: 0, taxAmount: 0,
  shiftId: 'A', outletId: 'out', createdAt: '2026-12-28T02:00:00Z', items: [], ...over,
}) as Order
/** A part refund of `amount`; `shiftId` is the shift that paid it (null = no drawer, absent = made by this tablet). */
const refundedOrder = (id: string, total: number, amount: number, row: Record<string, unknown>): Order =>
  order(id, total, { status: 'partially_refunded', refundedAmount: amount, refunds: [{ paymentMethod: 'cash', amount, ...row }] as unknown as Order['refunds'] })
const flow = (type: string, amount: number): CashFlow => ({ id: `${type}-${amount}`, type, amount }) as CashFlow

/** The same functions in the same order as the panel. */
function drawer(orders: Order[], { s = shift(), flows = [] as CashFlow[], cfg = methods, voids = [] as QueuedVoid[] } = {}) {
  const mine = orders.filter((o) => inRecapShift(o, s.id))
  const cur = recapFigures(aggregate(mine, cfg), s, [], orders, voidRecapOverlay(voids, orders, s.id))
  const figures = drawerFigures({ shift: s, flows, orders: mine, byMethod: cur.byMethod, rec: cur.rec, methods: cfg })
  return { figures, rows: drawerRows(recapRows(cfg, cur.byMethod), figures), closing: (drawerCount: number, counted: Record<string, number> = {}) => closingOf({ drawerCount, figures, counted }) }
}

describe('what the drawer should hold', () => {
  it('1: opening cash and cash sales', () => {
    const d = drawer([order('o', 200000)])
    expect(d.figures.expected).toBe(300000)
    expect(d.closing(300000)).toEqual({ closingCash: 300000, countedByMethod: { cash: 200000 }, drawerMethods: ['cash'] })
  })

  it('2: cash out comes off', () => {
    const d = drawer([order('o', 3450000)], { flows: [flow('out', 5000)] })
    expect(d.figures.expected).toBe(3545000)
    expect(d.closing(3545000).countedByMethod).toEqual({ cash: 3450000 })
  })

  it('3: cash in, cash out in every spelling, and a refund', () => {
    const d = drawer([order('o', 200000), refundedOrder('r', 75000, 75000, { shiftId: 'A' })], { flows: [flow('in', 50000), flow('expense', 12000), flow('withdrawal', 8000)] })
    expect(d.figures).toMatchObject({ startingCash: 100000, cashSales: 275000, cashIn: 50000, cashOut: 20000, cashRefunds: 75000, officeRefunds: 0, expected: 330000 })
    expect(d.closing(330000).countedByMethod).toEqual({ cash: 200000 })
  })

  it('4: a split payment counts what was applied in cash', () => {
    const d = drawer([order('o', 275000, { paymentMethod: 'qris', tenders: [{ method: 'qris', amount: 100000 }, { method: 'cash', amount: 175000 }] as Order['tenders'] })])
    expect(d.rows.map((r) => [r.id, r.recorded])).toEqual([[DRAWER_ROW_ID, 275000], ['qris', 100000]])
    expect(d.closing(275000, { qris: 100000 }).countedByMethod).toEqual({ cash: 175000, qris: 100000 })
  })

  it('5: a refund of another shift\'s sale leaves this drawer', () => {
    const d = drawer([], { s: shift({ startingCash: 375000, refundsPaidByMethod: { cash: 75000 } }) })
    expect(d.figures).toMatchObject({ cashSales: 0, cashRefunds: 75000, expected: 300000 })
    expect(d.closing(300000).countedByMethod).toEqual({ cash: -75000 })
  })

  it('6: a return of another outlet\'s sale', () => {
    const d = drawer([order('o', 200000)], { s: shift({ refundsPaidByMethod: { cash: 60000 } }) })
    expect(d.figures.expected).toBe(240000)
    expect(d.closing(240000).countedByMethod).toEqual({ cash: 140000 })
  })

  it('a sale paid back at another outlet keeps its money in this drawer', () => {
    const d = drawer([refundedOrder('o', 200000, 60000, { shiftId: 'Y', outletId: 'other' })])
    expect(d.figures).toMatchObject({ cashSales: 200000, cashRefunds: 0, officeRefunds: 0, expected: 300000 })
  })

  it('7: a refund no drawer paid does not lower the drawer', () => {
    const d = drawer([refundedOrder('o', 200000, 50000, { shiftId: null })])
    expect(d.figures).toMatchObject({ cashSales: 200000, cashRefunds: 0, officeRefunds: 50000, expected: 300000 })
    expect(d.closing(300000).countedByMethod).toEqual({ cash: 150000 })
  })

  it('7: the same refund made by this tablet, and one naming another shift', () => {
    expect(drawer([refundedOrder('o', 200000, 50000, {})]).figures).toMatchObject({ cashRefunds: 50000, officeRefunds: 0, expected: 250000 })
    expect(drawer([refundedOrder('o', 200000, 50000, { shiftId: 'B' })]).figures).toMatchObject({ cashRefunds: 0, officeRefunds: 50000, expected: 300000 })
  })

  it('a whole refund no drawer paid keeps the money too', () => {
    const full = order('o', 100000, { status: 'refunded', refundedAmount: 100000, refunds: [{ paymentMethod: 'cash', amount: 100000, shiftId: null }] as unknown as Order['refunds'] })
    expect(drawer([full]).figures).toMatchObject({ cashSales: 100000, officeRefunds: 100000, expected: 200000 })
  })

  it('8: the money handed out for an office refund is recorded as cash out', () => {
    const d = drawer([refundedOrder('o', 200000, 50000, { shiftId: null })], { flows: [flow('out', 50000)] })
    expect(d.figures.expected).toBe(250000)
    expect(d.closing(250000).countedByMethod).toEqual({ cash: 150000 })
  })

  it('12: the tablet\'s own figures, offline', () => {
    const d = drawer([order('known', 250000), order('unsent', 100000)], { flows: [flow('out', 15000)] })
    expect(d.figures.expected).toBe(435000)
    expect(d.closing(475000).countedByMethod).toEqual({ cash: 390000 })
  })

  it('14: money in a drawer opened with 0 is a surplus', () => {
    const d = drawer([order('o', 200000)], { s: shift({ startingCash: 0 }) })
    expect(d.figures.expected).toBe(200000)
    expect(d.closing(300000).countedByMethod).toEqual({ cash: 300000 })
  })

  const two: PaymentMethodCfg[] = [
    { id: 'old', label: 'Tunai lama', isEnabled: false, isCash: true },
    ...methods,
    { id: 'voucher', label: 'Voucher', isEnabled: true, isCash: true },
  ]

  it('15: two cash methods are one drawer, one count and one stored entry', () => {
    const d = drawer([order('a', 200000), order('b', 50000, { paymentMethod: 'voucher' })], { cfg: two })
    expect(d.rows.map((r) => r.id)).toEqual([DRAWER_ROW_ID, 'qris'])
    expect(d.figures.expected).toBe(350000)
    // A count stored earlier under a cash method does not travel along.
    expect(d.closing(345000, { [DRAWER_ROW_ID]: 345000, voucher: 50000, cash: 1, qris: 0 })).toEqual({
      closingCash: 345000, countedByMethod: { cash: 245000, qris: 0 }, drawerMethods: ['cash', 'old', 'voucher'],
    })
  })

  it('names the first enabled cash method first, and cash when there is none', () => {
    expect(drawerMethodIds(two, {})).toEqual(['cash', 'old', 'voucher'])
    expect(drawerMethodIds([methods[1]!], {})).toEqual(['cash'])
    expect(drawerMethodIds([methods[1]!], { tunai: 5000 })).toEqual(['cash', 'tunai'])
  })

  it('16: a shortage', () => {
    expect(drawer([order('o', 200000)]).closing(290000).countedByMethod).toEqual({ cash: 190000 })
  })

  it('17: a void before the closing lowers the expected amount by itself', () => {
    const d = drawer([order('o', 100000), order('v', 100000, { status: 'cancelled' })])
    expect(d.figures.expected).toBe(200000)
    expect(d.closing(200000).countedByMethod).toEqual({ cash: 100000 })
    const unsent = [{ idempotencyKey: 'dev:v', orderId: 'v', mode: 'none', status: 'pending', parked: false, originalShiftId: 'A', originalTenders: [{ method: 'cash', amount: 100000 }] }] as unknown as QueuedVoid[]
    expect(drawer([order('o', 100000), order('v', 100000)], { voids: unsent }).figures.expected).toBe(200000)
  })

  it('the stored cash entry does not depend on the cash sales', () => {
    const known = drawer([order('o', 200000)]).closing(400000)
    expect(drawer([order('o', 200000), order('late', 100000)]).closing(400000)).toEqual(known)
  })
})

describe('the rows of a closed shift with the whole drawer counted', () => {
  const closed = shift({
    status: 'closed', salesByMethod: { cash: 200000, qris: 100000, bca: 50000 }, refundsPaidByMethod: { qris: 10000 },
    countedByMethod: { cash: 180000, qris: 90000 },
    drawer: { startingCash: 100000, cashSales: 200000, cashIn: 0, cashOut: 0, cashRefunds: 0, officeRefunds: 0, expected: 300000, counted: 280000, difference: -20000, cashMethodIds: ['cash'] },
  })

  it('come from the stored figures only; money without a count stays uncounted', () => {
    expect(closedRows(closed, methods).map((r) => [r.id, r.recorded, r.counted])).toEqual([
      [DRAWER_ROW_ID, 300000, 280000], ['qris', 90000, 90000], ['bca', 50000, null],
    ])
  })
})

describe('the figures of a closed shift', () => {
  const closed = shift({
    status: 'closed', totalSales: 300000, salesByMethod: { cash: 200000, qris: 100000 }, countedByMethod: { cash: 190000 },
    drawer: { startingCash: 100000, cashSales: 200000, cashIn: 5000, cashOut: 1000, cashRefunds: 0, officeRefunds: 0, expected: 304000, counted: 294000, difference: -10000, cashMethodIds: ['cash'] },
  })

  it('keep the stored difference when a sale arrives after the closing, and name the change', () => {
    const r = closedRecap(closed, methods, 350000)
    expect(r.totalRecorded).toBe(404000)
    expect(r.totalCounted).toBe(294000)
    expect(r.drawer).toEqual({ startingCash: 100000, cashSales: 200000, cashIn: 5000, cashOut: 1000, cashRefunds: 0, expected: 304000, counted: 294000 })
    expect(r.methods).toEqual([{ label: 'QRIS', recorded: 100000, counted: null }])
    expect(r.changedAfterClose).toBe(50000)
  })

  it('name no change when the sales are the same or not loaded', () => {
    expect(closedRecap(closed, methods, 300000).changedAfterClose).toBeUndefined()
    expect(closedRecap(closed, methods, undefined).changedAfterClose).toBeUndefined()
  })
})

describe('how far the sales have moved since the closing', () => {
  const fresh = { loading: false, failed: false, stale: false }

  it('is measured only against sales that were loaded just now', () => {
    expect(liveSalesTotal(fresh, 300000)).toBe(300000)
    for (const load of [{ loading: true }, { failed: true }, { stale: true }]) expect(liveSalesTotal({ ...fresh, ...load }, 100000)).toBeUndefined()
  })
})

describe('the closing from what was typed', () => {
  const d = drawer([order('o', 200000)])
  const from = (typed: string, counted: Record<string, number> = {}) =>
    closingFromTyped({ typed, figures: d.figures, rows: d.rows, counted })

  it('is none while the drawer field is empty, and 0 is a count', () => {
    expect(from('')).toBeNull()
    expect(from('0')?.closingCash).toBe(0)
  })

  it('leaves out a count kept for a method that is no longer listed', () => {
    expect(from('300000', { qris: 0, voucher: 5000 })?.countedByMethod).toEqual({ cash: 200000, ...(d.rows.some((r) => r.id === 'qris') ? { qris: 0 } : {}) })
  })
})

describe('refunds still waiting to be sent', () => {
  it('show as cash refunds, not as fewer cash sales', () => {
    const rec = { crossByMethod: {}, ownPendingByMethod: { cash: 30000 } } as unknown as Parameters<typeof drawerFigures>[0]['rec']
    const figures = drawerFigures({ shift: shift(), flows: [], orders: [order('o', 200000)], byMethod: { cash: 170000 }, rec, methods })
    expect(figures).toMatchObject({ cashSales: 200000, cashRefunds: 30000, expected: 270000 })
  })
})
