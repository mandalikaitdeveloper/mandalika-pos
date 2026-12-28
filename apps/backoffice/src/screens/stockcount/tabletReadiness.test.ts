import { describe, expect, it } from 'vitest'
import type { CountReadiness } from '@mandalika/api'
import { READINESS_FAILED, READINESS_REMINDER, readinessLines } from './tabletReadiness'

const seen = new Date(2026, 4, 10, 8, 5).toISOString()
const tablet = (code: string, quiet: boolean) => ({ code, lastSeenAt: seen, quiet })
const ready = (over: Partial<CountReadiness> = {}): CountReadiness => ({ tablets: [], waitingReviewSales: 0, ...over })

describe('readinessLines', () => {
  it('always reminds that the server cannot see a tablet queue', () => {
    expect(readinessLines(ready({ tablets: [tablet('T1', false)] }))).toEqual([READINESS_REMINDER])
  })
  it('names the quiet tablets with their last contact', () => {
    const lines = readinessLines(ready({ tablets: [tablet('T1', true), tablet('T2', false), tablet('T3', true)] }))
    expect(lines).toEqual([
      '2 tablet belum terhubung lebih dari 15 menit (T1 terakhir 10 Mei 08.05, T3 terakhir 10 Mei 08.05) dan mungkin masih menyimpan penjualan.',
      READINESS_REMINDER,
    ])
  })
  it('counts the sales waiting in the sync review', () => {
    expect(readinessLines(ready({ waitingReviewSales: 3 }))[0]).toBe('3 penjualan masih menunggu di Tinjauan Sinkron.')
  })
  it('says the status is not loaded for a failed or unexpected answer', () => {
    expect(readinessLines(null)).toEqual([READINESS_FAILED])
    expect(readinessLines([] as unknown as CountReadiness)).toEqual([READINESS_FAILED])
  })
})
