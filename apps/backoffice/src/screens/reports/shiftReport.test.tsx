import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Shift } from '@mandalika/api'
import { SNAPSHOT_PENDING_HINT, SNAPSHOT_PENDING_LABEL } from './shiftFlags'
import { csvCell } from '../../lib/csvUtils'
import { ShiftDetailPanel } from './ShiftDetailPanel'
import { SHIFT_VIEWS, hasDifference, matchesShift, nonCashRows, salesLines, shiftReconciliation, correctedCell, shiftColumns, shiftCsvRow, summarizeShifts } from './shiftReport'

const base = {
  id: 's', outletId: 'o1', cashierName: 'Ayu', openedAt: '2026-11-01T02:00:00Z', startingCash: 100000,
  totalSales: 0, totalOrders: 0, totalRefunds: 0, cashSales: 0, cardSales: 0, transferSales: 0, qrisSales: 0,
}
const open = { ...base, status: 'open', closedAt: null, closingCash: null } as unknown as Shift
const closed = {
  ...base, status: 'closed', closedAt: '2026-11-01T10:00:00Z', closingCash: 650000, totalSales: 500000, totalOrders: 7,
  totalRefunds: 25000, cashSales: 300000, cardSales: 50000, transferSales: 100000, qrisSales: 50000,
} as unknown as Shift
const SNAP_COLS = ['transaksi', 'refund', 'penjualan']
const detail = (shift: Shift, canViewOrders = true) => renderToStaticMarkup(
  <ShiftDetailPanel shift={shift} outlet="BSD" canViewOrders={canViewOrders} onClose={() => {}} />,
)
const outletName = () => 'BSD'

describe('summarizeShifts', () => {
  it('sums closed shifts only, counts every shift and the open ones', () => {
    expect(summarizeShifts([open, closed, closed])).toEqual({ totalSales: 1000000, totalOrders: 14, totalRefunds: 50000, shiftCount: 3, openCount: 1 })
  })
  it('has no open shifts when all are closed', () => {
    expect(summarizeShifts([closed]).openCount).toBe(0)
  })
})

describe('shiftCsvRow', () => {
  it('writes "Belum dihitung" in the snapshot columns of an open shift and keeps the rest', () => {
    const row = shiftCsvRow(open, outletName)
    for (const k of ['Kas Akhir', 'Total Penjualan', 'Refund penjualan shift', 'Jumlah Transaksi', 'Tunai', 'Kartu', 'Transfer', 'QRIS']) {
      expect(row[k]).toBe(SNAPSHOT_PENDING_LABEL)
    }
    expect(row.Status).toBe('open')
    expect(row['Kas Awal']).toBe(100000)
  })
  it('keeps a closed shift numeric', () => {
    const row = shiftCsvRow(closed, outletName)
    expect(row['Kas Akhir']).toBe(650000)
    expect(row['Total Penjualan']).toBe(500000)
    expect(row['Jumlah Transaksi']).toBe(7)
    expect(row.QRIS).toBe(50000)
  })
  it('writes Dibuka/Ditutup as yyyy-MM-dd HH:mm and keeps "-" for a missing Ditutup', () => {
    const local = new Date(2026, 10, 9, 21, 41).toISOString()
    const row = shiftCsvRow({ ...closed, openedAt: local, closedAt: local } as Shift, outletName)
    expect(row.Dibuka).toBe('2026-11-09 21:41')
    expect(row.Ditutup).toBe('2026-11-09 21:41')
    expect(shiftCsvRow(open, outletName).Ditutup).toBe('-')
    expect(csvCell(shiftCsvRow(open, outletName).Ditutup)).toBe('-')
  })
  it('keeps column names and order', () => {
    expect(Object.keys(shiftCsvRow(closed, outletName))).toEqual([
      'Kasir', 'Outlet', 'Dibuka', 'Ditutup', 'Status', 'Kas Awal', 'Kas Akhir', 'Total Penjualan', 'Refund penjualan shift',
      'Refund dibayar (Tunai)', 'Jumlah Transaksi', 'Tunai', 'Kartu', 'Transfer', 'QRIS',
      'Koreksi Total Penjualan', 'Koreksi Jumlah Transaksi', 'Koreksi Tunai', 'Koreksi Kartu', 'Koreksi Transfer', 'Koreksi QRIS',
      'Metode Lain', 'Penjualan Tunai Laci (sebelum refund)', 'Kas Masuk', 'Kas Keluar', 'Refund Tunai Laci', 'Seharusnya di Laci',
      'Selisih Kas', 'Selisih Non-Tunai', 'Ditutup Oleh',
    ])
  })
})

