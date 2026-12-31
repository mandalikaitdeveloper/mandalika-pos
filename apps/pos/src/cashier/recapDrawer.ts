import type { components } from '@mandalika/api'
import { isCashMethod } from '@mandalika/types'
import { tenderLabel } from '../lib/paymentLabels'
import { hasRealTenders, isCrossRefund, type PaymentMethodCfg } from './recapAggregate'
import type { RecapRow } from './recapRows'
import type { RefundRecap } from './refundRecap'

type Shift = components['schemas']['Shift']
type Order = components['schemas']['Order']
type CashFlow = components['schemas']['CashFlow']

// The closing compares the whole cash drawer: one row for all cash methods, the other methods one by one.
// The server calculates the same figures again from its own records when the closing arrives.

/** Stands for the drawer among the rows and counts; never sent. */
export const DRAWER_ROW_ID = '__drawer'
export const DRAWER_LABEL = 'Uang di laci'

export function isCashOut(t: string): boolean {
  return t === 'out' || t === 'expense' || t === 'withdrawal'
}

const cents = (n: number): number => Math.round(n * 100) / 100

/** The methods whose money lies in the drawer. The first one carries the cash entry of the closing. */
export function drawerMethodIds(methods: readonly PaymentMethodCfg[], byMethod: Readonly<Record<string, number>>): string[] {
  const cash = methods.filter((m) => isCashMethod(methods, m.id))
  const first = (cash.find((m) => m.isEnabled) ?? cash[0])?.id ?? 'cash'
  const withMoney = Object.keys(byMethod).filter((id) => byMethod[id] !== 0 && isCashMethod(methods, id))
  return [...new Set([first, ...cash.map((m) => m.id), ...withMoney])]
}

export interface DrawerFigures {
  methodIds: string[]
  startingCash: number
  /** Before refunds; voided sales are not in it. */
  cashSales: number
  cashIn: number
  cashOut: number
  cashRefunds: number
  /** Cash refunds on this shift's sales that no money of this drawer paid (made in the Backoffice, say). */
  officeRefunds: number
  expected: number
}

export function drawerFigures({ shift, flows, orders, byMethod, rec, methods }: {
  shift: Shift
  flows: readonly CashFlow[]
  /** The orders the figures were added up from. */
  orders: readonly Order[]
  /** Per method, after the refunds and voids still waiting to be sent. */
  byMethod: Readonly<Record<string, number>>
  rec: RefundRecap
  methods: readonly PaymentMethodCfg[]
}): DrawerFigures {
  const methodIds = drawerMethodIds(methods, byMethod)
  const inDrawer = new Set(methodIds)
  const drawerSum = (m: Readonly<Record<string, number>>) => methodIds.reduce((n, id) => n + (m[id] ?? 0), 0)
  const net = drawerSum(byMethod)
  let office = 0
  let paidHere = drawerSum(rec.crossByMethod) + drawerSum(rec.ownPendingByMethod)
  for (const o of orders) {
    if (o.status === 'cancelled') continue
    for (const r of o.refunds ?? []) {
      if (isCrossRefund(o, r) || !inDrawer.has((hasRealTenders(o) && r.paymentMethod) || o.paymentMethod)) continue
      // A row without the field was added by this tablet (recapView), so the money left this drawer. A row that
      // names no shift, or another one, did not come out of it.
      if (r.shiftId === undefined || r.shiftId === shift.id) paidHere += r.amount
      else office += r.amount
    }
  }
  const cashIn = flows.filter((f) => !isCashOut(f.type)).reduce((n, f) => n + f.amount, 0)
  const cashOut = flows.filter((f) => isCashOut(f.type)).reduce((n, f) => n + f.amount, 0)
  return {
    methodIds,
    startingCash: shift.startingCash,
    cashSales: cents(net + office + paidHere),
    cashIn: cents(cashIn),
    cashOut: cents(cashOut),
    cashRefunds: cents(paidHere),
    officeRefunds: cents(office),
    expected: cents(shift.startingCash + net + office + cashIn - cashOut),
  }
}

/** The drawer first, then the methods outside it. */
export function drawerRows(rows: readonly RecapRow[], figures: DrawerFigures): RecapRow[] {
  return [
    { id: DRAWER_ROW_ID, label: DRAWER_LABEL, recorded: figures.expected, configured: true },
    ...rows.filter((r) => !figures.methodIds.includes(r.id)),
  ]
}

