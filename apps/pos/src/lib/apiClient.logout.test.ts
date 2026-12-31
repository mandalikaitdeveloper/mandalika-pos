import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient } from '@mandalika/api'

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const api = () => createClient({ baseUrl: 'http://x', getToken: () => 'tok', getRefresh: () => 'r1' })

/** `keepalive` of every request, by path; undefined where the option is not set at all. */
const sent = () => vi.mocked(fetch).mock.calls.map(([url, init]) => [new URL(String(url)).pathname, init?.keepalive])

beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async () => json(200, { data: { access: 'a', refresh: 'r2' } }))) })
afterEach(() => { vi.unstubAllGlobals() })

describe('keepalive', () => {
  it('sign-out asks the browser to finish the request when the page closes', async () => {
    await api().logout('r1')
    expect(sent()).toEqual([['/api/v1/auth/logout', true]])
  })

  it('no other request does', async () => {
    const client = api()
    await client.login('a@example.invalid', 'x')
    await client.refresh('r1')
    await client.request('GET', '/x')
    // The silent renewal after a 401 is a fetch of its own.
    vi.mocked(fetch).mockResolvedValueOnce(json(401, {}))
    await client.request('GET', '/y')
    expect(sent()).toEqual([
      ['/api/v1/auth/login', undefined],
      ['/api/v1/auth/refresh', undefined],
      ['/x', undefined],
      ['/y', undefined],
      ['/api/v1/auth/refresh', undefined],
      ['/y', undefined],
    ])
  })
})
