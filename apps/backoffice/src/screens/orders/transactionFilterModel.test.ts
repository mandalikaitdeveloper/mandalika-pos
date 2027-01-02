import { expect, it } from 'vitest'
import { transactionPeriods, customPeriodLabel } from './transactionFilterModel'

it('offers inclusive calendar periods across a year boundary and a leap day', () => {
  const periods = transactionPeriods('2027-01-02')
  expect(periods.find(p => p.id === 'week')).toMatchObject({ from: '2026-12-27', to: '2027-01-02' })
  expect(periods.find(p => p.id === 'last')).toMatchObject({ from: '2026-12-01', to: '2026-12-31' })
  expect(transactionPeriods('2024-03-01').find(p => p.id === 'yesterday')).toMatchObject({ from: '2024-02-29', to: '2024-02-29' })
  expect(periods.find(p => p.id === 'all')).toMatchObject({ from: '', to: '' })
})

it('keeps one-sided periods from shared links legible', () => {
  expect(customPeriodLabel({ dateFrom: '2027-01-02', dateTo: '', semua: false })).toBe('Sejak 2 Januari 2027')
  expect(customPeriodLabel({ dateTo: '2027-01-02', dateFrom: '', semua: false })).toBe('Sampai 2 Januari 2027')
})
