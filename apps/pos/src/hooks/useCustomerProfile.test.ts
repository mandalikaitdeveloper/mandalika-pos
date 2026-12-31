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

  it.each([
    ['keeps a loaded profile when asking again fails', new ApiError(0, 'Failed to fetch', 'network'), 'ready'],
    ['drops a loaded profile the server no longer has', new ApiError(404, 'not found'), 'unavailable'],
  ])('%s', async (_, failure, status) => {
    fake.profile.mockResolvedValueOnce(profile).mockRejectedValueOnce(failure)
    const { input, render } = open()
    await settle()
    input.online = false
    render()
    input.online = true
    render()
    await settle()
    expect(render().status).toBe(status)
  })
})
