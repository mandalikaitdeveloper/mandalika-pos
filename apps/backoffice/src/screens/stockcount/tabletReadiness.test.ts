import { describe, expect, it } from 'vitest'
import { ApiError, type CountReadiness } from '@mandalika/api'
import { READINESS_FAILED, READINESS_REMINDER, WAITING_CHECK_FAILED, readinessLines, warehouseFailedLines, warehouseReadinessLines } from './tabletReadiness'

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

const WAITING = '1 transfer menunggu persetujuan. Barangnya sudah di rak, tetapi belum masuk stok.'

describe('receipts that wait for approval', () => {
  it('are named before an outlet count, ahead of the reminder', () => {
    expect(readinessLines(ready({ waitingReceipts: 1 }))).toEqual([WAITING, READINESS_REMINDER])
    expect(readinessLines(ready({ waitingReceipts: 0 }))).toEqual([READINESS_REMINDER])
  })
  it('are the only thing a warehouse count is warned of', () => {
    const outletAnswer = ready({ tablets: [tablet('T1', true)], waitingReviewSales: 3 })
    expect(warehouseReadinessLines({ ...outletAnswer, waitingReceipts: 1 })).toEqual([WAITING])
    // A server without the field answers for the active outlet: nothing of it concerns a warehouse.
    expect(warehouseReadinessLines(outletAnswer)).toEqual([])
    expect(warehouseReadinessLines(null)).toEqual([])
  })
  it('say when they could not be checked for a warehouse', () => {
    expect(warehouseFailedLines(new ApiError(500, 'x'))).toEqual([WAITING_CHECK_FAILED])
    // A server without the warehouse question refuses it when no outlet is active.
    expect(warehouseFailedLines(new ApiError(400, 'tidak ada outlet aktif'))).toEqual([])
  })
})
