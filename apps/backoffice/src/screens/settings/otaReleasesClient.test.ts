import { describe, expect, it, vi } from 'vitest'
import { createClient } from '@mandalika/api'

describe('tablet update releases (real client)', () => {
  it('sends each call to its own method and path', async () => {
    const list = { bucket: null, pilotOutletId: null, pilotOutletName: null, releases: [] }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: list }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const api = createClient({ baseUrl: 'http://x', getToken: () => 't', getRefresh: () => 'r1', onUnauthorized: vi.fn() })
      await expect(api.listOtaReleases()).resolves.toEqual(list)
      await api.openOtaRelease('r1')
      await api.withdrawOtaRelease('r2')
      await api.setOtaPilotOutlet('o1')
    } finally {
      vi.unstubAllGlobals()
    }
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][]
    expect(calls.map(([url, init]) => `${init.method} ${new URL(url).pathname}`)).toEqual([
      'GET /api/v1/ota/releases',
      'POST /api/v1/ota/releases/r1/open',
      'POST /api/v1/ota/releases/r2/withdraw',
      'PUT /api/v1/ota/pilot-outlet',
    ])
    expect(JSON.parse(String(calls[3][1].body))).toEqual({ outletId: 'o1' })
  })
})
