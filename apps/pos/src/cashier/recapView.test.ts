import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import type { LocalReceipt, QueuedCashFlow, QueuedRefund, QueuedVoid } from '@mandalika/sync'
import { aggregate } from './recapAggregate'
import { recapFigures } from './refundRecap'
import { differenceLines, recapRows } from './recapRows'
import { inRecapShift, voidRecapOverlay } from './void/voidRecap'
import { loadedAnswer, localShiftData, recapView, showRecapSkeleton, RECAP_WAIT_MS, type LoadedRecap, type LocalShiftData, type RecapView } from './recapView'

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
  receipts: [], cashFlows: [], closeWaitingIds: [], replacements: new Map(), voidedSaleUuids: new Set(),
  voidedIds: new Set(), refundedIds: new Set(), partialRefunded: () => 0, ...over,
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
    })
    expect(data.closeWaitingIds).toEqual(['A'])
    expect([...data.replacements]).toEqual([['r1', 'o1'], ['r2', '']])
    expect([...data.voidedSaleUuids]).toEqual(['u2'])
    expect(data.partialRefunded(['a', 'b'])).toBe(2)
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
