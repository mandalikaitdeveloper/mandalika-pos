import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import type { LocalReceipt, PaidRefund, QueuedCashFlow, QueuedRefund, QueuedVoid, SentCashFlow } from '@mandalika/sync'
import { aggregate } from './recapAggregate'
import { recapFigures } from './refundRecap'
import { differenceLines, recapRows } from './recapRows'
import { inRecapShift, voidRecapOverlay } from './void/voidRecap'
import { canCatchUp, loadedAnswer, localShiftData, recapView, showRecapSkeleton, RECAP_WAIT_MS, type LoadedRecap, type LocalShiftData, type RecapView } from './recapView'

type Shift = components['schemas']['Shift']
type Order = components['schemas']['Order']
type CashFlow = components['schemas']['CashFlow']

const methods = [
  { id: 'cash', label: 'Tunai', isEnabled: true, isCash: true },
  { id: 'qris', label: 'QRIS', isEnabled: true, isCash: false },
]
const shift = (id: string, over: Partial<Shift> = {}): Shift => ({
  id, outletId: 'out', cashierId: 'u', cashierName: 'K', status: 'open', openedAt: '2026-12-28T01:00:00Z',
  startingCash: 0, totalSales: 0, totalOrders: 0, totalRefunds: 0, cashSales: 0, cardSales: 0, transferSales: 0, qrisSales: 0, ...over,
})
const order = (id: string, total: number, over: Partial<Order> = {}): Order => ({
  id, orderNumber: `N-${id}`, status: 'completed', paymentMethod: 'cash', total, subtotal: total, discountAmount: 0, taxAmount: 0,
  shiftId: 'A', createdAt: '2026-12-28T02:00:00Z', items: [{ productId: 'p', productName: 'P', variantSize: 'M', quantity: 1, price: total, subtotal: total }], ...over,
}) as Order
const sale = (uuid: string, total: number, over: Partial<LocalReceipt> = {}): LocalReceipt => ({
  orderUuid: uuid, idempotencyKey: `dev:${uuid}`, orderNumber: `T-${uuid}`, capturedAt: '2026-12-28T03:00:00Z', outletId: 'out', shiftId: 'A',
  paymentMethod: 'cash', quotedTotal: total, state: 'queued', refundQueued: false, refunded: false,
  receiptSnapshot: { v: 2, subtotal: total, discountAmount: 0, taxAmount: 0, lines: [{ productId: 'p', variantSize: 'M', name: 'P', qty: 1, unitPrice: total, amount: total }] },
  ...over,
})
const local = (over: Partial<LocalShiftData> = {}): LocalShiftData => ({
  receipts: [], cashFlows: [], closeWaitingIds: [], unsentShiftIds: [], replacements: new Map(), voidedSaleUuids: new Set(),
  voidedIds: new Set(), refundedIds: new Set(), partialRefunded: () => 0, paidRefunds: [], sentFlows: [], ...over,
})
const copy = (s: Shift | null, orders: Order[] = [], flows: CashFlow[] = [], over: Partial<LoadedRecap> = {}): LoadedRecap =>
  ({ shift: s, orders, flows, stale: true, ...over })
const view = (header: Shift | null, loaded: LoadedRecap | null, data: LocalShiftData = local()) => recapView({ header, loaded, local: data, methods })

/** The figures the panel shows: the same functions, in the same order. */
function figures(v: RecapView, refunds: QueuedRefund[] = [], voids: QueuedVoid[] = []) {
  const id = v.shift?.id ?? ''
  const live = aggregate((v.orders ?? []).filter((o) => inRecapShift(o, id)), methods)
  const cur = recapFigures(live, v.shift, refunds, v.orders, voidRecapOverlay(voids, v.orders ?? [], id))
  return { live, total: cur.total, byMethod: cur.byMethod, rows: recapRows(methods, cur.byMethod) }
}
const queuedVoid = (over: Partial<QueuedVoid>): QueuedVoid => ({
  idempotencyKey: 'dev:v', orderId: '', mode: 'none', status: 'pending', parked: false, originalShiftId: 'A',
  originalTenders: [{ method: 'cash', amount: 50000 }], ...over,
}) as QueuedVoid
const queuedRefund = (over: Partial<QueuedRefund>): QueuedRefund => ({ idempotencyKey: 'dev:r', orderId: '', shiftId: 'A', parked: false, payload: {}, ...over })

