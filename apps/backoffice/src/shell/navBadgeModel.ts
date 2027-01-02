/*
 * Sidebar count badges and what their colour means (D-71):
 *   red   = a person has to decide (Persetujuan Stok, Tinjauan Sinkron, Integrasi ERP: dokumen gagal or a refused key)
 *   amber = worth checking, blocks nothing (Stok minus and marked sales belum dicek, on Laporan; baris opname perlu dihitung ulang,
 *           on Inventori; ERP documents held or waiting; tablet perlu dicek, on Pengaturan)
 */
import type { ErpWaitingCounts } from '../screens/integration/useErpWaiting'
import type { NavId } from '../lib/router/routes'

/** A menu item, or the stock minus number alone (its card on Ringkasan leaves out the marked sales). */
export type BadgeId = NavId | 'oversell'

/** `neutral` = the number could not be loaded: a grey "?" instead of nothing. */
export type BadgeTone = 'danger' | 'warn' | 'neutral'

export interface NavBadge {
  /** Null when it could not be loaded. */
  count: number | null
  tone: BadgeTone
  /** Read out by screen readers; the tests find the review badge by "1 item terbuka". */
  label: string
}

/** Null = unknown. */
interface NavCounts {
  review: number | null
  approval: number | null
  oversell: number | null
  saleMarks: number | null
  erp: ErpWaitingCounts | null
  lateSales: number | null
  tablets: number | null
}

const unknown = (label: string): NavBadge => ({ count: null, tone: 'neutral', label })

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

function oversellBadge(count: number | null): NavBadge | null {
  if (count === null) return unknown('Jumlah stok minus belum diketahui')
  return count > 0 ? { count, tone: 'warn', label: `${count} stok minus belum dicek` } : null
}

/** One number for Laporan: Stok Minus and the marked sales. A known number above zero shows; the unknown one is named. */
function reportsBadge(oversell: number | null, saleMarks: number | null): NavBadge | null {
  const count = (oversell ?? 0) + (saleMarks ?? 0)
  const missing = [...(oversell === null ? ['stok minus'] : []), ...(saleMarks === null ? ['tanda transaksi'] : [])].join(' dan ')
  if (count === 0) return missing ? unknown(`Jumlah ${missing} belum diketahui`) : null
  const parts = [
    ...(oversell ? [`${oversell} stok minus belum dicek`] : []),
    ...(saleMarks ? [`${saleMarks} tanda transaksi belum dicek`] : []),
    ...(missing ? [`jumlah ${missing} belum diketahui`] : []),
  ]
  return { count, tone: 'warn', label: parts.join(', ') }
}

export const badgeFor = (id: BadgeId, counts: NavCounts): NavBadge | null => {
  switch (id) {
    case 'warehouses':
      if (counts.lateSales === null) return unknown('Jumlah baris opname belum diketahui')
      return counts.lateSales > 0 ? { count: counts.lateSales, tone: 'warn', label: `${counts.lateSales} baris opname perlu dihitung ulang` } : null
    case 'reports':
      return reportsBadge(counts.oversell, counts.saleMarks)
    case 'oversell':
      return oversellBadge(counts.oversell)
    case 'approvals':
      if (counts.approval === null) return unknown('Jumlah persetujuan yang menunggu belum diketahui')
      return counts.approval > 0 ? { count: counts.approval, tone: 'danger', label: `${counts.approval} menunggu persetujuan` } : null
    case 'syncReview':
      if (counts.review === null) return unknown('Jumlah item tinjauan belum diketahui')
      return counts.review > 0 ? { count: counts.review, tone: 'danger', label: `${counts.review} item terbuka` } : null
    case 'erpOutbox':
      return counts.erp === null ? unknown('Jumlah dokumen ERP belum diketahui') : erpBadge(counts.erp)
    case 'settings':
      if (counts.tablets === null) return unknown('Jumlah tablet yang perlu dicek belum diketahui')
      return counts.tablets > 0 ? { count: counts.tablets, tone: 'warn', label: `${counts.tablets} tablet perlu dicek` } : null
    default:
      return null
  }
}
