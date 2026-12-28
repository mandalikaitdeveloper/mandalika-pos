import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Transfer } from '@mandalika/api'

// No DOM here: the form's state runs on a minimal stand-in for React's hooks.
const h = vi.hoisted(() => ({ waiting: false, toast: vi.fn() }))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}],
  useMemo: (make: () => unknown) => make(),
}))
vi.mock('../../ui/Toast', () => ({ useToast: () => h.toast }))
vi.mock('../../api', () => ({ api: { receiveTransfer: () => Promise.resolve({ waitingApproval: h.waiting }) } }))

import { ReceiveModal } from './ReceiveModal'

const transfer: Transfer = {
  id: 't1', transferNo: 'TRF-1', status: 'in_transit', createdAt: '2026-12-01T00:00:00Z',
  source: { kind: 'outlet', id: 'o1', name: 'Asal' }, dest: { kind: 'warehouse', id: 'w1', name: 'Gudang' },
  items: [{ productId: 'p1', productName: 'Produk', variantSize: '50ml', sentQty: 3 }],
}

type El = ReactElement<{ children?: unknown; footer?: unknown; onClick?: () => void }>
function find(node: unknown, pred: (el: El) => boolean): El | undefined {
  if (Array.isArray(node)) return node.map((n) => find(n, pred)).find(Boolean)
  if (!node || typeof node !== 'object' || !('props' in node)) return undefined
  const el = node as El
  return pred(el) ? el : (find(el.props.footer, pred) ?? find(el.props.children, pred))
}

const confirm = async () => {
  h.toast.mockClear()
  const form = ReceiveModal({ transfer, onClose: () => {}, onDone: () => {} })
  find(form, (el) => el.props.children === 'Konfirmasi Terima')!.props.onClick!()
  await new Promise((done) => setTimeout(done))
  return h.toast.mock.calls[0][0].message
}

describe('ReceiveModal', () => {
  it('does not call a held count received', async () => {
    h.waiting = true
    expect(await confirm()).toBe('TRF-1 menunggu persetujuan')
    h.waiting = false
    expect(await confirm()).toBe('TRF-1 diterima')
  })
})
