import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@mandalika/api'

describe('changeOwnPassword (real client)', () => {
  const input = { currentPassword: 'old-pass-1', newPassword: 'new-pass-2', refresh: 'r1' }
  const answer = (status: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

  async function withFetch(responses: Response[], run: (api: ReturnType<typeof createClient>, onUnauthorized: () => void) => Promise<void>) {
    const fetchMock = vi.fn()
    for (const r of responses) fetchMock.mockResolvedValueOnce(r)
    vi.stubGlobal('fetch', fetchMock)
    const onUnauthorized = vi.fn()
    try {
      await run(createClient({ baseUrl: 'http://x', getToken: () => 't', getRefresh: () => 'r1', onUnauthorized }), onUnauthorized)
    } finally {
      vi.unstubAllGlobals()
    }
    return fetchMock
  }

  const paths = (fetchMock: ReturnType<typeof vi.fn>) => fetchMock.mock.calls.map((c) => new URL(String(c[0])).pathname)

  it('refreshes an expired access token and sends the same body again', async () => {
    const fetchMock = await withFetch(
      [answer(401, { error: 'expired' }), answer(200, { data: { access: 'a2', refresh: 'r2' } }), answer(204)],
      async (api, onUnauthorized) => {
        await api.changeOwnPassword(input)
        expect(onUnauthorized).not.toHaveBeenCalled()
      },
    )
    expect(paths(fetchMock)).toEqual(['/api/v1/account/password', '/api/v1/auth/refresh', '/api/v1/account/password'])
    expect(JSON.parse(String((fetchMock.mock.calls[2][1] as RequestInit).body))).toEqual(input)
  })

  it('a wrong old password is one request and does not sign out', async () => {
    const fetchMock = await withFetch([answer(422, { error: 'current password is wrong' })], async (api, onUnauthorized) => {
      await expect(api.changeOwnPassword(input)).rejects.toMatchObject({ status: 422 })
      expect(onUnauthorized).not.toHaveBeenCalled()
    })
    expect(paths(fetchMock)).toEqual(['/api/v1/account/password'])
  })
})
