import { afterAll, describe, expect, it, vi } from 'vitest'
import { mount } from './testing/hookHarness'

const h = vi.hoisted(() => ({ path: ['laporan', 'refund'], user: { id: 'u1', role: 'admin' } }))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  ...(await import('./testing/hookHarness')).hooks,
}))
vi.mock('./auth', () => ({ useAuth: () => ({ user: h.user, ready: false, waiting: false }) }))
vi.mock('./outlet', () => ({ useOutlet: () => ({ outletId: '', outletsReady: false }) }))
vi.mock('./api', () => ({ api: {} }))
vi.mock('./lib/router/useRoute', () => ({ useRoute: () => ({ path: h.path }) }))
vi.mock('./lib/router/navigate', () => ({ navigate: async () => true }))
vi.mock('./shell/navBadges', () => ({ useNavBadges: () => () => 0, NavBadgeContext: {} }))
vi.mock('./shell/useScrollRestore', () => ({ useScrollRestore: () => {} }))
vi.mock('./lib/policyReports', () => ({ policyReports: { flush: () => {} } }))

import App from './App'
import { BRAND } from './lib/brand'

vi.stubGlobal('document', { title: '', addEventListener: () => {}, removeEventListener: () => {} })
afterAll(() => vi.unstubAllGlobals())

describe('the browser tab name', () => {
  it('names the tab and screen on show and follows the next place', () => {
    const render = mount(() => App())
    render()
    expect(document.title).toBe(`Refund · Laporan · ${BRAND.name} Backoffice`)
    h.path = ['ringkasan']
    render()
    expect(document.title).toBe(`Ringkasan · ${BRAND.name} Backoffice`)
  })
})
