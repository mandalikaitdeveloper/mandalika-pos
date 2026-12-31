import { describe, expect, it } from 'vitest'
import { pointTypeLabel, pointEntryType } from './pointTypes'

describe('the kind of a row in the points history', () => {
  it('calls the payment of a points debt by its name, not a refund', () => {
    expect(pointTypeLabel(pointEntryType({ type: 'refund', debtDelta: -50 }))).toBe('Pelunasan utang')
  })

  it('keeps refunds and the other kinds', () => {
    expect(pointTypeLabel(pointEntryType({ type: 'refund', debtDelta: 50 }))).toBe('Refund')
    expect(pointTypeLabel(pointEntryType({ type: 'refund' }))).toBe('Refund')
    expect(pointTypeLabel(pointEntryType({ type: 'redeem', debtDelta: 50 }))).toBe('Penukaran')
    expect(pointTypeLabel(pointEntryType({ type: 'adjust', debtDelta: -50 }))).toBe('Penyesuaian')
  })
})