describe('which shift is shown', () => {
  it('never shows the orders of a copy made for another shift', () => {
    const v = view(shift('A'), copy(shift('OLD'), [order('o1', 999000)]), local({ receipts: [sale('s1', 90000)] }))
    expect(v.source).toBe('tablet')
    expect(v.shift?.id).toBe('A')
    expect(figures(v).total).toBe(90000)
  })

  it('shows the shift of the header when the copy was made while no shift was open', () => {
    const v = view(shift('A'), copy(null))
    expect(v).toMatchObject({ source: 'tablet', shift: { id: 'A' } })
  })

  it('shows the shift and the sales of this tablet without any copy', () => {
    const v = view(shift('A'), null, local({ receipts: [sale('s1', 90000), sale('s2', 10000, { shiftId: 'OTHER' })] }))
    expect(v.source).toBe('tablet')
    expect(figures(v)).toMatchObject({ total: 90000, byMethod: { cash: 90000 } })
  })

  it('shows nothing of a shift whose closing waits to be sent', () => {
    const v = view(null, copy(shift('A'), [order('o1', 50000)]), local({ closeWaitingIds: ['A'] }))
    expect(v).toMatchObject({ source: 'none', shift: null, orders: null, closeWaiting: true })
  })

  it('does not show it either when a fresh answer still names it', () => {
    const v = view(null, copy(shift('A'), [order('o1', 50000)], [], { stale: false }), local({ closeWaitingIds: ['A'] }))
    expect(v).toMatchObject({ source: 'none', closeWaiting: true })
  })

  it('keeps a fresh answer exactly as loaded, although unsent sales exist', () => {
    const loaded = copy(shift('A'), [order('o1', 50000)], [], { stale: false })
    const v = view(shift('A'), loaded, local({ receipts: [sale('s1', 90000)], cashFlows: [flow('k1')] }))
    expect(v.source).toBe('server')
    expect(v.orders).toBe(loaded.orders)
    expect(v.flows).toBe(loaded.flows)
    expect(v).toMatchObject({ unsent: { count: 0, total: 0 }, unsentFlows: 0 })
  })

  it('a shift whose opening is still queued stays shown when the server says there is none', () => {
    const v = view(shift(''), copy(null, [], [], { stale: false }), local({ receipts: [sale('s1', 90000, { shiftId: null })] }))
    expect(v).toMatchObject({ source: 'tablet', shift: { id: '' }, orders: [], notCounted: { count: 1 } })
  })
})

describe('an answer about a shift closed here', () => {
  const answer = { shift: shift('A'), orders: [order('o1', 50000)], flows: [] }

  it('is not shown as open again once the closing is confirmed', () => {
    const loaded = loadedAnswer(answer, { stale: false, waiting: ['A'] })
    expect(loaded.stale).toBe(true)
    expect(view(null, loaded)).toMatchObject({ source: 'none', shift: null })
  })

  it('is kept as it is when no closing of that shift waits', () => {
    expect(loadedAnswer(answer, { stale: false, waiting: ['B'], savedAt: 7 })).toEqual({ ...answer, stale: false, savedAt: 7 })
    expect(loadedAnswer({ ...answer, shift: null }, { stale: false, waiting: [] }).orders).toEqual([])
  })
})

