import { describe, expect, it } from 'vitest'
import type { Order } from '@mandalika/api'
import { dashboardView } from './fetchDashboard'

const now = new Date(2027, 0, 2, 12)
const order = (day: number, total: number, refunded = false): Order => ({
  id: String(day) + total, orderNumber: `ORD-${day}-${total}`, outletId: 'outlet-1',
  cashierId: 'cashier-1', cashierName: 'A', items: [], paymentMethod: 'cash',
  subtotal: total, discountAmount: 0, taxAmount: 0, total, amountPaid: total, change: 0,
  status: refunded ? 'refunded' : 'completed',
  businessDate: `2027-01-0${day}`, createdAt: new Date(2027, 0, day, 9).toISOString(),
  ...(refunded && { refundBusinessDate: '2027-01-02', refundedAt: new Date(2027, 0, 2, 11).toISOString() }),
})
const view = (sale: Order[], refund: Order[] | null) => dashboardView({ kind: 'orders', sale, refund, now }, 'today', [])

describe('Omzet', () => {
  it('compares gross to gross including fully refunded sales, with separate refund-day net', () => {
    const returned = order(2, 20000, true)
    const v = view([order(1, 100000), order(2, 100000), returned], [returned])
    expect(v.revenue).toBe(120000)
    expect(v.deltaRevenue).toBe(20)
    expect(v.trend[9].revenue).toBe(120000)
    expect(v.trend[11].revenue).toBe(0)
    expect(v.net?.net).toBe(100000)
    expect(v.orders).toBe(1)
  })
  it('keeps refund-only days visible without counting them as negative turnover', () => {
    const v = view([], [order(1, 20000, true)])
    expect(v.trendEmpty).toBe(false)
    expect(v.revenue).toBe(0)
    expect(v.net?.net).toBe(-20000)
    expect(v.trend.every(t => t.revenue === 0)).toBe(true)
  })
  it('keeps zero-value activity and identifies a genuinely empty period', () => {
    expect(view([order(2, 0)], []).trendEmpty).toBe(false)
    expect(view([], []).trendEmpty).toBe(true)
  })
  it('exposes missing refund support separately from completed sales', () => {
    const v = view([order(2, 30000), order(2, 20000, true)], null)
    expect(v.net).toBeNull()
    expect(v.revenue).toBe(30000)
  })
})
