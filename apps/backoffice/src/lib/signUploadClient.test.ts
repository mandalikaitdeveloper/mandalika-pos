import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@mandalika/api'

describe('upload permit (real client)', () => {
  it('sends the folder and that it forwards the fields', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const api = createClient({ baseUrl: 'http://x', getToken: () => 't', getRefresh: () => 'r1', onUnauthorized: vi.fn() })
      await api.signUpload({ folder: 'mandalika-pos/settings', forwardsFields: true })
    } finally {
      vi.unstubAllGlobals()
    }
    const [url, init] = (fetchMock.mock.calls as unknown as [string, RequestInit][])[0]
    expect(`${init.method} ${new URL(url).pathname}`).toBe('POST /api/v1/uploads/sign')
    expect(JSON.parse(String(init.body))).toEqual({ folder: 'mandalika-pos/settings', forwardsFields: true })
  })
})
