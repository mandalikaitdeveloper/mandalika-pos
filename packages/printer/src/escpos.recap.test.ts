import { describe, it, expect } from 'vitest'
import { buildRecap, money, pad, type RecapData } from './escpos'
import type { components } from '@mandalika/api'

type ReceiptSettings = components['schemas']['ReceiptSettings']
const txt = (u: Uint8Array) => String.fromCharCode(...u)
const settings = { headerText: 'TOKO', footerText: '' } as ReceiptSettings

describe('shift recap slip: refunds of other shifts (A06)', () => {
  const recap: RecapData = {
    title: 'Rekap Shift', outletName: 'BSD', cashierName: 'Kasir', openedAt: null, closedAt: null,
    startingCash: null, closingCash: null, methods: [{ label: 'Tunai', recorded: 275000, counted: null }],
    totalRecorded: 275000, totalCounted: null, cashIn: null, cashOut: null, gross: 0, refundTotal: 0, refundCount: 0,
    discount: 0, surcharge: 0, net: 0, tax: 0, totalSales: 275000, totalOrders: 1, generatedAt: new Date('2026-10-11T00:00:00Z'),
  }
  it('prints nothing extra when there are none', () => {
    const t = txt(buildRecap(recap, settings))
    expect(t).not.toContain('shift lain')
    expect(t).not.toContain('perlu ditinjau')
  })
  it('prints the cross-shift refund line and the parked refunds line', () => {
    const t = txt(buildRecap({ ...recap, crossShiftRefunds: 225000, parkedRefundCount: 2, parkedRefundTotal: 80000 }, settings))
    expect(t).toContain(pad('Refund transaksi shift lain', '-' + money(225000)))
    expect(t).toContain('Refund perlu ditinjau: 2')
    expect(t).toContain(money(80000))
  })
})

describe('shift recap slip: unsynced and legacy refund notes', () => {
  const base = {
    title: 'Rekap Shift', outletName: 'BSD', cashierName: 'Kasir', openedAt: null, closedAt: null,
    startingCash: null, closingCash: null, methods: [], totalRecorded: 0, totalCounted: null, cashIn: null, cashOut: null,
    gross: 0, refundTotal: 0, refundCount: 0, discount: 0, surcharge: 0, net: 0, tax: 0, totalSales: 0, totalOrders: 0,
    generatedAt: new Date('2026-10-11T00:00:00Z'),
  } as RecapData
  it('prints the unsynced refunds line', () => {
    expect(txt(buildRecap({ ...base, unsyncedRefunds: 225000 }, settings))).toContain(pad('Refund belum tersinkron', '-' + money(225000)))
  })
  it('prints the "tanpa detail" note for legacy queued refunds', () => {
    const t = txt(buildRecap({ ...base, unknownRefundDetailCount: 2 }, settings))
    expect(t).toContain('tanpa detail: 2')
    expect(t).toContain('tidak dihitung')
  })
})

describe('shift recap slip: full refunds are an info line outside Kotor (CS-4)', () => {
  const base = {
    title: 'Rekap Shift', outletName: 'BSD', cashierName: 'Kasir', openedAt: null, closedAt: null,
    startingCash: null, closingCash: null, methods: [], totalRecorded: 0, totalCounted: null, cashIn: null, cashOut: null,
    gross: 200000, refundTotal: 50000, refundCount: 2, discount: 20000, surcharge: 0, net: 130000, tax: 0, totalSales: 130000, totalOrders: 1,
    generatedAt: new Date('2026-10-11T00:00:00Z'),
  } as RecapData
  it('prints the deducted line and the info line separately', () => {
    const t = txt(buildRecap({ ...base, refundFullTotal: 100000 }, settings))
    expect(t).toContain(pad('Pengembalian Kotor', '-' + money(50000)))
    expect(t).toContain('Refund penuh ' + money(100000) + ' (di luar Kotor)')
  })
  it('prints no info line without full refunds', () => {
    expect(txt(buildRecap(base, settings))).not.toContain('Refund penuh')
  })
})

describe('shift recap slip: the whole drawer', () => {
  const big = 999999999
  const recap: RecapData = {
    title: 'Rekap Shift', outletName: 'BSD', cashierName: 'Kasir', openedAt: null, closedAt: null,
    startingCash: big, closingCash: big, methods: [{ label: 'QRIS', recorded: big, counted: 0 }],
    totalRecorded: big, totalCounted: big, cashIn: big, cashOut: big, gross: big, refundTotal: 0, refundCount: 0,
    discount: 0, surcharge: 0, net: big, tax: 0, totalSales: big, totalOrders: 1, generatedAt: new Date('2026-12-28T00:00:00Z'),
    drawer: { startingCash: big, cashSales: big, cashIn: big, cashOut: big, cashRefunds: big, expected: big, counted: 0 },
    changedAfterClose: -big,
  }
  // Printed text lines, without the ESC/POS codes in front of them.
  const CODES = [[27, 64], [27, 97, 0], [27, 97, 1], [27, 69, 0], [27, 69, 1], [29, 33, 0], [29, 33, 17], [27, 100, 3], [29, 86, 66, 0]]
    .map((c) => String.fromCharCode(...c))
  const lines = (r: RecapData) => CODES.reduce((s, c) => s.split(c).join(''), txt(buildRecap(r, settings))).split('\n')

  it('prints the drawer, then the other methods, and no separate cash in/out block', () => {
    const t = lines(recap)
    const at = (l: string) => {
      const i = t.indexOf(l)
      expect(i, l).toBeGreaterThan(-1)
      return i
    }
    const order = [
      'LACI KAS', pad('Kas Awal', money(big)), pad('Penjualan Tunai', money(big)), pad('Kas Masuk', money(big)), pad('Kas Keluar', money(big)),
      pad('Refund Tunai', money(big)), pad('Seharusnya', money(big)), pad('Dihitung', '0'), pad('Selisih', money(-big)),
      'NON-TUNAI', 'QRIS', pad('Total Seharusnya', money(big)), pad('Total Terhitung', money(big)), pad('Selisih', '0'),
    ]
    let last = -1
    for (const l of order) {
      const i = t.indexOf(l, last + 1)
      expect(i, l).toBeGreaterThan(last)
      last = i
    }
    for (const gone of ['UANG MASUK/KELUAR', 'PEMBAYARAN', 'Kas Akhir', 'Total Tercatat']) expect(t.join('\n')).not.toContain(gone)
    // The long amount does not cut the words: it moves to its own line.
    const changed = at('Berubah setelah tutup')
    expect(t[changed + 1]).toBe(pad('', money(-big)))
    expect(at(pad('TOTAL', money(big)))).toBeLessThan(changed)
    expect(t.filter((l) => l.length > 32)).toEqual([])
  })

  it('keeps a short change on one line, and prints no count that was not made', () => {
    const t = lines({ ...recap, changedAfterClose: 50000, drawer: { ...recap.drawer!, counted: null } })
    expect(t).toContain(pad('Berubah setelah tutup', '+50.000'))
    expect(t.join('\n')).not.toContain('Dihitung')
  })
})
