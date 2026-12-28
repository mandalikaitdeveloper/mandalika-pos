import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Transfer } from '@mandalika/api'

let transfer: Transfer
let user: Record<string, unknown> = { id: 'admin', role: 'admin', outletId: null }
const manager = (id: string, outletId: string) => ({ id, role: 'manager', outletId, outletIds: [outletId], allOutlets: false })
vi.mock('../../auth', () => ({ useAuth: () => ({ user }) }))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: () => ({ data: transfer, error: null, loading: false, refetch: async () => {} }),
}))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../lib/router/navigate', () => ({ navigate: () => {} }))

import { TransferDetail } from './TransferDetail'
import { receiveToast } from './transferAction'

const managerOf = (id: string, ...outletIds: string[]) => ({ ...manager(id, outletIds[0]), outletIds })
const inTransit = (pendingReceive?: Transfer['pendingReceive']): Transfer => ({
  id: 't1', transferNo: 'TRF-1', status: 'in_transit', createdAt: '2026-12-01T00:00:00Z',
  source: { kind: 'outlet', id: 'o1', name: 'Asal' }, dest: { kind: 'outlet', id: 'o2', name: 'Tujuan' },
  items: [{ productId: 'p1', productName: 'Produk', variantSize: '50ml', sentQty: 3 }],
  pendingReceive,
})
const render = () => renderToStaticMarkup(<TransferDetail id="t1" onBack={() => {}} />)

describe('a transfer whose count waits for approval', () => {
  it('says so and offers neither receive nor cancel', () => {
    transfer = inTransit({ id: 'r1', requestedBy: 'u1', requestedAt: '2026-12-01T00:00:00Z', reason: 'kurang', items: [] })
    const html = render()
    expect(html).toContain('menunggu persetujuan')
    expect(html).not.toContain('Terima paksa')
    expect(html).not.toContain('Batalkan')
  })

  it('keeps both on a transfer that is only in transit', () => {
    transfer = inTransit()
    const html = render()
    expect(html).not.toContain('menunggu persetujuan')
    expect(html).toContain('Terima paksa')
    expect(html).toContain('Batalkan')
  })

  it('does not call a held receipt received', () => {
    expect(receiveToast('TRF-1', true)).toBe('TRF-1 menunggu persetujuan')
    expect(receiveToast('TRF-1', false)).toBe('TRF-1 diterima')
  })
})

const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim())

describe('the buttons of a transfer between two outlets', () => {
  const draft = (): Transfer => ({ ...inTransit(), status: 'draft' })

  it('offers Kirim to the source and names it to everybody else', () => {
    user = manager('s', 'o1')
    transfer = draft()
    expect(buttons(render())).toEqual(['Kembali ke Transfer', 'Kirim', 'Batalkan'])
    expect(render()).not.toContain('Menunggu dikirim')

    user = manager('d', 'o2')
    expect(buttons(render())).toEqual(['Kembali ke Transfer', 'Batalkan'])
    expect(render()).toContain('Menunggu dikirim oleh Asal.')
  })

  it('offers Terima to the destination and Batalkan of a sent one to the source', () => {
    user = manager('s', 'o1')
    transfer = inTransit()
    expect(buttons(render())).toEqual(['Kembali ke Transfer', 'Batalkan'])
    expect(render()).toContain('Menunggu diterima oleh Tujuan.')

    user = manager('d', 'o2')
    expect(buttons(render())).toEqual(['Kembali ke Transfer', 'Terima paksa'])
    expect(render()).not.toContain('Menunggu diterima')
  })
})

describe('a transfer of a Retur ke Gudang', () => {
  it('names nobody to receive it here', () => {
    user = manager('s', 'o1')
    transfer = { ...inTransit(), storeReturn: { id: 'sr1', number: 'RTR-1' } as Transfer['storeReturn'] }
    expect(render()).not.toContain('Menunggu diterima')
  })
})

describe('who is told what about a waiting difference', () => {
  const held = () => inTransit({
    id: 'r1', requestedBy: 'counter', createdBy: 'creator', sentBy: 'sender', requestedAt: '2026-12-01T00:00:00Z',
    reason: 'kurang', items: [{ productId: 'p1', variantSize: '50ml', sentQty: 3, receivedQty: 2 }],
  })

  it('shows the counted numbers and lets an approver of the destination open the queue', () => {
    user = managerOf('other', 'o1', 'o2')
    transfer = held()
    const html = render()
    expect(buttons(html)).toEqual(['Kembali ke Transfer', 'Buka Persetujuan Stok'])
    expect(html).toMatch(/>3<\/td><td[^>]*>2<\/td>/)
    expect(html).toContain('-1')
    expect(html).toContain('pilih outlet Tujuan di bagian atas halaman')
  })

  it('names the sending outlet in the switcher hint when a warehouse receives', () => {
    user = managerOf('other', 'o2', 'o1')
    transfer = { ...held(), dest: { kind: 'warehouse', id: 'w1', name: 'Gudang' } }
    expect(render()).toContain('pilih outlet Asal di bagian atas halaman')
  })

  it('names no switcher to a manager of one outlet, who has none', () => {
    user = manager('other', 'o2')
    transfer = held()
    expect(buttons(render())).toContain('Buka Persetujuan Stok')
    expect(render()).not.toContain('pilih outlet')
  })

  it('tells a person who took part why they cannot approve', () => {
    user = manager('counter', 'o2')
    transfer = held()
    expect(render()).toContain('Anda menghitung penerimaan ini. Persetujuan harus dilakukan oleh pengguna lain.')
    expect(buttons(render())).toEqual(['Kembali ke Transfer'])
  })

  it('names who decides to the other side', () => {
    user = manager('s', 'o1')
    transfer = held()
    expect(render()).toContain('Menunggu diputuskan oleh penyetuju Tujuan.')
    expect(buttons(render())).toEqual(['Kembali ke Transfer'])
  })
})