describe('shiftColumns rendering', () => {
  const cols = shiftColumns(outletName).filter((c) => SNAP_COLS.includes(c.id))
  it('shows "Belum dihitung" with the hint for an open shift', () => {
    expect(cols).toHaveLength(3)
    const panel = detail(open)
    expect(panel).toContain(SNAPSHOT_PENDING_LABEL)
    expect(panel).toContain(SNAPSHOT_PENDING_HINT)
    for (const method of ['Tunai', 'QRIS', 'Transfer', 'Kartu']) {
      expect(panel).not.toContain(`>${method}</dt>`)
      expect(detail(closed)).toContain(`>${method}</dt>`)
    }
    for (const c of cols) {
      const html = renderToStaticMarkup(<>{c.cell(open)}</>)
      expect(html).toContain(SNAPSHOT_PENDING_LABEL)
      expect(html).toContain(SNAPSHOT_PENDING_HINT)
    }
  })
  it('shows money for a closed shift', () => {
    for (const c of cols) expect(renderToStaticMarkup(<>{c.cell(closed)}</>)).not.toContain(SNAPSHOT_PENDING_LABEL)
    const sales = cols.find((c) => c.id === 'penjualan')!
    expect(renderToStaticMarkup(<>{sales.cell(closed)}</>)).toMatch(/500[.,]000/)
  })
})

describe('corrected closed shift', () => {
  const corrected = {
    ...closed,
    corrections: {
      count: 1,
      byMethod: { cash: -100000 },
      items: [{ voidId: 'v1', orderId: 'o9', orderNumber: 'INV-0009', kind: 'void', method: 'cash', amount: -100000, createdAt: '2026-11-02T01:00:00Z' }],
    },
    correctedTotalSales: 400000, correctedTotalOrders: 6, correctedCashSales: 200000,
    correctedCardSales: 50000, correctedTransferSales: 100000, correctedQrisSales: 50000,
  } as unknown as Shift
  const cols = shiftColumns(outletName)
  const html = (id: string, s: Shift) => renderToStaticMarkup(<>{cols.find((c) => c.id === id)!.cell(s)}</>)

  it('closed corrected shift shows dikoreksi setelah ditutup and Asli → Setelah koreksi', () => {
    expect(html('kasir', corrected)).toContain('dikoreksi setelah ditutup')
    expect(html('penjualan', corrected)).toContain('→')
    const panel = detail(corrected)
    expect(panel).toMatch(/Tunai<\/dt><dd>Rp.300\.000 → Rp.200\.000/)
    expect(panel).toMatch(/QRIS<\/dt><dd>Rp.50\.000<\/dd>/)
    expect(panel).toContain('7 → 6')
    expect(html('kasir', closed)).not.toContain('dikoreksi')
    expect(shiftCsvRow(corrected, outletName)['Koreksi Total Penjualan']).toBe(400000)
    expect(shiftCsvRow(corrected, outletName)['Kas Akhir']).toBe(650000)
    expect(shiftCsvRow(closed, outletName)['Koreksi Total Penjualan']).toBe('')
  })
  it('corrections list shows each delta with its order number and signed amount', () => {
    const out = detail(corrected)
    expect(out).toContain('INV-0009')
    expect(out).toContain('Batal')
    expect(out).toContain('\u2212')
    expect(out).toContain('q=INV-0009')
    expect(detail(corrected, false)).toContain('INV-0009')
    expect(detail(corrected, false)).not.toContain('q=INV-0009')
  })
  it('correctedCell shows the plain amount when nothing changed', () => {
    expect(correctedCell(5, undefined)).toBe(correctedCell(5, 5))
  })
})