describe('what is counted without a fresh answer', () => {
  it('adds sales sent after the copy and unsent ones; a sale already in the copy counts once', () => {
    const loaded = copy(shift('A'), [order('o1', 50000)])
    const data = local({
      receipts: [
        sale('inCopy', 50000, { state: 'synced', serverOrderId: 'o1' }),
        sale('later', 30000, { state: 'synced', serverOrderId: 'o2' }),
        sale('unsent', 90000),
      ],
    })
    const v = view(shift('A'), loaded, data)
    expect(v.source).toBe('copy')
    expect(figures(v).total).toBe(170000)
    expect(v.unsent).toEqual({ count: 1, total: 90000 })
  })

  it('counts a sale once when the server stored it but the answer was lost', () => {
    const v = view(shift('A'), copy(shift('A'), [order('o1', 50000, { orderNumber: 'T-s1' })]), local({ receipts: [sale('s1', 50000)] }))
    expect(figures(v).total).toBe(50000)
    expect(v.unsent.count).toBe(0)
  })

  it('counts a sent sale whose number another sale of the copy also carries', () => {
    const v = view(shift('A'), copy(shift('A'), [order('o1', 50000, { orderNumber: 'T-s1' })]), local({ receipts: [sale('s1', 30000, { state: 'synced', serverOrderId: 'o2' })] }))
    expect(figures(v).total).toBe(80000)
  })

  it('a sent sale without a server id is skipped if the copy has its number, else named', () => {
    const data = local({ receipts: [sale('a', 50000, { state: 'synced' }), sale('b', 20000, { state: 'synced' })] })
    const v = view(shift('A'), copy(shift('A'), [order('o1', 50000, { orderNumber: 'T-a' })]), data)
    expect(figures(v).total).toBe(50000)
    expect(v.notCounted.count).toBe(1)
  })

  it('counts what was applied, not what was handed over: a right count has no difference', () => {
    const v = view(shift('A'), null, local({ receipts: [sale('s1', 90000, { tenders: [{ method: 'cash', amount: 100000 }] })] }))
    const f = figures(v)
    expect(f.byMethod).toEqual({ cash: 90000 })
    expect(differenceLines(f.rows, { cash: 90000, qris: 0 })).toEqual([])
  })

  it('gross, discount and net of a local sale are numbers', () => {
    const snapshot = { v: 2, subtotal: 100000, discountAmount: 20000, taxAmount: 8800, lines: [] }
    const v = view(shift('A'), null, local({ receipts: [sale('s1', 88800, { receiptSnapshot: snapshot })] }))
    expect(figures(v).live).toMatchObject({ gross: 100000, discount: 20000, tax: 8800, net: 80000, totalSales: 88800, surcharge: 0 })
  })

  it('subtracts an unsent refund of an unsent sale once, whole and per line', () => {
    const v = view(shift('A'), null, local({ receipts: [sale('s1', 90000), sale('s2', 60000)] }))
    const refunds = [
      queuedRefund({ payload: { saleOrderUuid: 's1', total: 90000, paymentMethod: 'cash', saleShiftId: 'A' } }),
      queuedRefund({ idempotencyKey: 'dev:r2', payload: { saleOrderUuid: 's2', refundAmount: 25000, items: [{ lineNo: 0, quantity: 1 }], paymentMethod: 'cash', saleShiftId: 'A' } }),
    ]
    expect(figures(v, refunds).total).toBe(35000)
  })

  it('takes out refunds and voids that were sent after the copy', () => {
    const loaded = copy(shift('A'), [order('o1', 50000), order('o2', 40000), order('o3', 30000)])
    const v = view(shift('A'), loaded, local({ voidedIds: new Set(['o1']), refundedIds: new Set(['o2']), partialRefunded: (ids) => (ids.includes('o3') ? 10000 : 0) }))
    expect(v.orders?.map((o) => o.status)).toEqual(['cancelled', 'refunded', 'partially_refunded'])
    expect(figures(v).total).toBe(20000)
  })

  it('leaves a copied order alone that the server already had as voided', () => {
    const v = view(shift('A'), copy(shift('A'), [order('o1', 50000, { status: 'cancelled' })]), local({ refundedIds: new Set(['o1']) }))
    expect(v.orders?.[0].status).toBe('cancelled')
  })

  it('applies sent refunds and voids to local sales too, by server id or sale uuid', () => {
    const data = local({
      receipts: [
        sale('a', 50000, { state: 'synced', serverOrderId: 'sa', voided: true }),
        sale('b', 40000, { state: 'synced', serverOrderId: 'sb', refunded: true }),
        sale('c', 30000, { state: 'synced', serverOrderId: 'sc' }),
      ],
      partialRefunded: (ids) => (ids.includes('c') ? 5000 : 0),
    })
    expect(figures(view(shift('A'), null, data)).total).toBe(25000)
  })

  it('a queued void with a replacement of a sale the server has: original out, replacement in, once', () => {
    const data = local({
      receipts: [sale('rep', 70000, { orderNumber: 'T-rep', replacesOrderNumber: 'N-o1' })],
      replacements: new Map([['rep', 'o1']]),
    })
    const v = view(shift('A'), copy(shift('A'), [order('o1', 50000)]), data)
    const voids = [queuedVoid({ orderId: 'o1', mode: 'replace', replacementTenders: [{ method: 'cash', amount: 70000 }], replacementOrderUuid: 'rep' })]
    expect(figures(v, [], voids).total).toBe(70000)
  })

  it('a queued void with a replacement of an unsent sale: the replacement is not lost', () => {
    const data = local({
      receipts: [
        sale('orig', 50000, { voidQueued: true }),
        sale('rep', 70000, { replacesOrderNumber: 'T-orig' }),
      ],
      replacements: new Map([['rep', '']]),
      voidedSaleUuids: new Set(['orig']),
    })
    const v = view(shift('A'), null, data)
    const voids = [queuedVoid({ saleOrderUuid: 'orig', mode: 'replace', replacementTenders: [{ method: 'cash', amount: 70000 }], replacementOrderUuid: 'rep' })]
    expect(figures(v, [], voids).total).toBe(70000)
    expect(v.unsent).toEqual({ count: 1, total: 70000 })
  })

  it('takes out an unsent sale whose void waits for review: the money was already handed back', () => {
    const v = view(shift('A'), null, local({ receipts: [sale('orig', 50000)], voidedSaleUuids: new Set(['orig']) }))
    expect(figures(v).total).toBe(0)
    expect(v.unsent.count).toBe(0)
  })

  it('a replacement of a sale that is not of this shift is named, not counted', () => {
    const data = local({
      receipts: [sale('rep', 70000, { replacesOrderNumber: 'X-1' }), sale('rep2', 5000, { replacesOrderNumber: 'X-2' })],
      replacements: new Map([['rep', 'elsewhere']]),
    })
    const v = view(shift('A'), null, data)
    expect(figures(v).total).toBe(0)
    expect(v.notCounted.count).toBe(2)
  })

  it('names parked and unusable sales without counting them', () => {
    const data = local({
      receipts: [sale('p', 45000, { state: 'parked' }), sale('nosnap', 1000, { receiptSnapshot: null }), sale('noshift', 2000, { shiftId: null })],
    })
    const v = view(shift('A'), null, data)
    expect(figures(v).total).toBe(0)
    expect(v.parked).toEqual({ count: 1, total: 45000 })
    expect(v.notCounted.count).toBe(2)
  })

  it('adds queued cash entries of this shift, counts parked ones only, ignores other shifts', () => {
    const data = local({ cashFlows: [flow('k1'), flow('k2', { parked: true }), flow('k3', { shiftId: 'OTHER' })] })
    const v = view(shift('A'), copy(shift('A'), [], [{ id: 'f0', type: 'in', amount: 1000 } as CashFlow]), data)
    expect(v.flows.map((f) => f.id)).toEqual(['f0', 'k1'])
    expect(v).toMatchObject({ unsentFlows: 1, parkedFlows: 1 })
  })

  it('keeps the time of the copy', () => {
    expect(view(shift('A'), copy(shift('A'), [], [], { savedAt: 5 })).savedAt).toBe(5)
    expect(view(shift('A'), copy(shift('B'), [], [], { savedAt: 5 })).savedAt).toBeUndefined()
  })
})

