import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError, type Transfer } from '@mandalika/api'

// No DOM here: the page's state runs on a minimal stand-in for React's hooks.
const h = vi.hoisted(() => ({ state: [] as unknown[], at: 0, refetch: vi.fn(async () => {}), send: vi.fn() }))
const draft: Transfer = {
  id: 't1', transferNo: 'TRF-1', status: 'draft', createdAt: '2026-12-01T00:00:00Z',
  source: { kind: 'outlet', id: 'o1', name: 'Asal' }, dest: { kind: 'outlet', id: 'o2', name: 'Tujuan' },
  items: [{ productId: 'p1', productName: 'Produk', variantSize: '50ml', sentQty: 3 }],
}
const slot = (init: unknown) => {
  const i = h.at++
  if (!(i in h.state)) h.state[i] = init
  return i
}
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  useState: (init: unknown) => {
    const i = slot(init)
    return [h.state[i], (v: unknown) => { h.state[i] = v }]
  },
  useRef: (init: unknown) => h.state[slot({ current: init })],
}))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: { id: 'admin', role: 'admin', outletId: null } }) }))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: () => ({ data: draft, error: null, loading: false, refetch: h.refetch }),
}))
vi.mock('../../api', () => ({ api: { getTransfer: async () => draft, sendTransfer: h.send } }))

import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { TransferDetail } from './TransferDetail'

type Props = { children?: unknown; actions?: unknown; onClick?: () => void; onConfirm?: () => void }
type El = ReactElement<Props>
function find(node: unknown, pred: (el: El) => boolean): El | undefined {
  if (Array.isArray(node)) return node.map((n) => find(n, pred)).find(Boolean)
  if (!node || typeof node !== 'object' || !('props' in node)) return undefined
  const el = node as El
  return pred(el) ? el : (find(el.props.actions, pred) ?? find(el.props.children, pred))
}
const render = () => {
  h.at = 0
  return TransferDetail({ id: 't1', onBack: () => {} })
}

const refusedSend = async (status: number) => {
  h.state = []
  h.refetch.mockClear()
  h.send.mockRejectedValueOnce(new ApiError(status, 'ditolak'))
  find(render(), (el) => el.props.children === 'Kirim')!.props.onClick!()
  find(render(), (el) => el.type === ConfirmDialog)!.props.onConfirm!()
  await new Promise((done) => setTimeout(done))
}

describe('a refused action on a transfer', () => {
  it.each([403, 409])('reads the transfer again after a %i', async (status) => {
    await refusedSend(status)
    expect(h.send).toHaveBeenCalled()
    expect(h.refetch).toHaveBeenCalledTimes(1)
  })

  it('leaves the page as it is after a server error', async () => {
    await refusedSend(500)
    expect(h.refetch).not.toHaveBeenCalled()
  })
})
