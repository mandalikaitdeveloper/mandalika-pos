import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@mandalika/api'
import { useCustomerProfile } from './useCustomerProfile'
import { mount } from '../lib/hookHarness'

const fake = vi.hoisted(() => ({ profile: vi.fn() }))
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('../lib/hookHarness')).hooks }))
vi.mock('../api', () => ({ api: { customerProfile: fake.profile } }))

const rina = { id: 'c1', phone: '081200009999' }
const profile = { customer: { id: 'c1' }, lastOrders: [] }
const settle = () => new Promise((r) => setTimeout(r, 0))

/** The hook with a customer and a connection the test can change. */
function open() {
  const input = { customer: rina as typeof rina | null, online: true }
  const render = mount(() => useCustomerProfile(input.customer, input.online))
  return { input, render }
}

beforeEach(() => { fake.profile.mockReset() })

describe('useCustomerProfile', () => {
  it('loads again on retry, showing loading meanwhile', async () => {
    fake.profile.mockRejectedValueOnce(new ApiError(500, 'internal error')).mockResolvedValueOnce(profile)
    const { render } = open()
    await settle()
    expect(render().status).toBe('unavailable')
    render().retry()
    expect(render().status).toBe('loading')
    await settle()
    expect(render()).toMatchObject({ status: 'ready', profile })
    expect(fake.profile).toHaveBeenCalledTimes(2)
  })

  it('shows loading, not the old failure, when the sheet is opened again', async () => {
    fake.profile.mockRejectedValueOnce(new ApiError(500, 'internal error')).mockReturnValueOnce(new Promise(() => {}))
    const { input, render } = open()
    await settle()
    input.customer = null
    render()
    input.customer = rina
    expect(render().status).toBe('loading')
  })

  /** Loads the profile, loses the connection and gets it back, so the hook asks a second time. */
  async function reconnect() {
    const opened = open()
    await settle()
    opened.input.online = false
    opened.render()
    opened.input.online = true
    opened.render()
    await settle()
    return opened
  }

  it.each([
    ['no answer', () => Promise.reject(new ApiError(0, 'Failed to fetch', 'network'))],
    ['an answer that is no profile', () => Promise.resolve('<html>')],
  ])('keeps a loaded profile after %s, and says it was not refreshed until it is', async (_, second) => {
    fake.profile.mockResolvedValueOnce(profile).mockImplementationOnce(second).mockResolvedValueOnce(profile)
    const { render } = await reconnect()
    expect(render()).toMatchObject({ status: 'ready', profile, refreshFailed: true })
    render().retry()
    render()
    await settle()
    expect(render()).toMatchObject({ status: 'ready', refreshFailed: false })
  })

  it('drops a loaded profile the server no longer has', async () => {
    fake.profile.mockResolvedValueOnce(profile).mockRejectedValueOnce(new ApiError(404, 'not found'))
    const { render } = await reconnect()
    expect(render()).toMatchObject({ status: 'unavailable', profile: null, refreshFailed: false })
  })

  it('never brings back the profile of an earlier opening', async () => {
    fake.profile.mockResolvedValueOnce(profile).mockRejectedValueOnce(new ApiError(0, 'Failed to fetch', 'network'))
    const { input, render } = open()
    await settle()
    input.customer = null
    render()
    input.customer = rina
    expect(render().status).toBe('loading')
    await settle()
    expect(render()).toMatchObject({ status: 'unavailable', profile: null })
  })
})
