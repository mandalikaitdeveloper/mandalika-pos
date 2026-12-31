import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { components } from '@mandalika/api'
import type { LocalReceipt } from '@mandalika/sync'
import { ShiftRecapPanel } from './ShiftRecapPanel'
import { RECAP_CLOSE_SAVED, RECAP_TABLET, type LocalShiftData } from './recapView'

type Shift = components['schemas']['Shift']

const state = vi.hoisted(() => {
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } },
    configurable: true,
  })
  return { storage, online: false }
})
vi.mock('../printer', () => ({ usePrinter: () => ({ printRecap: vi.fn() }) }))
vi.mock('../hooks/useQueueCounts', () => ({ useQueueCounts: () => ({ pending: 1, parked: 0, parkedUnstamped: 0, online: state.online }) }))

const shift = (id: string): Shift => ({
  id, outletId: 'out', cashierId: 'u', cashierName: 'K', status: 'open', openedAt: '2026-12-28T01:00:00Z',
  startingCash: 0, totalSales: 0, totalOrders: 0, totalRefunds: 0, cashSales: 0, cardSales: 0, transferSales: 0, qrisSales: 0,
})
const storeCopy = (s: Shift) => state.storage.set('poscache.unbound.rekap:current',
  JSON.stringify({ completePagination: 1, savedAt: new Date(2026, 11, 28, 14, 5).getTime(), data: { shift: s, orders: [], flows: [] } }))
const unsent: LocalReceipt = {
  orderUuid: 's1', idempotencyKey: 'dev:s1', orderNumber: 'T-1', capturedAt: '2026-12-28T03:00:00Z', outletId: 'out', shiftId: 'A',
  paymentMethod: 'cash', quotedTotal: 87654, state: 'queued', refundQueued: false, refunded: false,
  receiptSnapshot: { v: 2, subtotal: 87654, discountAmount: 0, taxAmount: 0, lines: [] },
}
const local = (over: Partial<LocalShiftData> = {}): LocalShiftData => ({
  receipts: [], cashFlows: [], closeWaitingIds: [], unsentShiftIds: [], replacements: new Map(), voidedSaleUuids: new Set(),
  voidedIds: new Set(), refundedIds: new Set(), partialRefunded: () => 0, paidRefunds: [], sentFlows: [], ...over,
})
const render = (headerShift: Shift | null, data: LocalShiftData = local(), blindCount = false) => renderToStaticMarkup(
  <ShiftRecapPanel isOpen onClose={() => {}} paymentMethods={[{ id: 'cash', label: 'Tunai', isEnabled: true, isCash: true }]}
    userName="Kasir" userRole="cashier" outletName="Outlet" receipt={{} as never} headerShift={headerShift}
    onRefreshShift={async () => true} local={data} onOpenShift={async () => true} onCloseShift={async () => true}
    isOpeningShift={false} isClosingShift={false} queuedRefunds={[]} blindCount={blindCount} />,
)

beforeEach(() => { state.storage.clear(); state.online = false })

describe('the Rekapan tab without network', () => {
  it('offers closing for the shift of the header when the copy is of another one', () => {
    storeCopy(shift('OLD'))
    const html = render(shift('A'))
    expect(html).toContain('aria-label="Tutup Shift"')
    expect(html).toContain(RECAP_TABLET)
    expect(html).not.toContain('Buka Shift Baru')
    expect(html).not.toContain('animate-pulse')
  })

  it('says when the copy of this shift is from, and the slip would be provisional', () => {
    storeCopy(shift('A'))
    expect(render(shift('A'))).toContain('data server terakhir 28/12, 14.05 ditambah transaksi dari tablet ini')
  })

  it('says a saved closing waits, with no count field and no new shift offline', () => {
    storeCopy(shift('A'))
    const html = render(null, local({ closeWaitingIds: ['A'] }))
    expect(html).toContain(RECAP_CLOSE_SAVED)
    expect(html).not.toContain('Terhitung')
    expect(html).not.toContain('Buka Shift Baru')
    expect(html).not.toContain('Rp 0')
  })

  it('shows how many sales are unsent but not their money while the count is blind', () => {
    const html = render(shift('A'), local({ receipts: [unsent] }), true)
    expect(html).toContain('Termasuk 1 penjualan belum terkirim')
    expect(html).not.toContain('87.654')
    expect(render(shift('A'), local({ receipts: [unsent] }))).toContain('87.654')
  })

  it('takes a confirmed refund of an older sale off the recorded money', () => {
    const paid = { refundKey: 'r', orderIds: ['old'], shiftId: 'A', saleShiftId: 'OLD', method: 'cash', amount: 20000, at: 1 }
    expect(render(shift('A'), local({ receipts: [unsent], paidRefunds: [paid] }))).toContain('67.654')
  })

  it('keeps the grey boxes while loading online', () => {
    storeCopy(shift('A'))
    state.online = true
    const html = render(shift('A'))
    expect(html).toContain('Memuat data lengkap…')
    expect(html).not.toContain('aria-label="Tutup Shift"')
  })
})

describe('the whole drawer is counted', () => {
  const opened = { ...shift('A'), startingCash: 100000 }
  const flows = [
    { idempotencyKey: 'dev:i', shiftId: 'A', parked: false, type: 'in', amount: 5000, description: 'x', capturedAt: '2026-12-28T03:00:00Z' },
    { idempotencyKey: 'dev:o', shiftId: 'A', parked: false, type: 'out', amount: 2000, description: 'y', capturedAt: '2026-12-28T03:00:00Z' },
  ]
  const data = local({ receipts: [unsent], cashFlows: flows })

  it('has one count field for cash, and expects opening cash, sales, cash in and cash out', () => {
    const html = render(opened, data)
    expect(html.match(/aria-label="Terhitung"/g)).toHaveLength(1)
    expect(html).toContain('Uang di laci')
    expect(html).toContain('Hitung semua uang tunai di laci, termasuk kas awal.')
    expect(html).toContain('Seharusnya di laci')
    expect(html).toContain('190.654')
    expect(html).toContain('Total seharusnya')
    expect(html).not.toContain('Kas Akhir')
    expect(html).not.toContain('Kas awal Rp 0.')
  })

  it('shows neither cash sales, the expected amount nor a difference while the count is blind', () => {
    const html = render(opened, data, true)
    expect(html).toContain('Uang di laci')
    for (const hidden of ['Seharusnya di laci', 'Penjualan tunai', 'Refund tunai', '87.654', '190.654', 'Total seharusnya']) expect(html).not.toContain(hidden)
    expect(html).toContain('Kas awal')
    expect(html).toContain('100.000')
  })

  it('says where money already in the drawer goes when the shift opened with 0', () => {
    expect(render(shift('A'), data, true)).toContain('Kas awal Rp 0. Uang yang sudah ada di laci sebelum shift dicatat lewat Kas Masuk.')
  })

  it('names a parked cash entry and one without a known shift', () => {
    const html = render(opened, local({ cashFlows: [{ ...flows[0]!, parked: true }, { ...flows[1]!, shiftId: null }] }))
    expect(html).toContain('1 kas masuk/keluar perlu ditinjau (tidak dihitung)')
    expect(html).toContain('1 kas masuk/keluar di tablet ini belum bisa dihitung')
  })
})