export interface ShiftClosing {
  /** The whole drawer as counted. */
  closingCash: number
  countedByMethod: Record<string, number>
  drawerMethods: string[]
}

/** What the closing sends. The cash entry of countedByMethod keeps the meaning "cash sales as counted", so a reader
 *  that knows nothing about the drawer shows the same difference; the cash sales themselves are not in it. */
export function closingOf({ drawerCount, figures, counted }: {
  drawerCount: number
  figures: DrawerFigures
  counted: Readonly<Record<string, number>>
}): ShiftClosing {
  const outside = Object.entries(counted).filter(([id]) => id !== DRAWER_ROW_ID && !figures.methodIds.includes(id))
  const cash = cents(drawerCount - figures.startingCash - figures.cashIn + figures.cashOut - figures.officeRefunds)
  return {
    closingCash: drawerCount,
    countedByMethod: { ...Object.fromEntries(outside), [figures.methodIds[0]!]: cash },
    drawerMethods: figures.methodIds,
  }
}

/** The counts of the rows shown: one kept for a row that has since left the list is not sent. */
export const countsOfRows = (rows: readonly { id: string }[], counted: Readonly<Record<string, number>>): Record<string, number> =>
  Object.fromEntries(rows.flatMap((r) => (counted[r.id] === undefined ? [] : [[r.id, counted[r.id]!]])))

/** The closing from the drawer count as typed; none while the field is empty, which is not the same as 0. */
export function closingFromTyped({ typed, figures, rows, counted }: {
  typed: string
  figures: DrawerFigures | null
  rows: readonly { id: string }[]
  counted: Readonly<Record<string, number>>
}): ShiftClosing | null {
  if (!figures || typed === '') return null
  return closingOf({ drawerCount: Number(typed), figures, counted: countsOfRows(rows, counted) })
}

export interface ClosedRow { id: string; label: string; recorded: number; counted: number | null }

/** The rows of a shift closed with the whole drawer counted, from what was stored at the closing. */
export function closedRows(shift: Shift, methods: readonly PaymentMethodCfg[]): ClosedRow[] {
  const drawer = shift.drawer!
  const sales = shift.salesByMethod ?? {}
  const paid = shift.refundsPaidByMethod ?? {}
  const counts = shift.countedByMethod ?? {}
  const ids = [...new Set([...Object.keys(sales), ...Object.keys(paid), ...Object.keys(counts)])]
  return [
    { id: DRAWER_ROW_ID, label: DRAWER_LABEL, recorded: drawer.expected, counted: drawer.counted },
    ...ids.filter((id) => !drawer.cashMethodIds.includes(id)).map((id) => ({
      id,
      label: tenderLabel(id, methods),
      recorded: cents((sales[id] ?? 0) - (paid[id] ?? 0)),
      counted: counts[id] ?? null,
    })),
  ]
}

const sumOf = (values: number[]): number => cents(values.reduce((a, b) => a + b, 0))

/** The sales of a shift as loaded now, to compare with those stored at its closing. Unknown while they load, after a
 *  failed load and from an older saved copy: such a figure says nothing about what changed. */
export const liveSalesTotal = (load: { loading: boolean; failed: boolean; stale: boolean }, total: number): number | undefined =>
  load.loading || load.failed || load.stale ? undefined : total

/** What the history and the slip show of such a shift: the stored figures, and how far its sales have moved since
 *  (`liveTotalSales` is undefined while the sales are not known, see liveSalesTotal). A method with money and no count counts as 0. */
export function closedRecap(shift: Shift, methods: readonly PaymentMethodCfg[], liveTotalSales: number | undefined) {
  const rows = closedRows(shift, methods)
  const { startingCash, cashSales, cashIn, cashOut, cashRefunds, expected, counted } = shift.drawer!
  const changed = liveTotalSales === undefined ? 0 : cents(liveTotalSales - shift.totalSales)
  return {
    rows,
    totalRecorded: sumOf(rows.map((r) => r.recorded)),
    totalCounted: sumOf(rows.map((r) => r.counted ?? 0)),
    drawer: { startingCash, cashSales, cashIn, cashOut, cashRefunds, expected, counted },
    methods: rows.slice(1).map(({ label, recorded, counted }) => ({ label, recorded, counted })),
    changedAfterClose: changed === 0 ? undefined : changed,
  }
}
