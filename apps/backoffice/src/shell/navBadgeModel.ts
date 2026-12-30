/*
 * Sidebar count badges and what their colour means (D-71):
 *   red   = a person has to decide (Persetujuan Stok, Tinjauan Sinkron, Integrasi ERP: dokumen gagal or a refused key)
 *   amber = worth checking, blocks nothing (Stok minus belum dicek, on Laporan; baris opname perlu dihitung ulang,
 *           on Inventori; ERP documents held or waiting; tablet perlu dicek, on Pengaturan)
 */
import type { ErpWaitingCounts } from '../screens/integration/useErpWaiting'
import type { NavId } from '../lib/router/routes'

export type BadgeTone = 'danger' | 'warn'

export interface NavBadge {
  count: number
  tone: BadgeTone
  /** Read out by screen readers; the tests find the review badge by "1 item terbuka". */
  label: string
}

interface NavCounts { review: number; approval: number; oversell: number; erp: ErpWaitingCounts; lateSales: number; tablets: number }

/** One number for Integrasi ERP, its parts named in the label; zero parts are left out. */
function erpBadge({ dead, held, late, keyRefused }: ErpWaitingCounts): NavBadge | null {
  const count = dead + held + late
  if (count === 0) return null
  const parts = [[dead, 'gagal'], [held, 'ditahan'], [late, 'menunggu']].filter(([n]) => n !== 0).map(([n, word]) => `${n} ${word}`)
  return {
    count,
    tone: dead > 0 || keyRefused ? 'danger' : 'warn',
    label: `${keyRefused ? 'ERP menolak kunci akses. ' : ''}Dokumen ERP: ${parts.join(', ')}`,
  }
}

export const badgeFor = (id: NavId, counts: NavCounts): NavBadge | null => {
  switch (id) {
    case 'warehouses':
      return counts.lateSales > 0 ? { count: counts.lateSales, tone: 'warn', label: `${counts.lateSales} baris opname perlu dihitung ulang` } : null
    case 'reports':
      return counts.oversell > 0 ? { count: counts.oversell, tone: 'warn', label: `${counts.oversell} stok minus belum dicek` } : null
    case 'approvals':
      return counts.approval > 0 ? { count: counts.approval, tone: 'danger', label: `${counts.approval} menunggu persetujuan` } : null
    case 'syncReview':
      return counts.review > 0 ? { count: counts.review, tone: 'danger', label: `${counts.review} item terbuka` } : null
    case 'erpOutbox':
      return erpBadge(counts.erp)
    case 'settings':
      return counts.tablets > 0 ? { count: counts.tablets, tone: 'warn', label: `${counts.tablets} tablet perlu dicek` } : null
    default:
      return null
  }
}
