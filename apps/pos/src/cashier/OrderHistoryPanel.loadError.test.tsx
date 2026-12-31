import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@mandalika/api'
import { OrderHistoryPanel } from './OrderHistoryPanel'
import { mount, press, textOf } from '../lib/hookHarness'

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
})
