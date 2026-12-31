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
    // While it is asked again the profile stays marked (its points stay off the sale), and the sheet can say it is loading.
    expect(render()).toMatchObject({ status: 'ready', refreshFailed: true, refreshing: true })
    await settle()
    expect(render()).toMatchObject({ status: 'ready', refreshFailed: false, refreshing: false })
  })

  it('offers the retry again when the retry fails too', async () => {
    const down = new ApiError(0, 'Failed to fetch', 'network')
    fake.profile.mockResolvedValueOnce(profile).mockRejectedValueOnce(down).mockRejectedValueOnce(down)
    const { render } = await reconnect()
    render().retry()
    render()
    await settle()
    expect(render()).toMatchObject({ status: 'ready', refreshFailed: true, refreshing: false })
  })

  it.each([[404, 'notFound'], [403, 'unavailable']])('drops a loaded profile the server answers %s for', async (code, status) => {
    fake.profile.mockResolvedValueOnce(profile).mockRejectedValueOnce(new ApiError(code, 'refused'))
    const { render } = await reconnect()
    expect(render()).toMatchObject({ status, profile: null, refreshFailed: false })
  })

  it('asks again, showing loading, when a sheet with no server profile reconnects', async () => {
    fake.profile.mockRejectedValueOnce(new ApiError(404, 'not found')).mockReturnValueOnce(new Promise(() => {}))
    const { input, render } = open()
    await settle()
    expect(render().status).toBe('notFound')
    input.online = false
    render()
    input.online = true
    expect(render().status).toBe('loading')
  })

  it('ignores a late failure for the customer shown before', async () => {
    let failFirst: (e: unknown) => void = () => {}
    let answerSecond: (p: unknown) => void = () => {}
    fake.profile
      .mockReturnValueOnce(new Promise((_, reject) => { failFirst = reject }))
      .mockReturnValueOnce(new Promise((resolve) => { answerSecond = resolve }))
    const { input, render } = open()
    input.customer = { id: 'c2', phone: '081200001111' }
    render()
    failFirst(new ApiError(500, 'internal error'))
    await settle()
    expect(render().status).toBe('loading')
    answerSecond({ customer: { id: 'c2' }, lastOrders: [] })
    await settle()
    expect(render().status).toBe('ready')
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
