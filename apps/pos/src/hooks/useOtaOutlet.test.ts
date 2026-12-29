import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { User } from '@mandalika/api'
import type { KV } from '@mandalika/sync'

// No DOM lib in this package, so the hook's effect is run inline, again only when its dependencies change.
const h = vi.hoisted(() => ({
  deps: undefined as unknown[] | undefined,
  values: new Map<string, string>(),
  authStore: { outletId: null as string | null },
  announce: vi.fn<(id: string | null) => Promise<void>>(async () => {}),
}))
vi.mock('react', async (orig) => {
  const actual = await orig<typeof import('react')>()
  const useEffect = (fn: () => void, deps?: unknown[]) => {
    if (deps && h.deps && deps.every((d, i) => Object.is(d, h.deps![i]))) return
    h.deps = deps
    fn()
  }
  return { ...actual, useEffect }
})
vi.mock('../api', () => ({ authStore: h.authStore }))
vi.mock('../otaUpdate', () => ({ announceOtaOutlet: h.announce }))
vi.mock('@mandalika/sync', async (orig) => {
  const actual = await orig<typeof import('@mandalika/sync')>()
  return { ...actual, getKV: () => ({ get: (k: string) => h.values.get(k) ?? null }) as KV }
})

import { TERMINAL_KEY } from '../terminalBinding'
import { useOtaOutlet } from './useOtaOutlet'

const user = { id: 'u1' } as User
const bind = (outletId: string) => h.values.set(TERMINAL_KEY, JSON.stringify({ outletId, ownerUserId: 'u1', ownerName: 'Kasir' }))

beforeEach(() => {
  h.deps = undefined
  h.values.clear()
  h.authStore.outletId = null
  h.announce.mockClear()
})

describe('which outlet the tablet names', () => {
  it('names the outlet of a fresh sign-in before the binding can be read back', () => {
    h.authStore.outletId = 'o1'
    useOtaOutlet(true, user, 'ok')
    expect(h.announce).toHaveBeenCalledWith('o1')
  })
  it('names the outlet again after a sign-in on a running app', () => {
    useOtaOutlet(true, null, null)
    h.authStore.outletId = 'o1'
    useOtaOutlet(true, user, null)
    expect(h.announce).toHaveBeenLastCalledWith('o1')
  })
  it('names the outlet again once the terminal is bound', () => {
    useOtaOutlet(true, user, null)
    bind('o2')
    useOtaOutlet(true, user, 'ok')
    expect(h.announce).toHaveBeenLastCalledWith('o2')
  })
  it('names the bound outlet of a signed-out tablet', () => {
    bind('o2')
    useOtaOutlet(true, null, null)
    expect(h.announce).toHaveBeenCalledWith('o2')
  })
  it('names none once the terminal is released', () => {
    useOtaOutlet(true, null, null)
    expect(h.announce).toHaveBeenCalledWith(null)
  })
  it('says nothing while the session is still being restored', () => {
    bind('o2')
    useOtaOutlet(false, null, null)
    expect(h.announce).not.toHaveBeenCalled()
  })
})
