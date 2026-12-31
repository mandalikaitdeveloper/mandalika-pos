import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@mandalika/api'

describe('getUser (real client)', () => {
  it('reads one user by id', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(JSON.stringify({ data: { id: 'u1', displayName: 'Ani' } }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      const api = createClient({ baseUrl: 'http://x', getToken: () => 't', getRefresh: () => 'r1', onUnauthorized: vi.fn() })
      await expect(api.getUser('u1')).resolves.toMatchObject({ id: 'u1', displayName: 'Ani' })
    } finally {
      vi.unstubAllGlobals()
    }
    expect(new URL(String(fetchMock.mock.calls[0][0])).pathname).toBe('/api/v1/users/u1')
    expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe('GET')
  })
})
