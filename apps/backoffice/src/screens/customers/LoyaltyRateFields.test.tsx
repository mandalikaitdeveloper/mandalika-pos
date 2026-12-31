import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { LoyaltyRateFields } from './LoyaltyRateFields'

const fields = (redemptionRate: number, storedRate = redemptionRate) => renderToStaticMarkup(
  <LoyaltyRateFields pointsPerThousand={1} redemptionRate={redemptionRate} storedRate={storedRate} onChange={() => {}} />,
).replace(/\u00a0/g, ' ')

describe('the loyalty rate fields', () => {
  it('name the point value in rupiah, with its limits and an example', () => {
    const html = fields(100)
    expect(html).toContain('>Nilai 1 poin (Rp)</label>')
    expect(html).not.toContain('Poin untuk Rp 1.000 diskon')
    expect(html).toContain('Rp 1 sampai Rp 100.000 per poin. Contoh: 100 poin = potongan Rp 10.000.')
    expect(html).toContain('min="1"')
  })

  it('say that the stored value is below the limit', () => {
    expect(fields(0.5)).toContain('Nilai tersimpan Rp 0,5 di bawah batas. Isi Rp 1 sampai Rp 100.000.')
  })

  it('refuse a typed value outside the limits and show no example for it', () => {
    const low = fields(0.5, 100)
    expect(low).toContain('Paling sedikit Rp 1.')
    expect(low).not.toContain('Nilai tersimpan')
    expect(low).not.toContain('Contoh:')
    expect(fields(100001, 100)).toContain('Paling banyak Rp 100.000.')
  })
})