function flow(key: string, over: Partial<QueuedCashFlow> = {}): QueuedCashFlow {
  return { idempotencyKey: key, shiftId: 'A', parked: false, type: 'out', amount: 5000, description: 'x', capturedAt: '2026-12-28T03:00:00Z', ...over }
}

describe('localShiftData', () => {
  it('reads the waiting closings and tells queued voids apart by whether the server has the sale', () => {
    const data = localShiftData({
      localReceipts: () => [],
      queuedCashFlows: () => [],
      pendingShiftOps: () => [
        { type: 'shift_close', idempotencyKey: 'c', payload: { shiftId: 'A' }, clientCreatedAt: '', parked: false },
        { type: 'shift_close', idempotencyKey: 'd', payload: { shiftId: 'B' }, clientCreatedAt: '', parked: true },
      ],
      queuedVoids: () => [
        queuedVoid({ orderId: 'o1', replacementOrderUuid: 'r1' }),
        queuedVoid({ saleOrderUuid: 'u2', replacementOrderUuid: 'r2' }),
      ],
      syncedVoidOrderIds: () => new Set(['v']),
      syncedRefundOrderIds: () => new Set(['f']),
      partialRefundedAmount: (ids: readonly string[]) => ids.length,
      paidRefunds: () => [],
      sentCashFlows: () => [],
      queuedRefunds: () => [],
    })
    expect(data.closeWaitingIds).toEqual(['A'])
    expect([...data.replacements]).toEqual([['r1', 'o1'], ['r2', '']])
    expect([...data.voidedSaleUuids]).toEqual(['u2'])
    expect(data.partialRefunded(['a', 'b'])).toBe(2)
  })
})