describe('shift reconciliation at close', () => {
  const counted = { ...closed, countedByMethod: { cash: 200000, qris: 240000 },
    refundsPaidByMethod: { cash: 30000, qris: 20000 }, correctedTotalSales: 400000 }
  it('deducts only payouts for other shifts from the original net sales', () => {
    expect(shiftReconciliation(counted)).toEqual({ counted: 440000, paid: 50000, recorded: 450000, difference: -10000 })
    expect(matchesShift(counted, 'difference', ' ayU ')).toBe(true)
    expect(matchesShift(counted, 'difference', 'Dewi')).toBe(false)
    expect(matchesShift({ ...counted, countedByMethod: { cash: 450000 } }, 'difference', '')).toBe(false)
  })
  it('does not infer a variance for an open shift, missing count or legacy payout data', () => {
    expect(shiftReconciliation({ ...counted, status: 'open' })).toBeNull()
    expect(shiftReconciliation({ ...counted, refundsPaidByMethod: null })).toBeNull()
    expect(shiftReconciliation({ ...counted, countedByMethod: {} })).toBeNull()
    expect(matchesShift({ ...open, startingCashWarning: true }, 'negative', '')).toBe(true)
  })
})

// A closing that counted the whole drawer. The cash entry of countedByMethod is what the server writes:
// count - opening cash - cash in + cash out - office refunds.
function markedShift(d: {
  startingCash?: number; sales?: number; refunds?: number; office?: number; cashIn?: number; cashOut?: number
  count?: number; qris?: number; qrisCounted?: number | null; countedAt?: string
}): Shift {
  const { startingCash = 100000, sales = 200000, refunds = 0, office = 0, cashIn = 0, cashOut = 0, qris = 0 } = d
  const expected = startingCash + sales + cashIn - cashOut - refunds
  const count = d.count ?? expected
  const qrisCounted = d.qrisCounted === undefined ? qris : d.qrisCounted
  const cash = sales - office - refunds
  return {
    ...closed, startingCash, closingCash: count, totalSales: cash + qris, cashSales: cash, cardSales: 0, transferSales: 0, qrisSales: qris,
    totalRefunds: office + refunds, refundsPaidByMethod: {},
    salesByMethod: { ...(cash ? { cash } : {}), ...(qris ? { qris } : {}) },
    countedByMethod: { cash: count - startingCash - cashIn + cashOut - office, ...(qrisCounted === null || (!qris && !qrisCounted) ? {} : { qris: qrisCounted }) },
    drawer: {
      startingCash, cashSales: sales, cashIn, cashOut, cashRefunds: refunds, officeRefunds: office, expected, counted: count,
      difference: count - expected, cashMethodIds: ['cash'], countedAt: d.countedAt,
    },
  } as unknown as Shift
}
const cell = (s: Shift) => renderToStaticMarkup(<>{shiftColumns(outletName).find((c) => c.id === 'penjualan')!.cell(s)}</>)
const line = (label: string, value: string) => new RegExp(`${label}</dt><dd[^>]*>${value}</dd>`)

