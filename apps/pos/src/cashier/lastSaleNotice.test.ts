import { describe, expect, it } from 'vitest'
import type { LocalReceipt } from '@mandalika/sync'
import { checkLastSale, lastSaleNoticeText } from './lastSaleNotice'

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

  it('counts a parked, a sent and a replacement sale', () => {
    for (const extra of [{ state: 'parked' as const }, { state: 'synced' as const }, { replacesOrderNumber: 'BOT-AA0001' }]) {
      expect(checkLastSale([receipt('0009', at(22, 0), extra)], '0008', NOW).kind).toBe('notice')
    }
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
