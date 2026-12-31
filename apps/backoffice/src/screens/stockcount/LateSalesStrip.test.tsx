import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LateSalesStrip } from './LateSalesStrip'

const render = (count: number | null, known: boolean, lateOnly: boolean) =>
  renderToStaticMarkup(<LateSalesStrip count={count} known={known} lateOnly={lateOnly} onToggle={() => {}} />)
const NONE_LEFT = 'Tidak ada lagi baris opname'

describe('LateSalesStrip', () => {
  it('names the number of lines', () => {
    expect(render(3, true, false)).toContain('3 baris opname perlu dihitung ulang.')
  })
  it('says none is left only after an answer of zero', () => {
    expect(render(0, true, true)).toContain(NONE_LEFT)
    expect(render(0, true, false)).toBe('')
  })
  it('says nothing about the number while it loads, and keeps the way back', () => {
    const html = render(0, false, true)
    expect(html).not.toContain(NONE_LEFT)
    expect(html).toContain('Tampilkan semua')
  })
  it('says the number is unknown after a failure, with the button', () => {
    for (const lateOnly of [false, true]) {
      const html = render(null, false, lateOnly)
      expect(html).toContain('Jumlah baris yang perlu dihitung ulang belum diketahui.')
      expect(html).not.toContain(NONE_LEFT)
      expect(html).toContain(lateOnly ? 'Tampilkan semua' : 'Tampilkan')
    }
  })
})
