import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@mandalika/api'

describe('points correction, raw material receipt and new transfer (real client)', () => {
  const ok = (data: unknown, status = 200) => new Response(JSON.stringify({ data }), { status, headers: { 'Content-Type': 'application/json' } })

  async function sent(answer: Response, call: (api: ReturnType<typeof createClient>) => Promise<unknown>) {
    const fetchMock = vi.fn().mockResolvedValue(answer)
    vi.stubGlobal('fetch', fetchMock)
    try {
      await call(createClient({ baseUrl: 'http://x', getToken: () => 't' }))
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
      const { pathname, search } = new URL(String(url))
      return {
        method: init.method,
        path: pathname + search,
        body: JSON.parse(String(init.body)) as unknown,
        key: (init.headers as Record<string, string>)['Idempotency-Key'],
      }
    } finally {
      vi.unstubAllGlobals()
    }
  }

  it('adjustPoints sends the Idempotency-Key header', async () => {
    const request = await sent(ok({ balanceAfter: 15 }), (api) => api.adjustPoints('c1', { points: 5, reason: 'koreksi' }, 'key-1'))
    expect(request).toEqual({
      method: 'POST', path: '/api/v1/customers/c1/points/adjust', body: { points: 5, reason: 'koreksi' }, key: 'key-1',
    })
  })

  it('createIngredientLocationGoodsReceipt sends the Idempotency-Key header', async () => {
    const input = { items: [{ ingredientId: 'i1', qty: 2, unitCost: null }] }
    const request = await sent(ok({ id: 'r1' }, 201), (api) =>
      api.createIngredientLocationGoodsReceipt({ kind: 'warehouse', id: 'w1' }, input, 'key-2'))
    expect(request).toEqual({
      method: 'POST', path: '/api/v1/inventory/ingredient-goods-receipt?kind=warehouse&id=w1', body: input, key: 'key-2',
    })
  })

  it('createTransfer sends the Idempotency-Key header', async () => {
    const input = { source: { kind: 'warehouse' as const, id: 'w1' }, dest: { kind: 'outlet' as const, id: 'o1' }, note: null, items: [{ productId: 'p1', variantSize: '30ml', qty: 2 }] }
    const request = await sent(ok({ id: 't1' }, 201), (api) => api.createTransfer(input, 'key-3'))
    expect(request).toEqual({ method: 'POST', path: '/api/v1/transfers', body: input, key: 'key-3' })
  })
})
