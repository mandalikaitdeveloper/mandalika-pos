import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Order } from '@mandalika/api'
import { mount } from '../../testing/hookHarness'

const h = vi.hoisted(() => ({ getOrder: vi.fn(), check: vi.fn() }))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  ...(await import('../../testing/hookHarness')).hooks,
}))
vi.mock('../../api', () => ({ api: { getOrder: h.getOrder, checkSaleMarks: h.check } }))

import { useFreshOrder } from './useFreshOrder'
import { useSaleCheck } from './useSaleCheck'

const sale = (total: number) => ({ id: 'o1', status: 'completed', total, items: [] }) as unknown as Order

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { vi.unstubAllGlobals() })

describe('the sale in the panel while something is sent', () => {
  // The list row of the click; a poll replaces it during the send, then the panel loads the sale again.
  const setup = () => {
    const list = { row: sale(1) }
    const render = mount(() => useFreshOrder(list.row, false))
    return { list, render, held: render().guard.refresh }
  }

  it('shows what was loaded after the send, also when a poll replaced the row meanwhile', async () => {
    const { list, render, held } = setup()
    list.row = sale(2)
    render()
    const loaded = sale(3)
    h.getOrder.mockResolvedValueOnce(loaded)
    await held()
    expect(render().order).toBe(loaded)
  })

  it('keeps a newer row over the answer to a load that began before it', async () => {
    const { list, render, held } = setup()
    let answer!: (order: Order) => void
    h.getOrder.mockReturnValueOnce(new Promise<Order>((done) => { answer = done }))
    const loading = held()
    list.row = sale(2)
    render()
    answer(sale(3))
    await loading
    expect(render().order).toBe(list.row)
  })
})

describe('sending a check', () => {
  it('sends nothing while the sale on screen is not known to be current', async () => {
    const reload = vi.fn(async () => {})
    h.check.mockResolvedValue(undefined)
    vi.stubGlobal('window', { dispatchEvent: () => true })
    const render = mount(() => useSaleCheck('o1', true, reload))
    render().setNote('Sudah ditanya ke kasir')
    await render().send()
    expect(h.check).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })
})
