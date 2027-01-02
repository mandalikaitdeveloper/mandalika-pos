import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { rankingView } from './rankingView'
import { ProductRanking } from './ProductRanking'

const make = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ name: `${prefix}${i + 1}`, qty: 100 - i }))
const top = make('T', 10)
const bottom = make('B', 10)

describe('rankingView', () => {
  it('shows the first four rows and offers all ten', () => {
    const v = rankingView(top, bottom, 'top')
    expect(v.rows.map((r) => r.name)).toEqual(['T1', 'T2', 'T3', 'T4'])
    expect(v.detailLabel).toBe('Lihat 10 produk')
  })
  it('returns all rows for the detail dialog', () => {
    const v = rankingView(top, bottom, 'top')
    expect(v.all).toHaveLength(10)
    expect(v.rows).toHaveLength(4)
  })
  it('switches to the bottom list and uses its rows for detail', () => {
    const v = rankingView(top, bottom, 'bottom')
    expect(v.rows[0].name).toBe('B1')
    expect(v.all).toHaveLength(10)
  })
  it('has no button at four rows or fewer', () => {
    expect(rankingView(make('T', 4), bottom, 'top')).toMatchObject({ rows: make('T', 4), detailLabel: null })
    expect(rankingView(make('T', 2), bottom, 'top').detailLabel).toBeNull()
  })
})

describe('ProductRanking', () => {
  it('opens on Terlaris with four rows, a labelled select and detail dialog trigger', () => {
    const html = renderToStaticMarkup(<ProductRanking top={top} bottom={bottom} />)
    expect(html).toContain('Peringkat produk')
    expect(html).toContain('aria-label="Urutan peringkat"')
    expect(html).toContain('Terlaris')
    expect(html).toContain('Terbawah')
    expect(html).toContain('T4')
    expect(html).not.toContain('T5')
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain('Lihat 10 produk')
  })
  it('keeps the empty text and shows no button without sales', () => {
    const html = renderToStaticMarkup(<ProductRanking top={[]} bottom={[]} />)
    expect(html).toContain('Belum ada penjualan')
    expect(html).not.toContain('aria-haspopup')
  })
})
