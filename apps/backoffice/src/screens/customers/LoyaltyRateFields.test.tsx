import { describe, expect, it, vi } from 'vitest'
import type { ChangeEvent, ReactElement } from 'react'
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

  it('hand each typed number to its own setting, and an emptied field as empty', () => {
    const onChange = vi.fn()
    type Field = ReactElement<{ label: string; onChange: (e: ChangeEvent<HTMLInputElement>) => void }>
    const [points, value] = (LoyaltyRateFields({ pointsPerThousand: 1, redemptionRate: 100, storedRate: 100, onChange })
      .props as { children: Field[] }).children
    const type = (field: Field, text: string) => field.props.onChange({ target: { value: text } } as ChangeEvent<HTMLInputElement>)

    expect(points.props.label).toBe('Poin per Rp 1.000 belanja')
    type(points, '0.5')
    type(value, '200')
    type(points, '')
    type(value, '')

    expect(onChange.mock.calls).toEqual([
      [{ pointsPerThousand: 0.5 }], [{ redemptionRate: 200 }], [{ pointsPerThousand: NaN }], [{ redemptionRate: NaN }],
    ])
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
