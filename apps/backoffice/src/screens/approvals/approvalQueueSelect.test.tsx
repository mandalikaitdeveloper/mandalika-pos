import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { ApprovalQueueItem } from '@mandalika/api'

// No DOM here: the queue's state runs on a minimal stand-in for React's hooks.
const h = vi.hoisted(() => ({ selected: null as unknown }))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  useState: () => [h.selected, (v: unknown) => { h.selected = v }],
  useEffect: () => {},
}))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: () => ({ data: { data: [], meta: { total: 0, page: 1 } }, error: null, loading: false, refetch: async () => {} }),
}))
vi.mock('../../lib/useLastKnown', () => ({ useLastKnown: (v: unknown) => v }))
vi.mock('../../lib/router/useListState', () => ({ useListState: () => [{ outlet: '', jenis: '', hal: 1, per: 25 }, () => {}] }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outletId: null, activeOutletId: null, activeOutletName: null, outlets: [] }) }))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: 'admin', role: 'admin' } }) }))
vi.mock('../../ui/Toast', () => ({ useToast: () => () => {} }))
vi.mock('../../api', () => ({ api: {} }))

import { DataTable } from '../../ui/DataTable'
import { ApprovalDetail } from './ApprovalDetail'
import ApprovalQueue from './ApprovalQueue'
import { TransferReceiveNotice } from './TransferReceiveNotice'

type El = ReactElement<{ children?: unknown; onRowClick?: (row: ApprovalQueueItem) => void }>
function find(node: unknown, type: unknown): El | undefined {
  if (Array.isArray(node)) return node.map((n) => find(n, type)).find(Boolean)
  if (!node || typeof node !== 'object' || !('props' in node)) return undefined
  const el = node as El
  return el.type === type ? el : find(el.props.children, type)
}

const open = (type: ApprovalQueueItem['type']) => {
  h.selected = null
  const row: ApprovalQueueItem = { type, id: 'x', number: 'N-1', locationType: 'outlet', locationId: 'o', locationName: 'BSD', at: '2026-12-01T00:00:00Z', lines: 1, netDelta: -1 }
  find(ApprovalQueue(), DataTable)!.props.onRowClick!(row)
  const page = ApprovalQueue()
  return { notice: !!find(page, TransferReceiveNotice), detail: !!find(page, ApprovalDetail) }
}

describe('opening a row of the approval queue', () => {
  it('shows a waiting transfer count as a notice, anything else with its decision panel', () => {
    expect(open('transfer_receive')).toEqual({ notice: true, detail: false })
    expect(open('adjustment')).toEqual({ notice: false, detail: true })
  })
})
