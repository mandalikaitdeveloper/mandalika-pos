import { describe, expect, it } from 'vitest'
import { CASH_NO_SHIFT, cashEntryRefusal } from './cashEntry'

const ok = { hasShift: true, amount: 50_000, description: 'Beli plastik' }

describe('cashEntryRefusal: what stops a cash entry before it is saved', () => {
  it('lets a valid entry through, the smallest and the largest amount included', () => {
    expect(cashEntryRefusal(ok)).toBeNull()
    expect(cashEntryRefusal({ ...ok, amount: 1 })).toBeNull()
    expect(cashEntryRefusal({ ...ok, amount: 999_999_999_999 })).toBeNull()
  })

  it('refuses without an open shift, before anything else is checked', () => {
    expect(cashEntryRefusal({ hasShift: false, amount: NaN, description: '' })).toBe(CASH_NO_SHIFT)
    expect(cashEntryRefusal({ ...ok, hasShift: false })).toBe(CASH_NO_SHIFT)
  })

  it.each([0, 0.5, -1, NaN, Infinity, 1_000_000_000_000])('refuses the amount %s', (amount) => {
    expect(cashEntryRefusal({ ...ok, amount })).toBe('Masukkan jumlah yang valid')
  })

  it('refuses a blank description', () => {
    expect(cashEntryRefusal({ ...ok, description: '   ' })).toBe('Deskripsi wajib diisi')
  })
})