describe('a closing that counted the whole drawer', () => {
  it('has no false difference from the opening cash in list, filter, detail and CSV', () => {
    const s = markedShift({})
    expect(cell(s)).not.toContain('Selisih')
    expect(matchesShift(s, 'difference', '')).toBe(false)
    const panel = detail(s)
    expect(panel).toContain('Laci kas saat tutup')
    expect(panel).toMatch(line('Seharusnya di laci', 'Rp.300\\.000'))
    expect(panel).toMatch(line('Dihitung kasir', 'Rp.300\\.000'))
    expect(panel).toMatch(line('Selisih kas', 'Rp.0'))
    expect(panel).not.toContain('Rekonsiliasi saat tutup')
    expect(panel).not.toContain('Refund dari kantor')
    expect(shiftCsvRow(s, outletName)).toMatchObject({ 'Kas Awal': 100000, 'Kas Akhir': 300000, 'Seharusnya di Laci': 300000, 'Selisih Kas': 0, 'Selisih Non-Tunai': 0, 'Metode Lain': 0 })
  })
  it('adds up in the CSV: opening + cash sales + in - out - drawer refunds = expected', () => {
    for (const s of [
      markedShift({ sales: 275000, refunds: 75000, cashIn: 50000, cashOut: 20000 }),
      markedShift({ startingCash: 375000, sales: 0, refunds: 75000 }),
      markedShift({ office: 50000 }),
      markedShift({ office: 50000, cashOut: 50000 }),
    ]) {
      const row = shiftCsvRow(s, outletName)
      const n = (k: string) => row[k] as number
      expect(n('Kas Awal') + n('Penjualan Tunai Laci (sebelum refund)') + n('Kas Masuk') - n('Kas Keluar') - n('Refund Tunai Laci')).toBe(n('Seharusnya di Laci'))
      expect(hasDifference(s)).toBe(false)
    }
    expect(detail(markedShift({ office: 50000 }))).toMatch(line('Refund dari kantor \\(tidak dari laci\\)', 'Rp.50\\.000'))
  })
  it('finds +50.000 in cash and -50.000 in QRIS, which cancel out in a total', () => {
    const s = markedShift({ count: 350000, qris: 100000, qrisCounted: 50000 })
    expect(shiftReconciliation(s)!.difference).toBe(0)
    expect(matchesShift(s, 'difference', '')).toBe(true)
    expect(SHIFT_VIEWS.find((v) => v.value === 'difference')!.label).toBe('Ada selisih')
    expect(cell(s)).toMatch(/Selisih kas \+Rp.50\.000/)
    expect(cell(s)).toMatch(/Selisih non-tunai -Rp.50\.000/)
    expect(shiftCsvRow(s, outletName)).toMatchObject({ 'Selisih Kas': 50000, 'Selisih Non-Tunai': -50000 })
  })
  it('still marks a row whose non-cash differences cancel out, and keeps the net amount in the CSV', () => {
    const s = { ...markedShift({ qris: 100000, qrisCounted: 150000 }), salesByMethod: { cash: 200000, qris: 100000, bca: 50000 } } as Shift
    expect(cell(s)).toContain('Selisih non-tunai di 2 metode')
    expect(cell(s)).not.toContain('Selisih kas')
    expect(shiftCsvRow(s, outletName)['Selisih Non-Tunai']).toBe(0)
    expect(cell(markedShift({ qris: 100000 }))).not.toContain('Selisih')
  })
  it('shows cash in and cash out each on its own line', () => {
    const panel = detail(markedShift({ cashIn: 50000, cashOut: 20000 }))
    expect(panel).toMatch(line('Kas masuk', 'Rp.50\\.000'))
    expect(panel).toMatch(line('Kas keluar', 'Rp.20\\.000'))
  })
  it('lists a non-cash method that only paid a refund for another shift', () => {
    const s = { ...markedShift({}), refundsPaidByMethod: { qris: 40000 } } as Shift
    expect(nonCashRows(s)).toEqual([{ id: 'qris', recorded: -40000, counted: null, difference: 40000 }])
  })
  it('leaves no fraction of a rupiah in a difference', () => {
    const s = markedShift({ qris: 0.1, qrisCounted: 0.3 })
    expect(nonCashRows(s)![0].difference).toBe(0.2)
  })
  it('counts a non-cash method with money and no count as 0', () => {
    const s = markedShift({ qris: 100000, qrisCounted: null })
    expect(nonCashRows(s)).toEqual([{ id: 'qris', recorded: 100000, counted: null, difference: -100000 }])
    expect(cell(s)).toMatch(/Selisih non-tunai -Rp.100\.000/)
    expect(matchesShift(s, 'difference', '')).toBe(true)
    const panel = detail(s)
    expect(panel).toContain('Pembayaran non-tunai')
    expect(panel).toMatch(line('Tercatat', 'Rp.100\\.000'))
    expect(panel).toMatch(line('Terhitung', '—'))
    expect(panel).toMatch(line('Selisih', '-Rp.100\\.000'))
    expect(shiftCsvRow(s, outletName)['Selisih Non-Tunai']).toBe(-100000)
  })
  it('takes refunds paid for other shifts off the recorded non-cash amount', () => {
    const s = { ...markedShift({ qris: 100000, qrisCounted: 60000 }), refundsPaidByMethod: { qris: 40000 } } as Shift
    expect(nonCashRows(s)).toEqual([{ id: 'qris', recorded: 60000, counted: 60000, difference: 0 }])
  })
  it('says when the count was taken long before the server got it', () => {
    const late = detail(markedShift({ countedAt: '2026-11-01T09:00:00Z' }))
    expect(late).toMatch(/Dihitung [^<]+, diterima server [^<]+\. Transaksi di antaranya ikut dihitung\./)
    expect(detail(markedShift({ countedAt: '2026-11-01T09:56:00Z' }))).not.toContain('diterima server')
  })
  it('keeps an old shift as it was and says why there is no drawer breakdown', () => {
    const old = { ...closed, countedByMethod: { cash: 300000 }, refundsPaidByMethod: {} } as Shift
    expect(nonCashRows(old)).toBeNull()
    expect(cell(old)).toMatch(/Selisih -Rp.200\.000/)
    const panel = detail(old)
    expect(panel).toContain('Rekonsiliasi saat tutup')
    expect(panel).toContain('Rincian laci kas tidak ada untuk shift ini. Tablet versi lama hanya membandingkan penjualan.')
    expect(panel).not.toContain('Laci kas saat tutup')
    expect(shiftCsvRow(old, outletName)).toMatchObject({ Tunai: 300000, 'Kas Akhir': 650000, 'Kas Masuk': '', 'Seharusnya di Laci': '', 'Selisih Kas': '' })
    expect(shiftCsvRow(open, outletName)).toMatchObject({ 'Metode Lain': SNAPSHOT_PENDING_LABEL, 'Selisih Kas': SNAPSHOT_PENDING_LABEL })
    expect(detail(open)).not.toContain('Rincian laci kas')
  })
})