describe('what still waits to be sent', () => {
  it('names the shifts of queued sales, refunds, voids and cash entries, not of parked or sent ones', () => {
    const data = localShiftData({
      localReceipts: () => [sale('a', 1, { shiftId: 'S' }), sale('b', 1, { shiftId: 'P', state: 'parked' }), sale('c', 1, { shiftId: 'D', state: 'synced' })],
      queuedCashFlows: () => [flow('k', { shiftId: 'C' }), flow('p', { shiftId: 'P', parked: true })],
      pendingShiftOps: () => [],
      queuedRefunds: () => [queuedRefund({ shiftId: 'R' }), queuedRefund({ shiftId: 'P', parked: true }), queuedRefund({ shiftId: null })],
      queuedVoids: () => [queuedVoid({ originalShiftId: 'V' }), queuedVoid({ originalShiftId: 'P', parked: true })],
      syncedVoidOrderIds: () => new Set(),
      syncedRefundOrderIds: () => new Set(),
      partialRefundedAmount: () => 0,
      paidRefunds: () => [],
      sentCashFlows: () => [],
    })
    expect([...data.unsentShiftIds].sort()).toEqual(['C', 'R', 'S', 'V'])
  })

  it('keeps an answer about such a shift as a copy, so this tablet\'s sale stays in the figures', () => {
    const loaded = loadedAnswer({ shift: shift('A'), orders: [order('o1', 50000)], flows: [] }, { stale: false, waiting: ['A'] })
    const v = view(shift('A'), loaded, local({ receipts: [sale('s1', 90000)], unsentShiftIds: ['A'] }))
    expect(v.source).toBe('copy')
    expect(figures(v).total).toBe(140000)
  })
})

describe('grey boxes while loading', () => {
  const skeleton = (online: boolean, waitedLong: boolean, hasLocalView: boolean, isLoading = true) =>
    showRecapSkeleton({ isLoading, online, waitedLong, hasLocalView })

  it('never offline, online only for the first 1.5 s, and as before with nothing to show', () => {
    expect(RECAP_WAIT_MS).toBe(1500)
    expect(skeleton(false, false, true)).toBe(false)
    expect(skeleton(true, false, true)).toBe(true)
    expect(skeleton(true, true, true)).toBe(false)
    expect(skeleton(false, true, false)).toBe(true)
    expect(skeleton(true, false, true, false)).toBe(false)
  })
})

