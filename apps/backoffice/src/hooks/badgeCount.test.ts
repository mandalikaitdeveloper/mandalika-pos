import { describe, expect, it } from 'vitest'
import { badgeCount } from './badgeCount'

describe('badgeCount', () => {
  it('is unknown (null) after a failure with nothing loaded', () => {
    expect(badgeCount({ data: undefined, error: 'x' }, 0)).toBeNull()
  })
  it('keeps the number loaded earlier when a refresh fails', () => {
    expect(badgeCount({ data: 4, error: 'x' }, 0)).toBe(4)
    expect(badgeCount({ data: 0, error: 'x' }, 9)).toBe(0)
  })
  it('is zero while the first load runs', () => {
    expect(badgeCount({ data: undefined, error: null }, 0)).toBe(0)
  })
})