describe('sales per method', () => {
  // total 1.050.000, the four fixed lines add up to 950.000
  const s = { ...closed, totalSales: 1050000, cashSales: 500000, qrisSales: 250000, transferSales: 100000, cardSales: 100000 } as Shift
  const methods = [{ id: 'bca', label: 'BCA', isEnabled: true }]
  const withMethods = { ...s, salesByMethod: { cash: 500000, qris: 250000, transfer: 100000, card: 100000, bca: 100000 } } as Shift
  it('shows every method with money', () => {
    expect(salesLines(withMethods, methods).map((l) => [l.label, l.amount])).toEqual(
      [['Tunai', 500000], ['QRIS', 250000], ['Transfer', 100000], ['Kartu', 100000], ['BCA', 100000]])
    expect(shiftCsvRow(withMethods, outletName)['Metode Lain']).toBe(100000)
  })
  it('keeps Tunai at 0 and follows a correction of a method', () => {
    const c = { ...closed, totalSales: 100000, salesByMethod: { bca: 100000 }, corrections: { count: 1, byMethod: { bca: -100000 }, items: [] }, correctedTotalSales: 0 } as unknown as Shift
    expect(salesLines(c, methods)).toEqual([
      { id: 'cash', label: 'Tunai', amount: 0, corrected: 0 }, { id: 'bca', label: 'BCA', amount: 100000, corrected: 0 },
    ])
  })
  it('lists a method that only a correction brought in', () => {
    const c = { ...closed, totalSales: 100000, salesByMethod: { cash: 100000 }, correctedTotalSales: 100000,
      corrections: { count: 1, byMethod: { cash: -100000, bca: 100000 }, items: [] } } as unknown as Shift
    expect(salesLines(c, methods)).toEqual([
      { id: 'cash', label: 'Tunai', amount: 100000, corrected: 0 }, { id: 'bca', label: 'BCA', amount: 0, corrected: 100000 },
    ])
  })
  it('corrects Metode lain of an older shift', () => {
    const c = { ...s, corrections: { count: 1, byMethod: { bca: -40000 }, items: [] }, correctedTotalSales: 1010000,
      correctedCashSales: 500000, correctedQrisSales: 250000, correctedTransferSales: 100000, correctedCardSales: 100000 } as unknown as Shift
    expect(salesLines(c).at(-1)).toEqual({ id: 'other', label: 'Metode lain', amount: 100000, corrected: 60000 })
  })
  it('makes no Metode lain line out of a rounding rest', () => {
    const c = { ...closed, totalSales: 0.3, cashSales: 0.1, qrisSales: 0.2, cardSales: 0, transferSales: 0 } as Shift
    expect(salesLines(c).map((l) => l.id)).toEqual(['cash', 'qris', 'transfer', 'card'])
  })
  it('names the shortfall of an older shift Metode lain', () => {
    expect(salesLines(s).map((l) => [l.label, l.amount]).at(-1)).toEqual(['Metode lain', 100000])
    expect(salesLines(closed).map((l) => l.label)).toEqual(['Tunai', 'QRIS', 'Transfer', 'Kartu'])
  })
})

