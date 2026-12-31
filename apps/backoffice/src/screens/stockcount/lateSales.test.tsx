import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { StockCount, StockCountLateSale } from '@mandalika/api'
import { canCountStock, closeConsequence, lateSaleRows, lateSaleStatus, openLateSaleLines } from './lateSales'
import { LateSalesPanel } from './LateSalesPanel'

const sale = (n: number, over: Partial<StockCountLateSale> = {}): StockCountLateSale => ({
  movementId: `m${n}`, productId: 'p1', variantSize: '30ml', qty: 2, orderNumber: `TRX-${n}`,
  soldAt: '2026-05-10T02:00:00Z', arrivedAt: '2026-05-10T05:00:00Z', ...over,
})
const closed = sale(3, { productId: 'p2', resolvedAt: '2026-05-11T02:00:00Z', resolution: 'closed', note: 'sudah dicek', resolvedByName: 'Sari' })
const item = (productId: string, productName: string) => ({ productId, productName, variantSize: '30ml', sku: productId, frozenQty: 10 })
const count = (lateSales?: StockCountLateSale[], over: Partial<StockCount> = {}): StockCount => ({
  id: 'c1', name: 'Opname', status: 'completed', type: 'regular', outletId: 'o1', createdBy: 'u', createdAt: '2026-05-10T01:00:00Z',
  items: [item('p1', 'Parfum A'), item('p2', 'Parfum B')], lateSales, ...over,
})
const panel = (sc: StockCount) => renderToStaticMarkup(<LateSalesPanel count={sc} onRecounted={() => {}} onClosed={() => {}} />)

describe('late sales of a count', () => {
  it('counts count lines with an open mark, not sales', () => {
    expect(openLateSaleLines(count([sale(1), sale(2), closed]))).toEqual(new Set(['p1|30ml']))
    expect(openLateSaleLines(count())).toEqual(new Set())
  })

  it('groups the sales of a line and offers its open marks once', () => {
    const rows = lateSaleRows(count([sale(1), closed, sale(2)]))
    expect(rows.map((r) => [r.sale.movementId, r.productName, r.closes])).toEqual([
      ['m1', 'Parfum A', ['m1', 'm2']],
      ['m2', 'Parfum A', null],
      ['m3', 'Parfum B', null],
    ])
  })

  it('closes only the open marks of a line', () => {
    const settled = sale(4, { resolution: 'recounted' })
    expect(lateSaleRows(count([settled, sale(1)])).map((r) => r.closes)).toEqual([null, ['m1']])
  })

  it('words the status', () => {
    expect(lateSaleStatus(sale(1))).toBe('Perlu hitung ulang')
    expect(lateSaleStatus(sale(1, { resolution: 'recounted' }))).toBe('Sudah dihitung ulang')
    expect(lateSaleStatus(closed)).toBe('Ditutup: sudah dicek (Sari)')
  })

  it('is for admins and people who count stock', () => {
    expect(canCountStock({ role: 'admin' })).toBe(true)
    expect(canCountStock({ role: 'manager', permissions: ['manage_stock_count'] })).toBe(true)
    expect(canCountStock({ role: 'manager', permissions: ['manage_inventory'] })).toBe(false)
    expect(canCountStock(null)).toBe(false)
  })

  it('shows open marks with their actions', () => {
    const html = panel(count([sale(1), closed]))
    expect(html).toContain('Penjualan masuk terlambat (2)')
    expect(html).toContain('TRX-1')
    expect(html).toContain('Hitung ulang baris ini')
    expect(html).toContain('Tutup tanda')
  })

  it('does not call a transfer receipt a sale', () => {
    const receipt = sale(5, { orderNumber: 'TRF-1', transferId: 't1' })
    const only = panel(count([receipt]))
    expect(only).toContain('Masuk terlambat (1)')
    expect(only).toContain('Terima TRF-1')
    expect(only).toContain('tercatat dua kali')
    expect(only).not.toContain('Penjualan')
    expect(only).not.toContain('Terjual')
    const mixed = panel(count([receipt, sale(1)]))
    expect(mixed).toContain('Masuk terlambat (2)')
    expect(mixed).toContain('stoknya mungkin tidak tepat')
    expect(mixed).not.toContain('dua kali')
  })

  it.each([
    ['refund', 'Refund TRX-6'],
    ['void', 'Batal TRX-6'],
  ])('names a %s and says the stock may be booked twice', (kind, label) => {
    const html = panel(count([sale(6, { kind })]))
    expect(html).toContain('Masuk terlambat (1)')
    expect(html).toContain(label)
    expect(html).toContain('tercatat dua kali')
    expect(html).not.toContain('terpotong')
    expect(html).not.toContain('Penjualan')
    expect(html).not.toContain('Terjual')
  })

  it('names no direction when a sale and a return are mixed', () => {
    const html = panel(count([sale(6, { kind: 'refund' }), sale(1, { kind: 'sale' })]))
    expect(html).toContain('Masuk terlambat (2)')
    expect(html).toContain('stoknya mungkin tidak tepat')
    expect(html).not.toContain('dua kali')
    expect(html).toContain('>TRX-1<')
  })

  it('takes the advice from the open marks only', () => {
    const html = panel(count([sale(6, { kind: 'refund', resolvedAt: closed.resolvedAt, resolution: 'recounted' }), sale(1)]))
    expect(html).toContain('terpotong dua kali')
    expect(html).not.toContain('stoknya mungkin tidak tepat')
  })

  it.each([
    ['refund', sale(6, { kind: 'refund' })],
    ['void', sale(6, { kind: 'void' })],
    ['delivery', sale(6, { transferId: 't1' })],
  ])('does not call a %s a sale when its mark is closed', (_, other) => {
    const sales = [sale(1), other]
    expect(closeConsequence(sales, ['m1', 'm6'])).toMatch(/^2 catatan di baris ini/)
    expect(closeConsequence(sales, ['m1'])).toMatch(/^1 penjualan di baris ini/)
  })

  it('words a sale the same whether the server names its kind or not', () => {
    for (const s of [sale(1), sale(1, { kind: 'sale' })]) {
      const html = panel(count([s]))
      expect(html).toContain('Penjualan masuk terlambat (1)')
      expect(html).toContain('terpotong dua kali')
      expect(html).toContain('Terjual')
    }
  })

  it('shows closed marks without actions and nothing without marks', () => {
    const html = panel(count([closed]))
    expect(html).toContain('Ditutup: sudah dicek (Sari)')
    expect(html).not.toContain('<button')
    expect(panel(count())).toBe('')
  })
})
