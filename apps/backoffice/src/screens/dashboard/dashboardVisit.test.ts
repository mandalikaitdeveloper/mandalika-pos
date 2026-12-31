import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('a visit of Ringkasan', () => {
  it('forgets the kept 30-day answer before its first poll', () => {
    const screen = readFileSync(new URL('../Dashboard.tsx', import.meta.url), 'utf8')
    const forget = screen.indexOf('useEffect(() => forgetLast30Days(), [])')
    expect(forget).toBeGreaterThan(-1)
    expect(forget).toBeLessThan(screen.indexOf('usePolledQuery<DashboardData>'))
  })
})
