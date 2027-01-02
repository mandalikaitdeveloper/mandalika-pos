import { describe, expect, it } from 'vitest'
import { badgeFor } from './navBadgeModel'

const erp = { dead: 5, held: 0, late: 0, keyRefused: false }
const counts = { review: 4, approval: 2, oversell: 3, saleMarks: 0, erp, lateSales: 6, tablets: 2 }
const erpBadge = (over: Partial<typeof erp>) => badgeFor('erpOutbox', { ...counts, erp: { ...erp, ...over } })

describe('badgeFor (D-71 colours)', () => {
  it('red for what needs a decision', () => {
    expect(badgeFor('approvals', counts)).toEqual({ count: 2, tone: 'danger', label: '2 menunggu persetujuan' })
    expect(badgeFor('syncReview', counts)).toEqual({ count: 4, tone: 'danger', label: '4 item terbuka' })
    expect(badgeFor('erpOutbox', counts)).toEqual({ count: 5, tone: 'danger', label: 'Dokumen ERP: 5 gagal' })
  })

  it('amber for what only needs a look', () => {
    expect(badgeFor('reports', counts)).toEqual({ count: 3, tone: 'warn', label: '3 stok minus belum dicek' })
    expect(badgeFor('warehouses', counts)).toEqual({ count: 6, tone: 'warn', label: '6 baris opname perlu dihitung ulang' })
    expect(badgeFor('settings', counts)).toEqual({ count: 2, tone: 'warn', label: '2 tablet perlu dicek' })
  })

  it('no badge at zero or on other screens', () => {
    expect(badgeFor('syncReview', { ...counts, review: 0 })).toBeNull()
    expect(badgeFor('reports', { ...counts, oversell: 0 })).toBeNull()
    expect(badgeFor('approvals', { ...counts, approval: 0 })).toBeNull()
    expect(erpBadge({ dead: 0 })).toBeNull()
    expect(badgeFor('settings', { ...counts, tablets: 0 })).toBeNull()
    expect(badgeFor('warehouses', { ...counts, lateSales: 0 })).toBeNull()
    expect(badgeFor('products', counts)).toBeNull()
  })

  it.each([
    ['approvals', 'approval', 'Jumlah persetujuan yang menunggu belum diketahui'],
    ['syncReview', 'review', 'Jumlah item tinjauan belum diketahui'],
    ['reports', 'oversell', 'Jumlah stok minus belum diketahui'],
    ['erpOutbox', 'erp', 'Jumlah dokumen ERP belum diketahui'],
    ['warehouses', 'lateSales', 'Jumlah baris opname belum diketahui'],
    ['settings', 'tablets', 'Jumlah tablet yang perlu dicek belum diketahui'],
  ] as const)('%s: an unknown count gets a neutral badge', (id, key, label) => {
    expect(badgeFor(id, { ...counts, [key]: null })).toEqual({ count: null, tone: 'neutral', label })
  })

  const reports = (oversell: number | null, saleMarks: number | null) => badgeFor('reports', { ...counts, oversell, saleMarks })

  it('Laporan adds the open marks of sales to the unchecked stock minus and names both', () => {
    expect(reports(3, 2)).toEqual({ count: 5, tone: 'warn', label: '3 stok minus belum dicek, 2 tanda transaksi belum dicek' })
    expect(reports(0, 2)).toEqual({ count: 2, tone: 'warn', label: '2 tanda transaksi belum dicek' })
    expect(reports(0, 0)).toBeNull()
  })

  it('Laporan keeps the known number and names the unknown one, else it is unknown', () => {
    expect(reports(3, null)).toEqual({ count: 3, tone: 'warn', label: '3 stok minus belum dicek, jumlah tanda transaksi belum diketahui' })
    expect(reports(null, 2)).toEqual({ count: 2, tone: 'warn', label: '2 tanda transaksi belum dicek, jumlah stok minus belum diketahui' })
    expect(reports(0, null)).toEqual({ count: null, tone: 'neutral', label: 'Jumlah tanda transaksi belum diketahui' })
    expect(reports(null, 0)).toEqual({ count: null, tone: 'neutral', label: 'Jumlah stok minus belum diketahui' })
    expect(reports(null, null)).toEqual({ count: null, tone: 'neutral', label: 'Jumlah stok minus dan tanda transaksi belum diketahui' })
  })

  it('the stock minus number alone does not take in the marks', () => {
    for (const saleMarks of [0, 2, null]) {
      expect(badgeFor('oversell', { ...counts, saleMarks })).toEqual({ count: 3, tone: 'warn', label: '3 stok minus belum dicek' })
    }
    expect(badgeFor('oversell', { ...counts, oversell: 0, saleMarks: 2 })).toBeNull()
    expect(badgeFor('oversell', { ...counts, oversell: null })).toEqual({ count: null, tone: 'neutral', label: 'Jumlah stok minus belum diketahui' })
  })

  it('counts held and late ERP documents too, amber while nothing failed', () => {
    expect(erpBadge({ dead: 0, held: 2 })).toEqual({ count: 2, tone: 'warn', label: 'Dokumen ERP: 2 ditahan' })
    expect(erpBadge({ dead: 0, late: 40 })).toEqual({ count: 40, tone: 'warn', label: 'Dokumen ERP: 40 menunggu' })
    expect(erpBadge({ held: 2, late: 40 })).toEqual({ count: 47, tone: 'danger', label: 'Dokumen ERP: 5 gagal, 2 ditahan, 40 menunggu' })
  })

  it('is red and says so first when the ERP refuses the key, also with nothing failed', () => {
    expect(erpBadge({ dead: 0, late: 3, keyRefused: true }))
      .toEqual({ count: 3, tone: 'danger', label: 'ERP menolak kunci akses. Dokumen ERP: 3 menunggu' })
  })
})