describe('refunds the server has confirmed since its figures were read', () => {
  const paid = (over: Partial<PaidRefund> = {}): PaidRefund =>
    ({ refundKey: 'dev:r', orderIds: ['yesterday'], shiftId: 'A', saleShiftId: 'OLD', method: 'cash', amount: 100000, at: 2000, ...over })
  const queued = queuedRefund({ orderId: 'yesterday', payload: { orderId: 'yesterday', paymentMethod: 'cash', total: 100000, saleShiftId: 'OLD' } })
  const loaded = copy(shift('A'), [order('o1', 500000)], [], { savedAt: 1000 })

  it('of an older sale: the recorded figure is the same queued, confirmed and in a later copy', () => {
    expect(figures(view(shift('A'), loaded), [queued]).total).toBe(400000)
    expect(figures(view(shift('A'), loaded, local({ paidRefunds: [paid()] }))).total).toBe(400000)
    const later = copy(shift('A', { refundsPaidByMethod: { cash: 100000 } }), [order('o1', 500000)], [], { savedAt: 3000 })
    expect(figures(view(shift('A'), later, local({ paidRefunds: [paid()] }))).byMethod.cash).toBe(400000)
  })

  it('adds to what the copy already holds, and only for this shift', () => {
    const held = copy(shift('A', { refundsPaidByMethod: { cash: 30000 } }), [order('o1', 500000)], [], { savedAt: 1000 })
    const data = local({ paidRefunds: [paid(), paid({ refundKey: 'other', shiftId: 'B' }), paid({ refundKey: 'own', saleShiftId: 'A' })] })
    expect(figures(view(shift('A'), held, data)).total).toBe(370000)
  })

  it('without a copy, counts this tablet\'s payouts and not the older figure of the header', () => {
    const header = shift('A', { refundsPaidByMethod: { cash: 100000 } })
    const v = view(header, null, local({ receipts: [sale('s1', 500000)], paidRefunds: [paid({ at: 1 })] }))
    expect(figures(v).total).toBe(400000)
  })

  it('without the time of the copy, none is added: it may hold them already', () => {
    expect(figures(view(shift('A'), copy(shift('A'), [order('o1', 500000)]), local({ paidRefunds: [paid()] }))).total).toBe(500000)
  })

  it('is not taken off as another shift\'s when the sale is in the list, or when its shift is not known', () => {
    const own = local({ refundedIds: new Set(['o1']), paidRefunds: [paid({ orderIds: ['o1'], saleShiftId: null })] })
    expect(figures(view(shift('A'), copy(shift('A'), [order('o1', 100000)], [], { savedAt: 1000 }), own)).total).toBe(0)
    const { saleShiftId: _, ...unknown } = paid()
    expect(figures(view(shift('A'), loaded, local({ paidRefunds: [unknown] }))).total).toBe(500000)
  })

  it('takes the shift row of the copy, not the one of the header', () => {
    const held = copy(shift('A', { refundsPaidByMethod: { cash: 30000 } }), [order('o1', 500000)])
    expect(figures(view(shift('A'), held)).total).toBe(470000)
  })

  it('of a split sale: the chosen method pays, for a copied and for a local sale', () => {
    const tenders = [{ method: 'cash', amount: 40000 }, { method: 'qris', amount: 60000 }]
    const split = order('o1', 100000, { tenders: tenders as Order['tenders'] })
    const data = local({ refundedIds: new Set(['o1']), paidRefunds: [paid({ orderIds: ['o1'], saleShiftId: 'A', method: 'qris' })] })
    const v = view(shift('A'), copy(shift('A'), [split], [], { savedAt: 1000 }), data)
    expect(figures(v).byMethod).toMatchObject({ cash: 40000, qris: -40000 })
    const own = local({
      receipts: [sale('s1', 100000, { state: 'synced', serverOrderId: 'o1', refunded: true, tenders: tenders as never })],
      paidRefunds: [paid({ orderIds: ['o1'], saleShiftId: 'A', method: 'qris', at: 1 })],
    })
    expect(figures(view(shift('A'), null, own)).byMethod).toMatchObject({ cash: 40000, qris: -40000 })
  })
})

