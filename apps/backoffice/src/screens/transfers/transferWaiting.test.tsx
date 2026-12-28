import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Transfer } from '@mandalika/api'

let transfer: Transfer
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: () => ({ data: transfer, error: null, loading: false, refetch: async () => {} }),
}))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../lib/router/navigate', () => ({ navigate: () => {} }))

import { TransferDetail } from './TransferDetail'
import { receiveToast } from './transferAction'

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
