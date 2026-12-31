import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type components } from '@mandalika/api'
import { ShiftRecapPanel } from './ShiftRecapPanel'
import { Banner } from '../components/ui/Banner'
import { elements, mount, press, textOf } from '../lib/hookHarness'

type Shift = components['schemas']['Shift']

const fake = vi.hoisted(() => {
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } },
    configurable: true,
  })
  return { storage, current: vi.fn(), history: vi.fn(), oneShift: vi.fn() }
})
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('../lib/hookHarness')).hooks }))
vi.mock('../api', () => ({ api: {}, authStore: { outletId: 'out' } }))
vi.mock('../printer', () => ({ usePrinter: () => ({ printRecap: vi.fn() }) }))
vi.mock('../hooks/useQueueCounts', () => ({ useQueueCounts: () => ({ pending: 0, parked: 0, parkedUnstamped: 0, online: true }) }))
vi.mock('../hooks/useIsWide', () => ({ useIsWide: () => true }))
vi.mock('./recapData', () => ({
  RECAP_STALE_NOTICE: 'stale', cachedCurrentRecap: () => null, freshCurrentRecap: vi.fn(),
  loadCurrentRecap: fake.current, loadRecapHistory: fake.history, loadHistoricalRecap: fake.oneShift,
}))

const failure = new ApiError(500, 'internal error')
const settle = () => new Promise((r) => setTimeout(r, 0))
const closed: Shift = {
  id: 'S1', outletId: 'out', cashierId: 'u', cashierName: 'Dewi', status: 'closed', openedAt: '2026-12-28T01:00:00Z',
  startingCash: 0, totalSales: 1000, totalOrders: 1, totalRefunds: 0, cashSales: 1000, cardSales: 0, transferSales: 0, qrisSales: 0,
}

/** The recap without a shift on the tablet, as a tree that can be searched and pressed. */
async function open() {
  const panel = ShiftRecapPanel({
    isOpen: true, onClose: vi.fn(), paymentMethods: [], userName: 'Kasir', userRole: 'cashier', outletName: 'Outlet', receipt: {} as never,
    headerShift: null, onRefreshShift: async () => true, local: null, onOpenShift: async () => true, onCloseShift: async () => true,
    isOpeningShift: false, isClosingShift: false, queuedRefunds: [],
  }) as unknown as { type: (p: object) => unknown; props: object }
  const render = mount(() => panel.type(panel.props))
  await settle()
  return render
}

async function toHistory(render: () => unknown) {
  press(render(), 'Riwayat')
  render()
  await settle()
}

beforeEach(() => {
  fake.current.mockReset().mockResolvedValue({ data: { shift: null, orders: [], flows: [] }, stale: false })
  fake.history.mockReset().mockResolvedValue({ data: [closed], stale: false })
  fake.oneShift.mockReset()
})

describe('the shift recap when an answer is missing', () => {
  it('offers to load the Rekapan again', async () => {
    fake.current.mockRejectedValueOnce(failure)
    const render = await open()
    expect(textOf(render())).toContain('Terjadi gangguan di server.')
    press(render(), 'Coba lagi')
    await settle()
    expect(fake.current).toHaveBeenCalledTimes(2)
    expect(textOf(render())).not.toContain('gangguan')
  })

  it('offers to load the Riwayat again and does not say there is none', async () => {
    fake.history.mockRejectedValueOnce(failure)
    const render = await open()
    await toHistory(render)
    expect(textOf(render())).toContain('Terjadi gangguan di server.')
    expect(textOf(render())).not.toContain('Tidak ada riwayat')
    press(render(), 'Coba lagi')
    await settle()
    expect(fake.history).toHaveBeenCalledTimes(2)
    expect(textOf(render())).toContain('Dewi')
  })

  it('keeps the shifts already listed when a later load fails', async () => {
    const render = await open()
    await toHistory(render)
    fake.history.mockRejectedValueOnce(failure)
    press(render(), 'Rekapan')
    render()
    await settle()
    await toHistory(render)
    const text = textOf(render())
    expect(text).toContain('Terjadi gangguan di server.')
    expect(text).toContain('Coba lagi')
    expect(text).toContain('Dewi')

    press(render(), 'Coba lagi')
    await settle()
    expect(fake.history).toHaveBeenCalledTimes(3)
    expect(textOf(render())).not.toContain('gangguan')
    expect(textOf(render())).toContain('Dewi')
  })

  it('offers to load one old shift again', async () => {
    const render = await open()
    await toHistory(render)
    fake.oneShift.mockRejectedValueOnce(failure).mockResolvedValueOnce({ data: { orders: [], flows: [] }, stale: false })
    const row = elements(render()).find((e) => e.type === 'button' && textOf(e.props.children).includes('Dewi'))!
    ;(row.props.onClick as () => void)()
    await settle()
    expect(textOf(render())).toContain('Terjadi gangguan di server.')
    press(render(), 'Coba lagi')
    await settle()
    expect(fake.oneShift).toHaveBeenCalledTimes(2)
    expect(textOf(render())).not.toContain('gangguan')
  })
})

