import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ApprovalQueueItem } from '@mandalika/api'

vi.mock('../../lib/router/navigate', () => ({ navigate: () => {} }))

import { TransferReceiveNotice } from './TransferReceiveNotice'
import { approvalTypeLabel } from './approvalFilters'

const item: ApprovalQueueItem = {
  type: 'transfer_receive', id: 't1', number: 'TRF-1', locationType: 'outlet', locationId: 'o2', locationName: 'Tujuan',
  requestedByName: 'Penghitung', at: '2026-12-01T00:00:00Z', lines: 1, netDelta: -2,
}

describe('a waiting transfer count in the queue', () => {
  it('is named as a transfer receipt, with no approve or reject button', () => {
    expect(approvalTypeLabel('transfer_receive')).toBe('Penerimaan Transfer')
    const html = renderToStaticMarkup(<TransferReceiveNotice item={item} onClose={() => {}} />)
    expect(html).toContain('TRF-1')
    expect(html).toContain('belum bisa diambil dari halaman ini')
    expect(html).toContain('Buka Transfer')
    expect(html).not.toContain('Setujui')
    expect(html).not.toContain('Tolak')
  })
})
