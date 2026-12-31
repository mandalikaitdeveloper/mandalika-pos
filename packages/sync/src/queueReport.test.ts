import { describe, expect, it } from 'vitest'
import { queueReport } from './queueReport'

const NOW = Date.parse('2026-10-19T08:00:00Z')
const at = (secondsAgo: number) => ({ clientCreatedAt: new Date(NOW - secondsAgo * 1000).toISOString() })

describe('queueReport', () => {
  it('an empty queue has no age', () => {
    expect(queueReport([], NOW)).toEqual({ count: 0, oldestAgeSec: 0 })
  })

  it('the age is that of the oldest item, in whole seconds', () => {
    expect(queueReport([at(5), at(3600.9), at(60)], NOW)).toEqual({ count: 3, oldestAgeSec: 3600 })
  })

  it('a time in the future counts as no age', () => {
    expect(queueReport([at(-7200)], NOW)).toEqual({ count: 1, oldestAgeSec: 0 })
  })

  it('an unreadable time counts but gives no age', () => {
    expect(queueReport([{ clientCreatedAt: '' }, at(30)], NOW)).toEqual({ count: 2, oldestAgeSec: 30 })
    expect(queueReport([{ clientCreatedAt: 'kemarin' }], NOW)).toEqual({ count: 1, oldestAgeSec: 0 })
  })

  it('stays inside what the server accepts', () => {
    expect(queueReport([at(31_622_400)], NOW).oldestAgeSec).toBe(31_622_400)
    expect(queueReport([at(31_622_401)], NOW).oldestAgeSec).toBe(31_622_400)
    expect(queueReport(Array.from({ length: 100_001 }, () => at(1)), NOW).count).toBe(100_000)
  })
})
