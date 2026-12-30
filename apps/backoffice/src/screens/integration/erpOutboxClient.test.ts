import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@mandalika/api'

describe('listErpOutbox (real client)', () => {
  it('passes on the state of the waiting documents, and leaves it out when the server sends none', async () => {
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const waiting = { oldestAt: '2026-12-30T10:00:00Z', overdue: true, keyRefused: false, lateCount: 2, relay: 'on' }
    const list = { data: [], meta: { total: 0, page: 1, limit: 20 }, counts: {} }
    const fetchMock = vi.fn().mockResolvedValueOnce(answer({ ...list, waiting })).mockResolvedValueOnce(answer(list))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const api = createClient({ baseUrl: 'http://x', getToken: () => 't' })
      expect((await api.listErpOutbox()).waiting).toEqual(waiting)
      expect((await api.listErpOutbox()).waiting).toBeUndefined()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
