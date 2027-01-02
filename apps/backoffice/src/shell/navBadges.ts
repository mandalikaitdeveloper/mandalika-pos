import { createContext } from 'react'
import { useErpWaiting } from '../screens/integration/useErpWaiting'
import { useTabletAttention } from '../screens/settings/useTabletAttention'
import { useApprovalCount } from '../screens/approvals/useApprovalCount'
import { useOpenSaleMarks } from '../screens/reports/useOpenSaleMarks'
import { useOversellOpenCount } from '../screens/reports/useOversellOpenCount'
import { useSyncReviewCount } from '../screens/syncReview/useSyncReviewCount'
import { useLateSalesCount } from '../screens/stockcount/useLateSalesCount'
import { canCountStock } from '../screens/stockcount/lateSales'
import { seesOpenSaleMarks, type NavUser } from '../lib/navAccess'
import type { RouteDef } from '../lib/router/routes'
import { badgeFor, type BadgeId, type NavBadge } from './navBadgeModel'

// Dashboard work items share the sidebar counts and their polling lifecycle.
export const NavBadgeContext = createContext<(id: BadgeId) => NavBadge | null>(() => null)

/** The polled counts, each fetched only when its menu item is visible to this user. */
export function useNavBadges(visible: readonly RouteDef[], user: NavUser | null, outletId: string | null): (id: BadgeId) => NavBadge | null {
  const review = useSyncReviewCount(visible.some((r) => r.id === 'syncReview'))
  const approval = useApprovalCount(visible.some((r) => r.id === 'approvals'))
  const erp = useErpWaiting(visible.some((r) => r.id === 'erpOutbox'))
  const tablets = useTabletAttention(visible.some((r) => r.id === 'settings'), outletId)
  // Same count as the "Stok Minus" tab badge (A44): unchecked oversell lines in scope.
  const oversell = useOversellOpenCount(
    user?.role === 'admin' || (user?.permissions ?? []).includes('view_reports'),
    outletId,
  )
  const saleMarks = useOpenSaleMarks(seesOpenSaleMarks(user), outletId)
  const { count: lateSales } = useLateSalesCount(visible.some((r) => r.id === 'warehouses') && canCountStock(user), outletId)
  return (id) => badgeFor(id, { review, approval, oversell, saleMarks, erp, lateSales, tablets })
}
