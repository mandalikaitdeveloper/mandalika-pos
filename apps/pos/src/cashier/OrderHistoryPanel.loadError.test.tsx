import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@mandalika/api'
import { OrderHistoryPanel } from './OrderHistoryPanel'
import { elements, mount, press, textOf } from '../lib/hookHarness'

const fake = vi.hoisted(() => {
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } },
    configurable: true,
  })
  return { storage, request: vi.fn() }
})
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('../lib/hookHarness')).hooks }))
vi.mock('../api', () => ({ api: { request: fake.request, getOrder: vi.fn() }, authStore: { outletId: 'out' } }))

const props = {
  isOpen: true, onClose: vi.fn(), onRefund: vi.fn(), onReprint: vi.fn(), canReprint: true, canRefund: true, hasOpenShift: true,
  queuedRefundOrderIds: new Set<string>(), timezone: 'Asia/Jakarta',
}

/** Opens the panel and lets the delayed first load finish. */
async function open() {
  const render = mount(() => OrderHistoryPanel(props))
  await vi.advanceTimersByTimeAsync(300)
  return render
}

beforeEach(() => { vi.useFakeTimers(); fake.storage.clear(); fake.request.mockReset() })
afterEach(() => { vi.useRealTimers() })

describe('Riwayat when the list cannot be loaded', () => {
  it('says why in Indonesian, offers to try again and does not call the day empty', async () => {
    fake.request.mockRejectedValueOnce(new ApiError(500, 'internal error'))
    const render = await open()
    const text = textOf(render())
    expect(text).toContain('Terjadi gangguan di server.')
    expect(text).toContain('Coba lagi')
    expect(text).not.toContain('Tidak ada transaksi')

    fake.request.mockResolvedValueOnce({ data: [], meta: { total: 0 } })
    press(render(), 'Coba lagi')
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.request).toHaveBeenCalledTimes(2)
    expect(textOf(render())).toContain('Tidak ada transaksi')
    expect(textOf(render())).not.toContain('gangguan')
  })

  it('says that an empty stored copy is only what was saved last', async () => {
    fake.request.mockResolvedValueOnce({ data: [], meta: { total: 0 } })
    await open()
    fake.request.mockRejectedValueOnce(new ApiError(0, 'Failed to fetch', 'network'))
    const render = await open()
    expect(textOf(render())).toContain('Tidak ada transaksi di data terakhir yang tersimpan.')
  })

  const sale = (orderNumber: string) => ({
    id: orderNumber, orderNumber, status: 'completed', total: 1000, subtotal: 1000, discountAmount: 0, taxAmount: 0,
    items: [], createdAt: '2026-12-28T01:00:00Z', paymentMethod: 'cash',
  })
  const answer = (...numbers: string[]) => ({ data: numbers.map(sale), meta: { total: numbers.length } })
  const down = new ApiError(500, 'internal error')

  async function typeSearch(render: () => unknown, term: string) {
    const box = elements(render()).find((e) => e.props.id === 'history-search')!
    ;(box.props.onChange as (e: unknown) => void)({ target: { value: term } })
    render()
    await vi.advanceTimersByTimeAsync(300)
  }

  it('shows the cause and a button above the stored copy, without saying offline', async () => {
    fake.request.mockResolvedValueOnce(answer('DAY-1'))
    await open()
    fake.request.mockRejectedValueOnce(down)
    const render = await open()
    const text = textOf(render())
    expect(text).toContain('DAY-1')
    expect(text).toContain('Terjadi gangguan di server. Menampilkan data terakhir tersinkron.')
    expect(text).toContain('Coba lagi')
    expect(text).not.toContain('Offline')

    // Still said while the retry is waiting: the rows are the stored ones until an answer arrives.
    fake.request.mockReturnValueOnce(new Promise(() => {}))
    press(render(), 'Muat')
    expect(textOf(render())).toContain('Terjadi gangguan di server.')
    expect(textOf(render())).not.toContain('Offline')
  })

  it.each(['network', 'timeout'] as const)('says offline, with a button, when there was no answer (%s)', async (kind) => {
    fake.request.mockResolvedValueOnce(answer('DAY-1'))
    await open()
    fake.request.mockRejectedValueOnce(new ApiError(0, 'Failed to fetch', kind))
    const render = await open()
    expect(textOf(render())).toContain('Offline \u2014 menampilkan data terakhir tersinkron')
    fake.request.mockResolvedValueOnce(answer('DAY-2'))
    press(render(), 'Coba lagi')
    await vi.advanceTimersByTimeAsync(0)
    expect(textOf(render())).toContain('DAY-2')
    expect(textOf(render())).not.toContain('Offline')
  })

  it('never lists the stored day under a search that failed', async () => {
    fake.request.mockResolvedValueOnce(answer('DAY-1'))
    const render = await open()
    fake.request.mockRejectedValueOnce(down)
    await typeSearch(render, 'FOUND-9')
    const text = textOf(render())
    expect(text).not.toContain('DAY-1')
    expect(text).toContain('Terjadi gangguan di server.')
    expect(text).toContain('Coba lagi')
    expect(text).not.toContain('Tidak ada transaksi')
    expect(text).not.toContain('transaksi \u00b7 hal')
  })

  it('keeps what a search found when loading the same search again fails', async () => {
    fake.request.mockResolvedValueOnce(answer('DAY-1'))
    const render = await open()
    fake.request.mockResolvedValueOnce(answer('FOUND-9'))
    await typeSearch(render, 'FOUND-9')
    fake.request.mockRejectedValueOnce(down)
    press(render(), 'Muat')
    await vi.advanceTimersByTimeAsync(0)
    const text = textOf(render())
    expect(text).toContain('#FOUND-9')
    expect(text).not.toContain('DAY-1')
    expect(text).toContain('Terjadi gangguan di server.')
    expect(text).toContain('1 transaksi \u00b7 hal 1/1')
  })

  it('counts nothing while a retry is waiting', async () => {
    fake.request.mockRejectedValueOnce(down)
    const render = await open()
    fake.request.mockReturnValueOnce(new Promise(() => {}))
    press(render(), 'Coba lagi')
    expect(textOf(render())).not.toContain('transaksi \u00b7 hal')
  })
})
