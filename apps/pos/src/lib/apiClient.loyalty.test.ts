import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@mandalika/api'

const json = (data: unknown) =>
  new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } })

const api = () => createClient({ baseUrl: 'http://x', getToken: () => 'tok' })
const sent = () => {
  const [url, init] = vi.mocked(fetch).mock.calls[0]
  return { url: String(url), method: init?.method, body: JSON.parse(String(init?.body)) as unknown }
}

beforeEach(() => { vi.stubGlobal('fetch', vi.fn()) })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('loyalty online calls', () => {
  it('holdPoints sends every field and gives the answer', async () => {
    vi.mocked(fetch).mockResolvedValue(json({ held: false, reason: 'not_enough', available: 100 }))
    const input = { orderUuid: 'o1', customerId: 'c1', points: 200, redemptionRate: 100, releaseOrderUuid: 'o0' }
    await expect(api().holdPoints(input)).resolves.toEqual({ held: false, reason: 'not_enough', available: 100 })
    expect(sent()).toEqual({ url: 'http://x/api/v1/sync/point-holds', method: 'POST', body: input })
  })

  it('loyaltyPreview names the sale a correction replaces', async () => {
    vi.mocked(fetch).mockResolvedValue(json([]))
    await api().loyaltyPreview('c1', [], 50000, undefined, 'o0')
    expect(sent().body).toEqual({ customerId: 'c1', items: [], total: 50000, replacesOrderId: 'o0' })
  })

  it.each([
    ['holdPoints', () => api().holdPoints({ orderUuid: 'o1', points: 0 })],
    ['loyaltyPreview', () => api().loyaltyPreview('c1', [], 50000)],
  ])('%s gives up after 8 seconds', async (_name, call) => {
    vi.useFakeTimers()
    vi.mocked(fetch).mockImplementation((_u, init) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
    }))
    const result = expect(call()).rejects.toMatchObject({ kind: 'timeout' })
    await vi.advanceTimersByTimeAsync(8_000)
    await result
  })
})
