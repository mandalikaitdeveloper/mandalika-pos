import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ApprovalQueueItem, Transfer } from '@mandalika/api'

let transfer: Transfer
let userId = 'other'
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: () => ({ data: transfer, error: null, loading: false, refetch: async () => {} }),
}))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: userId, role: 'manager' } }) }))
vi.mock('../../api', () => ({ api: {} }))

import { ApprovalDetail } from './ApprovalDetail'
import { approveApprovalItem, loadApprovalDetail, rejectApprovalItem, type ApprovalApi } from './approvalActions'
import { approvalTypeLabel, kindOf } from './approvalFilters'

const at = '2026-12-01T00:00:00Z'
const item: ApprovalQueueItem = {
  type: 'transfer_receive', id: 't1', number: 'TRF-1', locationType: 'outlet', locationId: 'o2', locationName: 'Tujuan',
  requestedBy: 'counter', requestedByName: 'Penghitung', at, lines: 1, netDelta: -2,
}
const held = (): Transfer => ({
  id: 't1', transferNo: 'TRF-1', status: 'in_transit', createdAt: at,
  source: { kind: 'outlet', id: 'o1', name: 'Asal' }, dest: { kind: 'outlet', id: 'o2', name: 'Tujuan' },
  items: [{ productId: 'p1', productName: 'Parfum A', variantSize: '50ml', sentQty: 5 }],
  pendingReceive: {
    id: 'r1', requestedBy: 'counter', createdBy: 'creator', requestedAt: at, reason: 'dua pecah',
    items: [{ productId: 'p1', variantSize: '50ml', sentQty: 5, receivedQty: 3 }],
  },
})
const render = () => renderToStaticMarkup(<ApprovalDetail item={item} onClose={() => {}} onDone={() => {}} />)

describe('a waiting transfer count in Persetujuan Stok', () => {
  it('is a kind of its own', () => {
    expect(approvalTypeLabel('transfer_receive')).toBe('Penerimaan Transfer')
    expect(kindOf('transfer_receive')).toBe('transfer_receive')
  })

  it('shows what was sent and counted, the reason and both decisions', () => {
    userId = 'other'
    transfer = held()
    const html = render()
    for (const text of ['Asal → Tujuan', 'dua pecah', 'Parfum A', 'data-col-label="Dikirim"', 'data-col-label="Diterima"', '-2', 'Setujui', 'Tolak']) {
      expect(html).toContain(text)
    }
  })

  it('gives the counter neither decision and says why', () => {
    userId = 'counter'
    transfer = held()
    const html = render()
    expect(html).toContain('Anda menghitung penerimaan ini.')
    expect(html).not.toContain('>Setujui<')
    expect(html).not.toContain('>Tolak<')
  })

  it('lets the creator reject but not approve', () => {
    userId = 'creator'
    transfer = held()
    const html = render()
    expect(html).toContain('Anda membuat transfer ini.')
    expect(html).not.toContain('>Setujui<')
    expect(html).toContain('>Tolak<')
  })

  it('lets the person who typed the PIN reject but not approve', () => {
    userId = 'pin'
    transfer = { ...held(), pendingReceive: { ...held().pendingReceive!, pinApprovedBy: 'pin' } }
    const html = render()
    expect(html).toContain('Anda memasukkan PIN untuk penerimaan ini.')
    expect(html).not.toContain('>Setujui<')
    expect(html).toContain('>Tolak<')
  })

  it('offers no decision on a count that was replaced since it was listed', () => {
    userId = 'other'
    transfer = { ...held(), pendingReceive: { ...held().pendingReceive!, id: 'r2', requestedAt: '2026-12-01T00:05:00Z' } }
    const html = render()
    expect(html).toContain('berubah')
    expect(html).not.toContain('>Setujui<')
    expect(html).not.toContain('>Tolak<')
  })

  it('offers no decision on a count that was decided meanwhile', () => {
    userId = 'other'
    transfer = { ...held(), pendingReceive: undefined }
    const html = render()
    expect(html).toContain('berubah')
    expect(html).not.toContain('>Setujui<')
  })

  it('decides on the count that was looked at, not on the transfer alone', async () => {
    const api = {
      getTransfer: vi.fn(async () => held()),
      approveTransferReceive: vi.fn(async () => {}),
      rejectTransferReceive: vi.fn(async () => {}),
    }
    const stub = api as unknown as ApprovalApi
    await loadApprovalDetail(stub, item)
    await approveApprovalItem(stub, item, '', 'k1', 'r1')
    await rejectApprovalItem(stub, item, 'hitung ulang', 'k2', 'r1')
    expect(api.getTransfer).toHaveBeenCalledWith('t1')
    expect(api.approveTransferReceive).toHaveBeenCalledWith('t1', { requestId: 'r1', note: undefined }, 'k1')
    expect(api.rejectTransferReceive).toHaveBeenCalledWith('t1', { requestId: 'r1', note: 'hitung ulang' }, 'k2')
  })
})
