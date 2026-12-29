import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocalReceipt } from '@mandalika/sync'
import { createToastController } from '../components/ui/toastController'
import { checkLastSale, lastSaleNoticeText, lastSaleShownKey, sayLastSale } from './lastSaleNotice'

const NOW = new Date(2026, 9, 12, 23, 0).getTime()
const at = (hour: number, minute: number) => new Date(2026, 9, 12, hour, minute).toISOString()
const receipt = (uuid: string, capturedAt: string, extra: Partial<LocalReceipt> = {}) =>
  ({ orderUuid: uuid, orderNumber: `BOT-AA${uuid}`, capturedAt, quotedTotal: 150000, state: 'queued', ...extra }) as LocalReceipt

describe('checkLastSale', () => {
  it('tells about the newest sale when its success view was never shown, and only once', () => {
    const list = [receipt('0008', at(22, 42)), receipt('0007', at(22, 30))]
    expect(checkLastSale(list, '0007', NOW)).toEqual({ kind: 'notice', receipt: list[0] })
    expect(checkLastSale(list, '0008', NOW)).toEqual({ kind: 'none' })
  })

  it('only notes the newest sale at the first start after the update', () => {
    expect(checkLastSale([receipt('0007', at(22, 30))], null, NOW)).toEqual({ kind: 'baseline', uuid: '0007' })
    expect(checkLastSale([], null, NOW)).toEqual({ kind: 'baseline', uuid: '' })
  })

  it('tells about the first sale of a new tablet', () => {
    expect(checkLastSale([receipt('0001', at(10, 0))], '', NOW).kind).toBe('notice')
    expect(checkLastSale([], '', NOW)).toEqual({ kind: 'none' })
  })

  it('skips a receipt dated after now: a wrong clock must not repeat the notice', () => {
    const list = [receipt('future', at(23, 30)), receipt('0007', at(22, 30))]
    expect(checkLastSale(list, '0007', NOW)).toEqual({ kind: 'none' })
  })

  it('goes by the receipt number when the clock was corrected between two sales', () => {
    // 0008 was captured on a clock that ran fast, 0009 after it was set right.
    const list = [receipt('0008', at(22, 30)), receipt('0009', at(22, 12))]
    expect(checkLastSale(list, '0008', NOW)).toEqual({ kind: 'notice', receipt: list[1] })
    expect(checkLastSale(list, '0009', NOW)).toEqual({ kind: 'none' })
    expect(checkLastSale(list, null, NOW)).toEqual({ kind: 'baseline', uuid: '0009' })
  })

  it('counts a parked, a sent and a replacement sale', () => {
    for (const extra of [{ state: 'parked' as const }, { state: 'synced' as const }, { replacesOrderNumber: 'BOT-AA0001' }]) {
      expect(checkLastSale([receipt('0009', at(22, 0), extra)], '0008', NOW).kind).toBe('notice')
    }
  })
})

describe('sayLastSale', () => {
  afterEach(() => vi.useRealTimers())
  const list = [receipt('0008', at(22, 42)), receipt('0007', at(22, 30))]
  const store = (initial: Record<string, string> = {}) => {
    const map = new Map(Object.entries(initial))
    return { get: (k: string) => map.get(k) ?? null, set: (k: string, v: string) => void map.set(k, v) }
  }
  const key = lastSaleShownKey('out1')

  it('keeps the notice on screen while products are tapped', () => {
    vi.useFakeTimers()
    const toasts = createToastController()
    const kv = store({ [key]: '0007' })
    sayLastSale(kv, 'out1', list, toasts.show, NOW)
    expect(toasts.show('Ditambahkan Aqua', { duration: 1600 })).toBeNull()
    vi.advanceTimersByTime(7999)
    expect(toasts.getState()?.message).toContain('BOT-AA0008')
    vi.advanceTimersByTime(1)
    expect(toasts.getState()).toBeNull()
    expect(kv.get(key)).toBe('0008')
    // The next start says nothing.
    sayLastSale(kv, 'out1', list, toasts.show, NOW)
    expect(toasts.getState()).toBeNull()
  })

  it('notes the newest sale at the first start, so a later one is told', () => {
    const show = vi.fn(() => 1)
    const kv = store()
    sayLastSale(kv, 'out1', list.slice(1), show, NOW)
    expect(show).not.toHaveBeenCalled()
    expect(kv.get(key)).toBe('0007')
    sayLastSale(kv, 'out1', list, show, NOW)
    expect(show).toHaveBeenCalledTimes(1)
  })

  it('keeps the marker back when a warning was on screen', () => {
    vi.useFakeTimers()
    const toasts = createToastController()
    toasts.show('Stok habis', { tone: 'warn' })
    const kv = store({ [key]: '0007' })
    sayLastSale(kv, 'out1', list, toasts.show, NOW)
    expect(kv.get(key)).toBe('0007')
  })
})

describe('lastSaleNoticeText', () => {
  it('names the number, the total and the time', () => {
    expect(lastSaleNoticeText(receipt('0008', at(22, 42)), NOW).replace(/\u00a0/g, ' '))
      .toBe('Penjualan terakhir sudah tersimpan: BOT-AA0008 · Rp 150.000 · 22:42')
  })

  it('leaves the total out when the sale has none stored', () => {
    expect(lastSaleNoticeText(receipt('0008', at(22, 42), { quotedTotal: null }), NOW))
      .toBe('Penjualan terakhir sudah tersimpan: BOT-AA0008 · 22:42')
  })
})
