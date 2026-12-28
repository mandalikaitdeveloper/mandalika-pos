import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@mandalika/api'

describe('receiveTransfer (real client)', () => {
  it('reports whether the count waits for approval', async () => {
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
    const fetchMock = vi.fn().mockResolvedValueOnce(answer({ waitingApproval: true })).mockResolvedValueOnce(answer({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const api = createClient({ baseUrl: 'http://x', getToken: () => 't' })
      expect(await api.receiveTransfer('t1', { items: [] })).toEqual({ waitingApproval: true })
      expect(await api.receiveTransfer('t1', { items: [] })).toEqual({ waitingApproval: false })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
