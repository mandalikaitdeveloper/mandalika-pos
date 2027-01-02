import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { NavUser } from '../lib/navAccess'
import { useNavBadges } from './navBadges'

const h = vi.hoisted(() => ({ oversell: [] as unknown[][], saleMarks: [] as unknown[][] }))
vi.mock('../screens/integration/useErpWaiting', () => ({ useErpWaiting: () => null }))
vi.mock('../screens/settings/useTabletAttention', () => ({ useTabletAttention: () => 0 }))
vi.mock('../screens/approvals/useApprovalCount', () => ({ useApprovalCount: () => 0 }))
vi.mock('../screens/syncReview/useSyncReviewCount', () => ({ useSyncReviewCount: () => 0 }))
vi.mock('../screens/stockcount/useLateSalesCount', () => ({ useLateSalesCount: () => ({ count: 0 }) }))
vi.mock('../screens/reports/useOversellOpenCount', () => ({
  useOversellOpenCount: (...args: unknown[]) => { h.oversell.push(args); return 3 },
}))
vi.mock('../screens/reports/useOpenSaleMarks', () => ({
  useOpenSaleMarks: (...args: unknown[]) => { h.saleMarks.push(args); return args[0] ? 2 : 0 },
}))

const badges = (user: NavUser | null) => {
  let badgeOf!: ReturnType<typeof useNavBadges>
  const Probe = () => { badgeOf = useNavBadges([], user, 'o2'); return null }
  renderToStaticMarkup(<Probe />)
  return badgeOf
}

describe('the number of marked sales in the menu', () => {
  beforeEach(() => { h.oversell.length = 0; h.saleMarks.length = 0 })

  it('is asked for those who may check and see the sales, in the chosen outlet', () => {
    for (const [user, enabled] of [
      [{ role: 'admin' }, true],
      [{ role: 'manager', permissions: ['view_reports', 'view_transactions'] }, false],
      [{ role: 'manager', permissions: ['view_transactions', 'void_any'] }, true],
      [{ role: 'cashier', permissions: ['view_transactions', 'void_any'] }, false],
      [null, false],
    ] as const) {
      h.saleMarks.length = 0
      badges(user as NavUser | null)
      expect(h.saleMarks).toEqual([[enabled, 'o2']])
    }
  })

  it('is added to Stok Minus on Laporan, while the Stok Minus number stays alone', () => {
    const badgeOf = badges({ role: 'admin' })
    expect(badgeOf('reports')).toEqual({ count: 5, tone: 'warn', label: '3 stok minus belum dicek, 2 tanda transaksi belum dicek' })
    expect(badgeOf('oversell')).toEqual({ count: 3, tone: 'warn', label: '3 stok minus belum dicek' })
  })
})
