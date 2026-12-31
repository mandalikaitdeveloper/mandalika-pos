import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@mandalika/api'
import App from './App'
import { elements, mount, textOf } from './lib/hookHarness'

const auth = vi.hoisted(() => ({ login: vi.fn() }))

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('./lib/hookHarness')).hooks }))
vi.mock('./auth', () => ({ useAuth: () => ({ user: null, ready: true, terminalState: null, login: auth.login }) }))
vi.mock('./native', () => ({ hideSplash: vi.fn(), otaNotifyReady: vi.fn() }))
vi.mock('./hooks/useOtaOutlet', () => ({ useOtaOutlet: vi.fn() }))
vi.mock('./hooks/useOtaPeriodicCheck', () => ({ useOtaPeriodicCheck: vi.fn() }))
vi.mock('./cashier/SyncProvider', () => ({ SyncProvider: () => null }))
vi.mock('./cashier/CashierScreen', () => ({ default: () => null }))
vi.mock('./screens/OutletPickScreen', () => ({ default: () => null }))
vi.mock('./screens/OutletMismatchScreen', () => ({ default: () => null }))

/** Submits the sign-in form and returns the error line under it. */
async function signInFailing(error: unknown) {
  auth.login.mockRejectedValue(error)
  let screen!: () => unknown
  mount(() => { screen ??= (App() as unknown as { type: () => unknown }).type })
  const render = mount(() => screen())
  const form = elements(render()).find((e) => e.type === 'form')!
  await (form.props.onSubmit as (e: object) => Promise<void>)({ preventDefault: vi.fn() })
  return elements(render()).find((e) => e.props.role === 'alert')
}

beforeEach(() => { auth.login.mockReset() })

describe('the sign-in screen of the tablet', () => {
  it('announces a wrong password in Indonesian', async () => {
    expect(textOf(await signInFailing(new ApiError(401, 'unauthorized')))).toContain('Email atau kata sandi salah.')
  })

  it('says the network is missing, not the browser text', async () => {
    const line = textOf(await signInFailing(new ApiError(0, 'Failed to fetch', 'network')))
    expect(line).toContain('Tidak ada jawaban dari server. Periksa koneksi internet.')
    expect(line).not.toContain('fetch')
  })

  it('keeps the text of the tablet itself', async () => {
    expect(textOf(await signInFailing(new Error('Masih ada transaksi akun lain di tablet ini.')))).toContain('Masih ada transaksi akun lain')
  })
})
