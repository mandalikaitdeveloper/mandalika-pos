import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@mandalika/api'
import { TransferHistoryPanel } from './TransferHistoryPanel'
import { mount, press, textOf } from '../lib/hookHarness'

const fake = vi.hoisted(() => ({ transfers: vi.fn() }))
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), ...(await import('../lib/hookHarness')).hooks }))
vi.mock('../api', () => ({ api: { outletTransfers: fake.transfers } }))

const settle = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => { fake.transfers.mockReset() })

describe('Riwayat Transfer when the list cannot be loaded', () => {
  it('names the cause, offers to try again and does not say there are none', async () => {
    fake.transfers.mockRejectedValueOnce(new ApiError(403, 'outlet not permitted'))
    const render = mount(() => TransferHistoryPanel({ onClose: vi.fn(), onReprint: vi.fn() }))
    await settle()
    const text = textOf(render())
    expect(text).toContain('Riwayat transfer gagal dimuat. Akun Anda tidak punya akses ke outlet ini.')
    expect(text).toContain('Coba lagi')
    expect(text).not.toContain('Tidak ada transfer.')

    fake.transfers.mockResolvedValueOnce([])
    press(render(), 'Coba lagi')
    render()
    await settle()
    expect(fake.transfers).toHaveBeenCalledTimes(2)
    expect(textOf(render())).toContain('Tidak ada transfer.')
  })
})