describe('who closed the shift', () => {
  const kasir = (s: Shift) => renderToStaticMarkup(<>{shiftColumns(outletName).find((c) => c.id === 'kasir')!.cell(s)}</>)
  const by = { ...closed, closedBy: 'u2', closedByName: 'Budi' } as Shift

  it('names the closer under the opener, in the detail and in the CSV', () => {
    expect(kasir(by)).toContain('Ayu')
    expect(kasir(by)).toContain('Ditutup oleh Budi')
    expect(detail(by)).toContain('<dt>Dibuka oleh</dt><dd>Ayu</dd>')
    expect(detail(by)).toContain('<dt>Ditutup oleh</dt><dd>Budi</dd>')
    expect(shiftCsvRow(by, outletName)).toMatchObject({ Kasir: 'Ayu', 'Ditutup Oleh': 'Budi' })
  })

  // Blank, null and missing (an answer of the previous server) all mean not known.
  it.each([['spaces', '   '], ['null', null], ['missing', undefined]])('never shows the opener for a closer of %s', (_, closedByName) => {
    const s = { ...closed, closedByName } as Shift
    expect(kasir(s)).toContain('Penutup tidak tercatat')
    expect(kasir(s)).not.toContain('Ditutup oleh')
    expect(detail(s)).toContain('<dt>Ditutup oleh</dt><dd>Tidak tercatat</dd>')
    expect(shiftCsvRow(s, outletName)['Ditutup Oleh']).toBe('Tidak tercatat')
  })

  it('says nothing about a closer while the shift is open', () => {
    expect(kasir(open)).not.toContain('Ditutup oleh')
    expect(kasir(open)).not.toContain('Penutup tidak tercatat')
    expect(detail(open)).toContain('<dt>Ditutup oleh</dt><dd>Belum ditutup</dd>')
    expect(shiftCsvRow(open, outletName)['Ditutup Oleh']).toBe('-')
  })

  it('is found by opener or closer, and only by a stored name', () => {
    expect(matchesShift(by, '', ' ayU ')).toBe(true)
    expect(matchesShift(by, '', 'budi')).toBe(true)
    expect(matchesShift(by, '', 'Dewi')).toBe(false)
    expect(matchesShift({ ...closed, closedByName: null } as Shift, '', '')).toBe(true)
    expect(matchesShift({ ...closed, closedByName: null } as Shift, '', 'tidak tercatat')).toBe(false)
  })
})
