import { describe, expect, it } from 'vitest'
import { chooserGroups, chooserLabel, reportRangeLabel } from './chooserGroups'
import { tabsOf } from '../../lib/router/routes'

const all = tabsOf('reports')

describe('chooserGroups', () => {
  it('lists the three groups with their reports in the agreed order', () => {
    expect(chooserGroups(all).map((g) => [g.title, g.tabs.map((t) => t.label)])).toEqual([
      ['Operasional outlet', ['Transaksi', 'Shift', 'Refund', 'Pembatalan', 'Stok Minus']],
      ['Analisis penjualan', ['Rekap penjualan', 'Bandingkan Periode', 'Pencapaian Mingguan', 'Performa Sales', 'Jam Ramai']],
      ['Promosi dan produk', ['Hadiah Promo', 'Kode Diskon', 'Penjualan Bundle']],
    ])
  })
  it('searches allowed names and descriptions and recalculates groups', () => {
    expect(chooserGroups(all, '  kOdE  ').map(g => g.tabs.map(t => t.key))).toEqual([['codeReport']])
    expect(chooserGroups(all, 'target mingguan').map(g => g.tabs.map(t => t.key))).toEqual([['weekly']])
    expect(chooserGroups(all, 'struk')[0].tabs.map(t => t.key)).toEqual(['orders'])
    expect(chooserGroups(all.filter(t => t.key !== 'orders'), 'struk')).toEqual([])
    expect(chooserGroups(all, '  ')).toEqual(chooserGroups(all))
  })
  it.each([
    ['QRIS', 'export'], ['Unduh data', 'export'], ['voucher', 'codeReport'],
    ['stok negatif', 'oversell'], ['void', 'voids'], ['order', 'orders'],
  ])('finds %s only with access to its report', (term, key) => {
    expect(chooserGroups(all, term).flatMap(g => g.tabs.map(t => t.key))).toEqual([key])
    expect(chooserGroups(all.filter(t => t.key !== key), term)).toEqual([])
  })
  it('covers every report exactly once', () => {
    expect(chooserGroups(all).flatMap((g) => g.tabs.map((t) => t.key)).sort()).toEqual(all.map((t) => t.key).sort())
  })
  it('leaves out reports the user may not open and any group that ends up empty', () => {
    const groups = chooserGroups(all.filter((t) => t.key === 'peak' || t.key === 'orders'))
    expect(groups.map((g) => [g.title, g.tabs.map((t) => t.key)])).toEqual([
      ['Operasional outlet', ['orders']],
      ['Analisis penjualan', ['peak']],
    ])
    expect(chooserGroups([])).toEqual([])
  })
})

describe('chooserLabel', () => {
  const oversell = all.find((t) => t.key === 'oversell')!
  it('adds the open count to Stok Minus', () => {
    expect(chooserLabel(oversell, { oversell: 3, saleMarks: 2 })).toBe('Stok Minus (3)')
    expect(chooserLabel(oversell, { oversell: 0, saleMarks: 2 })).toBe('Stok Minus')
    expect(chooserLabel(oversell, { oversell: null, saleMarks: 0 })).toBe('Stok Minus (?)')
  })
  it('adds the open marks to Transaksi and to no other report', () => {
    expect(chooserLabel(all[0], { oversell: 3, saleMarks: 2 })).toBe('Transaksi (2 belum dicek)')
    expect(chooserLabel(all[0], { oversell: 3, saleMarks: 0 })).toBe('Transaksi')
    expect(chooserLabel(all[0], { oversell: 0, saleMarks: null })).toBe('Transaksi (? belum dicek)')
    const shifts = all.find((t) => t.key === 'shifts')!
    expect(chooserLabel(shifts, { oversell: 3, saleMarks: 2 })).toBe('Shift')
  })
})

describe('reportRangeLabel', () => {
  it('prints one day, a range in one year, and a range across years', () => {
    expect(reportRangeLabel('2026-12-05', '2026-12-05')).toBe('5 Desember 2026')
    expect(reportRangeLabel('2026-11-08', '2026-12-05')).toBe('8 November – 5 Desember 2026')
    expect(reportRangeLabel('2025-12-20', '2026-01-02')).toBe('20 Desember 2025 – 2 Januari 2026')
  })
  it('prints nothing for a day that is not a date', () => {
    expect(reportRangeLabel('', '2026-12-05')).toBe('')
    expect(reportRangeLabel('2026-13-40', '2026-12-05')).toBe('')
  })
})
