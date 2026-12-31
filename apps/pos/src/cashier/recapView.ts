import type { components } from '@mandalika/api'
import type { LocalReceipt, PaidRefund, QueuedCashFlow, SentCashFlow, SyncEngine } from '@mandalika/sync'
import { SHIFT_MOVED_MESSAGE } from '../hooks/shiftView'
import { isSnapshot, localReceiptOrder } from './localReceipts'
import type { PaymentMethodCfg } from './recapAggregate'

type Shift = components['schemas']['Shift']
type Order = components['schemas']['Order']
type CashFlow = components['schemas']['CashFlow']
type OrderRefund = components['schemas']['OrderRefund']

// What the Rekapan tab shows. With a fresh answer of the server it is that answer. Without one the shift of the
// header decides, and the figures are the stored copy of that shift plus what this tablet itself knows.

export const RECAP_WAIT_MS = 1500

const copyTime = (t: number): string => new Date(t).toLocaleString('id-ID', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
export const recapCopyText = (savedAt?: number): string =>
  `Angka sementara: data server terakhir ${savedAt === undefined ? '' : `${copyTime(savedAt)} `}ditambah transaksi dari tablet ini. Transaksi tablet lain setelah itu belum terhitung.`
export const RECAP_TABLET = 'Angka sementara: data server untuk shift ini belum ada, jadi hanya transaksi dari tablet ini yang terhitung. Transaksi tablet lain belum terhitung.'
export const RECAP_CAN_CLOSE = 'Shift tetap bisa ditutup. Isi jumlah yang benar-benar dihitung; angka akhir dihitung server.'
export const RECAP_REOPEN_LATER = 'Setelah ditutup, shift baru bisa dibuka saat internet kembali.'
export const RECAP_DIFF_UNSURE = 'Angka di tablet ini masih sementara, jadi selisih ini belum pasti. Jangan ubah hitungan yang sudah benar.'
export const RECAP_CLOSE_SAVED = 'Tutup Shift sudah tersimpan di tablet dan dikirim otomatis saat terhubung ke server.'
export const RECAP_SHIFT_CHANGED = SHIFT_MOVED_MESSAGE
export const RECAP_FLOWS_MAY_MISS = 'Kas masuk/keluar dari tablet lain mungkin belum tampil.'

/** The last recap answer of this panel: from the server just now, or a stored copy (`stale`). */
export interface LoadedRecap { shift: Shift | null; orders: Order[]; flows: CashFlow[]; stale: boolean; savedAt?: number }

export interface LocalShiftData {
  receipts: readonly LocalReceipt[]
  cashFlows: readonly QueuedCashFlow[]
  /** Shifts with a closing saved here, not yet confirmed and not parked for review. */
  closeWaitingIds: readonly string[]
  /** Shifts with a sale, refund, void or cash entry that is still to be sent. Parked ones do not count: they wait for
   *  a person, not for the network. */
  unsentShiftIds: readonly string[]
  /** Sale uuid of each queued void's replacement → server id of the sale it replaces, '' while that sale is unsent. */
  replacements: ReadonlyMap<string, string>
  /** Sale uuids of unsent sales that a queued void names. */
  voidedSaleUuids: ReadonlySet<string>
  voidedIds: ReadonlySet<string>
  refundedIds: ReadonlySet<string>
  partialRefunded: (ids: readonly string[]) => number
  /** What the refunds the server has confirmed paid out, per shift and method. */
  paidRefunds: readonly PaidRefund[]
  /** The cash entries the server has confirmed, each with the id it got. */
  sentFlows: readonly SentCashFlow[]
}

type Bucket = { count: number; total: number }
export interface RecapView {
  source: 'server' | 'copy' | 'tablet' | 'none'
  shift: Shift | null
  orders: Order[] | null
  flows: CashFlow[]
  savedAt?: number
  closeWaiting: boolean
  unsent: Bucket
  parked: Bucket
  notCounted: Bucket
  unsentFlows: number
  parkedFlows: number
  /** Cash entries without a known shift: in no figure. */
  notCountedFlows: number
}

/** How an answer is kept: an open shift whose closing, or a sale, refund, void or cash entry, was waiting when it was
 *  asked for or is waiting now is not fresh (the server may have answered before that reached it). */
export function loadedAnswer(
  answer: { shift: Shift | null; orders: Order[]; flows: CashFlow[] },
  { stale, savedAt, waiting }: { stale: boolean; savedAt?: number; waiting: readonly string[] },
): LoadedRecap {
  const { shift, orders, flows } = answer
  return {
    shift, orders: shift ? orders : [], flows,
    stale: stale || (!!shift && waiting.includes(shift.id)),
    ...(savedAt === undefined ? {} : { savedAt }),
  }
}

export function localShiftData(engine: Pick<SyncEngine,
  'localReceipts' | 'queuedCashFlows' | 'sentCashFlows' | 'paidRefunds' | 'queuedRefunds' | 'pendingShiftOps' | 'queuedVoids' | 'syncedVoidOrderIds' | 'syncedRefundOrderIds' | 'partialRefundedAmount'>): LocalShiftData {
  const voids = engine.queuedVoids()
  const receipts = engine.localReceipts()
  const cashFlows = engine.queuedCashFlows()
  const unsent = [
    ...receipts.filter((r) => r.state === 'queued').map((r) => r.shiftId),
    ...engine.queuedRefunds().filter((r) => !r.parked).map((r) => r.shiftId),
    ...voids.filter((v) => !v.parked).map((v) => v.originalShiftId),
    ...cashFlows.filter((f) => !f.parked).map((f) => f.shiftId),
  ]
  return {
    receipts,
    cashFlows,
    unsentShiftIds: [...new Set(unsent.filter((id): id is string => !!id))],
    closeWaitingIds: engine.pendingShiftOps().flatMap((o) =>
      o.type === 'shift_close' && !o.parked && typeof o.payload.shiftId === 'string' ? [o.payload.shiftId] : []),
    replacements: new Map(voids.flatMap((v) => (v.replacementOrderUuid ? [[v.replacementOrderUuid, v.orderId] as const] : []))),
    voidedSaleUuids: new Set(voids.flatMap((v) => (v.orderId === '' && v.saleOrderUuid ? [v.saleOrderUuid] : []))),
    voidedIds: engine.syncedVoidOrderIds(),
    refundedIds: engine.syncedRefundOrderIds(),
    partialRefunded: (ids) => engine.partialRefundedAmount(ids),
    paidRefunds: engine.paidRefunds(),
    sentFlows: engine.sentCashFlows(),
  }
}

const none = (): Bucket => ({ count: 0, total: 0 })
const addTo = (b: Bucket, total: number) => { b.count += 1; b.total += total }
const emptyView = (over: Pick<RecapView, 'source' | 'shift' | 'orders' | 'flows' | 'closeWaiting'>): RecapView =>
  ({ ...over, unsent: none(), parked: none(), notCounted: none(), unsentFlows: 0, parkedFlows: 0, notCountedFlows: 0 })

/** A sale with the refunds the server has acknowledged since its figures were read (`since`). Their payout method is
 *  added as refund rows, so a split sale's money leaves through the method that was chosen. Of partial refunds the larger
 *  sum counts, the copy's or this tablet's, never both: the copy may hold this tablet's refund already (its answer was
 *  lost). A part that was refunded after another tablet's is missing until the next load. */
function refunded(o: Order, ids: readonly string[], local: LocalShiftData, since: number, whole = false): Order {
  if (o.status !== 'completed' && o.status !== 'partially_refunded') return o
  const before = o.refundedAmount ?? 0
  const full = whole || ids.some((id) => local.refundedIds.has(id))
  const amount = full ? o.total : local.partialRefunded(ids)
  if (!full && amount <= before) return o
  let open = amount - before
  const rows: OrderRefund[] = []
  for (const p of local.paidRefunds) {
    if (p.at <= since || !p.orderIds.some((id) => ids.includes(id))) continue
    const part = Math.min(p.amount, open)
    if (part <= 0) continue
    open -= part
    rows.push({ paymentMethod: p.method, amount: part } as OrderRefund)
  }
  return {
    ...o, status: full ? 'refunded' : 'partially_refunded', refundedAmount: amount,
    ...(rows.length ? { refunds: [...(o.refunds ?? []), ...rows] } : {}),
  }
}

const copiedOrder = (o: Order, local: LocalShiftData, since: number): Order =>
  local.voidedIds.has(o.id) && o.status === 'completed' ? { ...o, status: 'cancelled' } : refunded(o, [o.id], local, since)

/** Refunds of sales that are not in the list, paid from this drawer: added to what the shift row says it paid. Only
 *  those confirmed after the row was read; without a copy its age is unknown, so only this tablet's are counted. */
function withPaidRefunds(shift: Shift, orders: readonly Order[], local: LocalShiftData, copy: boolean, since: number): Shift {
  if (!shift.id) return shift
  const listed = new Set(orders.map((o) => o.id))
  const byMethod: Record<string, number> = { ...(copy ? shift.refundsPaidByMethod : {}) }
  for (const p of local.paidRefunds) {
    // A sale of this shift that is not listed brought no money into these figures, so its refund takes none out.
    if (p.shiftId !== shift.id || p.saleShiftId === undefined || p.saleShiftId === shift.id) continue
    if ((copy && p.at <= since) || p.orderIds.some((id) => listed.has(id))) continue
    byMethod[p.method] = (byMethod[p.method] ?? 0) + p.amount
  }
  return { ...shift, refundsPaidByMethod: byMethod }
}

/** Adds this tablet's sales of the shift that the copy does not hold; the others are only named. */
function addLocalSales(view: RecapView, copied: readonly Order[], local: LocalShiftData, methods: PaymentMethodCfg[], since: number) {
  const shiftId = view.shift?.id ?? ''
  const orders = copied.map((o) => copiedOrder(o, local, since))
  const ids = new Set(copied.map((o) => o.id))
  const numbers = new Set(copied.map((o) => o.orderNumber))
  const isReplacement = (r: LocalReceipt) => !!r.replacesOrderNumber || local.replacements.has(r.orderUuid)
  // Plain sales first: a replacement is judged by the sale it replaces.
  for (const r of [...local.receipts].sort((a, b) => Number(isReplacement(a)) - Number(isReplacement(b)))) {
    if (r.shiftId !== shiftId) {
      if (!r.shiftId && r.state === 'queued') addTo(view.notCounted, r.quotedTotal ?? 0)
      continue
    }
    // Already in the copy: by server id; only a sale without one (its answer was lost) is matched by number, which can
    // repeat between tablets.
    if (r.serverOrderId ? ids.has(r.serverOrderId) : numbers.has(r.orderNumber)) continue
    if (r.state === 'synced' && !r.serverOrderId) { addTo(view.notCounted, r.quotedTotal ?? 0); continue }
    if (isReplacement(r)) {
      const replacedId = local.replacements.get(r.orderUuid)
      if (replacedId) {
        // The void overlay adds it while its original still counts.
        if (!orders.some((o) => o.id === replacedId && o.status === 'completed')) addTo(view.notCounted, r.quotedTotal ?? 0)
        continue
      }
      if (!orders.some((o) => o.orderNumber === r.replacesOrderNumber && o.status === 'cancelled')) {
        addTo(view.notCounted, r.quotedTotal ?? 0)
        continue
      }
    }
    if (r.state === 'parked') { addTo(view.parked, r.quotedTotal ?? 0); continue }
    const snap = isSnapshot(r.receiptSnapshot) ? r.receiptSnapshot : null
    if (!snap || typeof r.quotedTotal !== 'number') { addTo(view.notCounted, r.quotedTotal ?? 0); continue }
    const base: Order = {
      ...localReceiptOrder(r, methods), id: r.serverOrderId ?? r.orderUuid,
      subtotal: snap.subtotal, discountAmount: snap.discountAmount, taxAmount: snap.taxAmount,
    }
    const cancelled = r.voided || (r.voidQueued && !r.serverOrderId) || local.voidedSaleUuids.has(r.orderUuid)
    if (cancelled) { orders.push({ ...base, status: 'cancelled' }); continue }
    const saleIds = r.serverOrderId ? [r.serverOrderId, r.orderUuid] : [r.orderUuid]
    orders.push(refunded(base, saleIds, local, 0, r.refunded))
    if (r.state === 'queued') addTo(view.unsent, r.quotedTotal)
  }
  view.orders = orders
}

/** A shift opens on the server some time after this tablet asked for it, and the tablet's clock may run behind: an
 *  entry this close before the opening is still named. It only decides a note, never a figure. */
const OPENING_SLACK_MS = 5 * 60_000

/** Cash entries of this tablet that are in no figure of the shown shift: parked for review, or without a known shift.
 *  A sent one without a shift counts only if the list (`held`) does not have it and it is not older than the shift. */
function countUncountedFlows(view: RecapView, held: ReadonlySet<string>, local: LocalShiftData) {
  const shift = view.shift
  if (!shift) return
  for (const f of local.cashFlows) {
    if (f.parked) { if (f.shiftId === shift.id) view.parkedFlows += 1 }
    else if (f.shiftId === null) view.notCountedFlows += 1
  }
  const opened = Date.parse(shift.openedAt) - OPENING_SLACK_MS
  view.notCountedFlows += local.sentFlows.filter((f) => f.shiftId === null && !held.has(f.flowId) && Date.parse(f.capturedAt) > opened).length
}

/** Beside a fresh answer the figures stay the server's; what this tablet holds and they lack is only named. */
function serverView(loaded: LoadedRecap, local: LocalShiftData): RecapView {
  const view = emptyView({ source: 'server', shift: loaded.shift, orders: loaded.shift ? loaded.orders : null, flows: loaded.flows, closeWaiting: false })
  const ids = new Set(loaded.orders.map((o) => o.id))
  const numbers = new Set(loaded.orders.map((o) => o.orderNumber))
  for (const r of local.receipts) {
    if (r.state !== 'parked' || !loaded.shift || r.shiftId !== loaded.shift.id) continue
    if (r.serverOrderId ? ids.has(r.serverOrderId) : numbers.has(r.orderNumber)) continue
    addTo(view.parked, r.quotedTotal ?? 0)
  }
  countUncountedFlows(view, new Set(loaded.flows.map((f) => f.id)), local)
  return view
}

export function recapView({ header, loaded, local, methods }: {
  header: Shift | null
  loaded: LoadedRecap | null
  local: LocalShiftData
  methods: PaymentMethodCfg[]
}): RecapView {
  const closing = !!loaded?.shift && local.closeWaitingIds.includes(loaded.shift.id)
  // "No shift" from the server does not end a shift whose opening is still queued here.
  if (loaded && !loaded.stale && !closing && !(loaded.shift === null && header?.id === '')) {
    return serverView(loaded, local)
  }
  if (!header) return emptyView({ source: 'none', shift: null, orders: null, flows: [], closeWaiting: local.closeWaitingIds.length > 0 })
  const copy = header.id !== '' && loaded?.shift?.id === header.id ? loaded : null
  const view = emptyView({ source: copy ? 'copy' : 'tablet', shift: copy?.shift ?? header, orders: [], flows: [...(copy?.flows ?? [])], closeWaiting: false })
  if (copy?.savedAt !== undefined) view.savedAt = copy.savedAt
  // A copy of unknown age may already hold every confirmed refund.
  const since = copy?.savedAt ?? Number.POSITIVE_INFINITY
  addLocalSales(view, copy?.orders ?? [], local, methods, since)
  if (view.shift) view.shift = withPaidRefunds(view.shift, view.orders ?? [], local, !!copy, since)
  const held = new Set(view.flows.map((f) => f.id))
  for (const f of local.sentFlows) {
    if (f.shiftId !== view.shift?.id || held.has(f.flowId)) continue
    view.flows.push({ id: f.flowId, type: f.type, amount: f.amount, description: f.description, createdAt: f.capturedAt } as CashFlow)
  }
  for (const f of local.cashFlows) {
    if (f.shiftId !== view.shift?.id || f.parked) continue
    view.unsentFlows += 1
    view.flows.push({ id: f.idempotencyKey, type: f.type, amount: f.amount, description: f.description, createdAt: f.capturedAt } as CashFlow)
  }
  countUncountedFlows(view, held, local)
  return view
}

/** Back online, provisional figures can be loaded again: nothing of the shown shift waits to be sent any more (its
 *  money would drop out while it is on the way). What waits for other shifts does not matter; without a shift that the
 *  server knows, the whole queue has to be sent. */
export function canCatchUp(
  view: Pick<RecapView, 'source' | 'shift'>,
  local: Pick<LocalShiftData, 'closeWaitingIds' | 'unsentShiftIds'> | null,
  queue: { online: boolean; pending: number } | null,
): boolean {
  if (view.source === 'server' || !queue?.online) return false
  const id = view.shift?.id ?? ''
  if (id === '') return queue.pending === 0
  return !local?.closeWaitingIds.includes(id) && !local?.unsentShiftIds.includes(id)
}

/** Grey boxes while loading, unless the tablet can show the shift itself: offline at once, online after RECAP_WAIT_MS. */
export const showRecapSkeleton = (i: { isLoading: boolean; online: boolean; waitedLong: boolean; hasLocalView: boolean }): boolean =>
  i.isLoading && !(i.hasLocalView && (!i.online || i.waitedLong))
