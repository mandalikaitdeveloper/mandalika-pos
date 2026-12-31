// The lists that download every page or a whole stock table must not do so every 12 seconds.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FULL_LIST_POLL_MS } from './fullListPoll'

const source = (file: string) => readFileSync(new URL(`../screens/${file}`, import.meta.url), 'utf8')

describe('full list refresh', () => {
  it('is once a minute', () => {
    expect(FULL_LIST_POLL_MS).toBe(60_000)
  })

  it.each([
    'reports/ShiftsTab.tsx',
    'reports/ShiftlessCashPanel.tsx',
    'Users.tsx',
    'inventory/OverviewMatrix.tsx',
    'ingredients/IngredientOverviewMatrix.tsx',
    'customers/CustomerDetail.tsx',
  ])('%s uses it', (file) => {
    expect(source(file)).toMatch(/FULL_LIST_POLL_MS,?\s*\)/)
  })

  it.each(['reports/SalesPerformanceTab.tsx', 'reports/BundleReportTab.tsx'])('%s refreshes every five minutes', (file) => {
    expect(source(file)).toMatch(/300000,?\s*\)/)
  })

  it('a customer loads one page of purchases, not all of them', () => {
    const detail = source('customers/CustomerDetail.tsx')
    expect(detail).not.toContain('fetchAllPages')
    expect(detail).toContain('api.listOrders({ customerId, page: oPage, limit: ORDERS_PER_PAGE })')
  })

  it('asks again when a user form opens, so the lost-access question compares with a fresh row', () => {
    expect(source('Users.tsx')).toMatch(/void uq\.refetch\(\)\s*\n\s*dispatch\(\{ type: 'OPEN_EDIT'/)
  })

  it.each(['inventory/OverviewMatrix.tsx', 'ingredients/IngredientOverviewMatrix.tsx'])('%s asks again when a location is closed', (file) => {
    expect(source(file)).toContain('if (wasOpen.current && !picked) void q.refetch()')
  })
})
