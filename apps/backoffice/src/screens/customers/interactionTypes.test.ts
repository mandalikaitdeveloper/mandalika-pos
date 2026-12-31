import { afterEach, describe, expect, it, vi } from 'vitest'
import { daysUntilRecurrence } from './interactionTypes'

describe('daysUntilRecurrence', () => {
  afterEach(() => vi.useRealTimers())

  // The server's rule: 29 February returns on 1 March in a year without one.
  it('counts a 29 February date as today on 1 March of a year without one', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2027, 2, 1, 12))
    expect(daysUntilRecurrence('1996-02-29')).toBe(0)
  })
})