describe('a split sale that was refunded before and after the copy', () => {
  const tenders = [{ method: 'cash', amount: 40000 }, { method: 'qris', amount: 60000 }] as Order['tenders']
  // Not the method a refund without a choice goes to: that is cash here.
  const before = { paymentMethod: 'qris', amount: 10000 }
  const copied = order('o1', 100000, { tenders, status: 'partially_refunded', refundedAmount: 10000, refunds: [before] as Order['refunds'] })
  const loaded = copy(shift('A'), [copied], [], { savedAt: 1000 })
  const paid = (refundKey: string, method: string, amount: number, at: number): PaidRefund =>
    ({ refundKey, orderIds: ['o1'], shiftId: 'A', saleShiftId: 'A', method, amount, at })
  const first = paid('r1', 'qris', 10000, 500)

  it('adds only the later part, in its own method', () => {
    const data = local({ partialRefunded: () => 30000, paidRefunds: [first, paid('r2', 'cash', 20000, 2000)] })
    expect(figures(view(shift('A'), loaded, data))).toMatchObject({ total: 70000, byMethod: { cash: 20000, qris: 50000 } })
  })

  it('a whole refund pays out only what was left', () => {
    const data = local({ refundedIds: new Set(['o1']), paidRefunds: [first, paid('r2', 'qris', 100000, 2000)] })
    expect(figures(view(shift('A'), loaded, data)).byMethod).toEqual({ cash: 40000, qris: -40000 })
  })
})

describe('when provisional figures are loaded again', () => {
  const online = { online: true, pending: 0 }
  const shown = (over: Partial<RecapView> = {}) => ({ source: 'copy' as const, shift: shift('A'), ...over })

  it('waits only for what belongs to the shown shift', () => {
    const busy = { online: true, pending: 3 }
    expect(canCatchUp(shown(), local({ unsentShiftIds: ['OLD'], closeWaitingIds: ['OLDER'] }), busy)).toBe(true)
    expect(canCatchUp(shown(), local({ unsentShiftIds: ['A'] }), busy)).toBe(false)
    expect(canCatchUp(shown(), local({ closeWaitingIds: ['A'] }), busy)).toBe(false)
    expect(canCatchUp(shown(), null, online)).toBe(true)
  })

  it('waits for the whole queue while the shown shift has no server id, or none is shown', () => {
    for (const s of [shift(''), null]) {
      expect(canCatchUp(shown({ source: 'tablet', shift: s }), local(), { online: true, pending: 1 })).toBe(false)
      expect(canCatchUp(shown({ source: 'tablet', shift: s }), local(), online)).toBe(true)
    }
  })

  it('never offline, without a known queue, or for figures of the server', () => {
    expect(canCatchUp(shown(), local(), { online: false, pending: 0 })).toBe(false)
    expect(canCatchUp(shown(), local(), null)).toBe(false)
    expect(canCatchUp(shown({ source: 'server' }), local(), online)).toBe(false)
  })
})

describe('local sales that depend on each other', () => {
  it('judges a replacement after the sale it replaces, whatever the order of the receipts', () => {
    const data = local({ receipts: [sale('rep', 70000, { replacesOrderNumber: 'T-orig' }), sale('orig', 50000, { voided: true })] })
    const v = view(shift('A'), null, data)
    expect(v.notCounted.count).toBe(0)
    expect(figures(v).total).toBe(70000)
  })

  it('cancels an unsent sale whose void is queued, not a sent one', () => {
    const data = local({ receipts: [sale('u', 50000, { voidQueued: true }), sale('s', 30000, { state: 'synced', serverOrderId: 'so', voidQueued: true })] })
    expect(view(shift('A'), null, data).orders?.map((o) => o.status).sort()).toEqual(['cancelled', 'completed'])
  })

  it('does not add a replacement again once its original is cancelled in the figures', () => {
    const data = local({ receipts: [sale('rep', 70000)], replacements: new Map([['rep', 'o1']]) })
    const still = view(shift('A'), copy(shift('A'), [order('o1', 50000)]), data)
    expect(still.notCounted.count).toBe(0)
    const gone = view(shift('A'), copy(shift('A'), [order('o1', 50000, { status: 'cancelled' })]), data)
    // Not added a second time through the void, but named.
    expect(gone.notCounted.count).toBe(1)
    expect(figures(gone).total).toBe(0)
  })
})