describe('the shift recap on a stored copy', () => {
  it('says so in Riwayat and loads it again on request', async () => {
    fake.history.mockResolvedValueOnce({ data: [closed], stale: true })
    const render = await open()
    await toHistory(render)
    const banner = () => elements(render()).find((e) => e.props.message === 'stale')
    const action = banner()!.props.action as { label: string; onClick: () => void }
    expect(action.label).toBe('Coba lagi')
    action.onClick()
    await settle()
    expect(fake.history).toHaveBeenCalledTimes(2)
    expect(banner()).toBeUndefined()
  })

  it('says so on one old shift and loads that shift again on request', async () => {
    const answer = { orders: [], flows: [] }
    fake.oneShift.mockResolvedValueOnce({ data: answer, stale: true }).mockResolvedValueOnce({ data: answer, stale: false })
    const render = await open()
    await toHistory(render)
    const row = elements(render()).find((e) => e.type === 'button' && textOf(e.props.children).includes('Dewi'))!
    ;(row.props.onClick as () => void)()
    await settle()
    const banner = () => elements(render()).find((e) => e.props.message === 'stale')
    ;(banner()!.props.action as { onClick: () => void }).onClick()
    await settle()
    expect(fake.oneShift).toHaveBeenCalledTimes(2)
    expect(banner()).toBeUndefined()
  })

  const banners = (tree: unknown) => elements(tree).filter((e) => e.type === Banner)
  const retryStale = (tree: unknown) => {
    const banner = banners(tree).find((e) => e.props.message === 'stale')!
    ;(banner.props.action as { onClick: () => void }).onClick()
  }
  const openShift = async (render: () => unknown, cashier: string) => {
    const row = elements(render()).find((e) => e.type === 'button' && textOf(e.props.children).includes(cashier))!
    ;(row.props.onClick as () => void)()
    await settle()
  }

  it('keeps the listed shifts on screen while Riwayat loads again', async () => {
    fake.history.mockResolvedValueOnce({ data: [closed], stale: true })
    const render = await open()
    await toHistory(render)
    fake.history.mockReturnValueOnce(new Promise(() => {}))
    retryStale(render())
    expect(textOf(render())).toContain('Dewi')
    // The button is away while the answer is awaited.
    expect(banners(render()).find((e) => e.props.message === 'stale')!.props.action).toBeUndefined()
  })

  it('keeps the figures of an old shift while it loads again and when that fails', async () => {
    fake.oneShift.mockResolvedValueOnce({ data: { orders: [], flows: [] }, stale: true })
    const render = await open()
    await toHistory(render)
    await openShift(render, 'Dewi')

    let refuse: (e: Error) => void = () => {}
    fake.oneShift.mockReturnValueOnce(new Promise((_, reject) => { refuse = reject }))
    retryStale(render())
    expect(textOf(render())).toContain('Ringkasan Pembayaran')

    refuse(failure)
    await settle()
    expect(textOf(render())).toContain('Ringkasan Pembayaran')
    expect(textOf(render())).toContain('Cetak')
    expect(banners(render()).map((e) => e.props.message)).toEqual(['Terjadi gangguan di server.'])
  })

  it('shows no figures of the shift before while another one loads', async () => {
    fake.history.mockResolvedValueOnce({ data: [closed, { ...closed, id: 'S2', cashierName: 'Budi' }], stale: false })
    fake.oneShift.mockResolvedValueOnce({ data: { orders: [], flows: [] }, stale: true }).mockReturnValueOnce(new Promise(() => {}))
    const render = await open()
    await toHistory(render)
    await openShift(render, 'Dewi')
    await openShift(render, 'Budi')
    expect(textOf(render())).not.toContain('Ringkasan Pembayaran')
    expect(banners(render())).toEqual([])
  })
})
