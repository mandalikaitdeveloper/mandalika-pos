import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Transfer } from '@mandalika/api'

// No DOM here: the form's state runs on a minimal stand-in for React's hooks.
const h = vi.hoisted(() => ({ waiting: false, toast: vi.fn(), counted: null as string | null, approvalOn: undefined as boolean | undefined }))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  useState: (init: unknown) => {
    // The only lazy state is the counted numbers.
    if (typeof init !== 'function') return [init, () => {}]
    return [h.counted === null ? (init as () => unknown)() : { 'p1|50ml': h.counted }, () => {}]
  },
  useMemo: (make: () => unknown) => make(),
}))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: () => ({ data: h.approvalOn === undefined ? undefined : { inventoryApprovalRequired: h.approvalOn }, error: null, loading: false, refetch: async () => {} }),
}))
vi.mock('../../ui/Toast', () => ({ useToast: () => h.toast }))
vi.mock('../../api', () => ({ api: { receiveTransfer: () => Promise.resolve({ waitingApproval: h.waiting }) } }))

import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { MessageStrip } from '../../ui/MessageStrip'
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

describe('ReceiveModal with a difference', () => {
  const strip = () =>
    find(ReceiveModal({ transfer, onClose: () => {}, onDone: () => {} }), (el) => el.type === MessageStrip)?.props.children

  it('says beforehand that another person approves it, only while stock approval is on', () => {
    h.counted = '2'
    h.approvalOn = true
    expect(strip()).toBe('Selisih perlu disetujui orang lain. Stok masuk setelah disetujui.')
    h.approvalOn = false
    expect(strip()).toBeUndefined()
    h.approvalOn = true
    h.counted = null
    expect(strip()).toBeUndefined()
  })
})

describe('the question of a forced receipt with a difference', () => {
  const outlet: Transfer = { ...transfer, dest: { kind: 'outlet', id: 'o2', name: 'Tujuan' } }
  const question = (approvalOn: boolean | undefined) => {
    h.counted = '2'
    h.approvalOn = approvalOn
    const form = ReceiveModal({ transfer: outlet, onClose: () => {}, onDone: () => {} })
    return (find(form, (el) => el.type === ConfirmDialog)!.props as { consequence: string }).consequence
  }

  it('says the stock comes in now only while stock approval is off', () => {
    expect(question(true)).toContain('Selisih perlu disetujui orang lain.')
    expect(question(true)).not.toContain('sekarang')
    expect(question(undefined)).toContain('Bila persetujuan stok aktif')
    expect(question(undefined)).not.toContain('sekarang')
    expect(question(false)).toContain('masuk ke Tujuan sekarang')
  })
})