describe('cash entries this tablet has sent', () => {
  const sent = (key: string, over: Partial<SentCashFlow> = {}): SentCashFlow => ({
    key, flowId: `srv-${key}`, shiftId: 'A', type: 'in', amount: 5000, description: 'x', capturedAt: '2026-12-28T03:00:00Z', at: 1, ...over,
  })
  const inCopy = { id: 'srv-k1', type: 'in', amount: 5000 } as CashFlow

  it('adds a sent entry of this shift that the copy does not hold, matched by its id', () => {
    const data = local({ sentFlows: [sent('k1'), sent('k2'), sent('k3', { shiftId: 'OTHER' })] })
    const v = view(shift('A'), copy(shift('A'), [], [inCopy]), data)
    expect(v.flows.map((f) => f.id)).toEqual(['srv-k1', 'srv-k2'])
    expect(v.unsentFlows).toBe(0)
  })

  it('counts a queued entry without a known shift, without adding it to the figures', () => {
    const v = view(shift('A'), null, local({ cashFlows: [flow('q', { shiftId: null }), flow('p', { shiftId: null, parked: true })] }))
    expect(v.flows).toEqual([])
    expect(v.notCountedFlows).toBe(1)
  })

  it('counts a sent entry without a shift only when it is newer than the shown shift and in no list', () => {
    const later = sent('n', { shiftId: null, capturedAt: '2026-12-28T01:30:00.000Z' })
    const earlier = sent('e', { shiftId: null, capturedAt: '2026-12-28T00:30:00.000Z' })
    expect(view(shift('A'), null, local({ sentFlows: [later, earlier] })).notCountedFlows).toBe(1)
  })

  it('still names an entry typed shortly before the server opened the shift', () => {
    const before = (key: string, capturedAt: string) => sent(key, { shiftId: null, capturedAt })
    const data = local({ sentFlows: [before('s', '2026-12-28T00:59:59.000Z'), before('m', '2026-12-28T00:54:00.000Z')] })
    expect(view(shift('A'), null, data).notCountedFlows).toBe(1)
    expect(view(shift('A'), copy(shift('A'), [], [{ id: 'srv-s', type: 'in', amount: 5000 } as CashFlow]), data).notCountedFlows).toBe(0)
  })

  it('gives nothing for a sent entry without a shift that the copy holds, also in the next shift', () => {
    const data = local({ sentFlows: [sent('k1', { shiftId: null })] })
    expect(view(shift('A'), copy(shift('A'), [], [inCopy]), data).notCountedFlows).toBe(0)
    const next = shift('B', { openedAt: '2026-12-28T09:00:00Z' })
    expect(view(next, copy(next), data).notCountedFlows).toBe(0)
  })

  it('names what is not counted also beside a fresh answer, and leaves its figures alone', () => {
    const loaded = copy(shift('A'), [order('o1', 50000)], [inCopy], { stale: false })
    const data = local({
      receipts: [sale('p', 45000, { state: 'parked' }), sale('q', 1000, { state: 'parked', shiftId: 'OTHER' })],
      cashFlows: [flow('a', { parked: true }), flow('b', { shiftId: null }), flow('c', { parked: true, shiftId: 'OTHER' })],
      sentFlows: [sent('k1', { shiftId: null }), sent('k2')],
    })
    const v = view(shift('A'), loaded, data)
    expect(v.source).toBe('server')
    expect(v.orders).toBe(loaded.orders)
    expect(v.flows).toBe(loaded.flows)
    expect(v).toMatchObject({ parked: { count: 1, total: 45000 }, parkedFlows: 1, notCountedFlows: 1, unsent: { count: 0, total: 0 }, unsentFlows: 0 })
  })
})
