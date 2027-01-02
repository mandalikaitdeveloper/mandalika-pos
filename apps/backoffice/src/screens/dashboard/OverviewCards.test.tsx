import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { CashierTable, SalesKpis } from './OverviewCards'
import { dashboardView } from './fetchDashboard'

const view = dashboardView({ kind: 'orders', now: new Date(), sale: [], refund: [] }, 'today', [])

describe('Ringkasan cards', () => {
  it('labels the turnover KPI and omits comparisons on a genuinely empty day', () => {
    const html = render(<SalesKpis v={view} compare="kemarin" />)
    expect(html).toContain('data-kpi="Omzet"')
    expect(html).not.toMatch(/pembanding|vs kemarin/)
  })
  it('does not call completed sales turnover without refund coverage', () => {
    const html = render(<SalesKpis v={{ ...view, net: null }} compare="" />)
    expect(html).toContain('data-kpi="Penjualan"')
    expect(html).not.toContain('Omzet')
  })
  it('keeps each cashier distinct, previews three and exposes the full list', () => {
    const cashiers = Array.from({ length: 8 }, (_, i) => ({
      id: String(i), name: 'Muhammad Rizky Aditya Pratama ' + i, transactions: 8 - i, revenue: 123456,
    }))
    const html = render(<CashierTable v={{ ...view, cashiers }} />)
    expect(html.match(/scope="row"/g)).toHaveLength(3)
    expect(html).toContain(cashiers[2].name)
    expect(html).toContain('Lihat 8 kasir')
  })
})
