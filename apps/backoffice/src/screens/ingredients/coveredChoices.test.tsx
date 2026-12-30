import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { IngredientTransfer } from '@mandalika/api'

// No DOM here: each screen's state and effects run on a minimal stand-in for React's hooks.
const h = vi.hoisted(() => ({
  state: [] as unknown[],
  deps: [] as unknown[],
  at: 0,
  effectAt: 0,
  polled: [] as unknown[],
  polledAt: 0,
  user: {} as Record<string, unknown>,
}))
const outlets = [{ id: 'a', name: 'Outlet A', isActive: true }, { id: 'b', name: 'Outlet B', isActive: true }]
const warehouses = [{ id: 'w', name: 'Pusat', isActive: true }]

vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  useState: (init: unknown) => {
    const i = h.at++
    if (!(i in h.state)) h.state[i] = typeof init === 'function' ? (init as () => unknown)() : init
    return [h.state[i], (v: unknown) => { h.state[i] = typeof v === 'function' ? (v as (p: unknown) => unknown)(h.state[i]) : v }]
  },
  useMemo: (make: () => unknown) => make(),
  useRef: (v: unknown) => ({ current: v }),
  useCallback: (f: unknown) => f,
  useEffect: (run: () => void) => {
    const i = h.effectAt++
    if (!h.deps[i]) {
      h.deps[i] = true
      run()
    }
  },
}))
vi.mock('../../auth', () => ({ useAuth: () => ({ user: h.user }) }))
vi.mock('../../api', () => ({
  api: {
    listOutlets: () => Promise.resolve(outlets),
    listWarehouses: () => Promise.resolve(warehouses),
  },
}))
vi.mock('../../lib/loadAll', () => ({ loadAllIngredients: () => Promise.resolve([]) }))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: () => ({ data: h.polled[h.polledAt++], error: null, loading: false, refetch: async () => {} }),
}))
vi.mock('../../ui/ConfirmDialog', () => ({ useConfirm: () => async () => ({ confirmed: false }) }))
vi.mock('./useIngredientCountDetails', () => ({ useIngredientCountDetails: () => ({ detailOf: () => ({}), reload: async () => {} }) }))
vi.mock('./useCountLeaveGuard', () => ({ useCountLeaveGuard: () => {}, unsavedEntryCount: () => 0 }))

import { Button } from '../../ui/Button'
import { MessageStrip } from '../../ui/MessageStrip'
import { IngredientAdjustModal } from './IngredientAdjustModal'
import { IngredientGoodsInModal } from './IngredientGoodsInModal'
import { IngredientTransferForm } from './IngredientTransferForm'
import OpnameTab from './OpnameTab'
import { TransferDetail } from './TransferTab'

type El = ReactElement<{ children?: unknown; value?: string; label?: string; onChange?: (e: unknown) => void }>

function all(node: unknown, pred: (el: El) => boolean): El[] {
  if (Array.isArray(node)) return node.flatMap((n) => all(n, pred))
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [...(pred(el) ? [el] : []), ...all(el.props.children, pred)]
}

const render = (screen: () => unknown) => {
  h.at = 0
  h.effectAt = 0
  h.polledAt = 0
  return screen()
}

/** The labels of the location options of a screen, once its lists have loaded. */
async function offered(screen: () => unknown): Promise<string[]> {
  h.state = []
  h.deps = []
  render(screen)
  await new Promise((done) => setTimeout(done))
  return all(render(screen), (el) => el.type === 'option' && !!el.props.value).map((el) => String(el.props.children))
}

const mgrA = { id: 'm', role: 'manager', outletId: 'a', outletIds: ['a'], allOutlets: false }
const admin = { id: 'x', role: 'admin', outletId: null }
const none = () => {}

describe('the location lists of the ingredient screens', () => {
  const screens: [string, () => unknown][] = [
    ['Stok Masuk', () => IngredientGoodsInModal({ onClose: none, onDone: none })],
    ['Penyesuaian', () => IngredientAdjustModal({ onClose: none, onDone: none })],
    ['Opname', () => OpnameTab()],
  ]
  it.each(screens)('%s offers warehouses and covered outlets only', async (_, screen) => {
    h.polled = [undefined, outlets, warehouses]
    h.user = mgrA
    expect(await offered(screen)).toEqual(['Gudang · Pusat', 'Outlet · Outlet A'])
    h.user = admin
    expect(await offered(screen)).toEqual(['Gudang · Pusat', 'Outlet · Outlet A', 'Outlet · Outlet B'])
  })

  it('the transfer form takes a covered source, and from a warehouse offers covered outlets only', async () => {
    h.user = mgrA
    const form = () => IngredientTransferForm({ onClose: none, onCreated: none })
    // Both lists before a source is picked: sources first, then every destination.
    expect(await offered(form)).toEqual(['Gudang · Pusat', 'Outlet · Outlet A', 'Gudang · Pusat', 'Outlet · Outlet A', 'Outlet · Outlet B'])
    const source = all(render(form), (el) => el.type === 'select')[0]
    source.props.onChange!({ target: { value: 'warehouse:w' } })
    const [, dest] = all(render(form), (el) => el.type === 'select')
    expect(all(dest, (el) => el.type === 'option' && !!el.props.value).map((el) => el.props.children)).toEqual(['Outlet · Outlet A'])
  })
})

const transfer = (status: IngredientTransfer['status']): IngredientTransfer => ({
  id: 't', transferNo: 'TRB-1', status, createdAt: '2026-12-01T00:00:00Z',
  source: { kind: 'outlet', id: 'a', name: 'Outlet A' }, dest: { kind: 'outlet', id: 'b', name: 'Outlet B' }, items: [],
})

function actions(status: IngredientTransfer['status']) {
  h.state = []
  h.deps = []
  h.polled = []
  const tree = render(() => TransferDetail({ transfer: transfer(status), onDismiss: none, onRefresh: none }))
  return {
    buttons: all(tree, (el) => el.type === Button).map((el) => String(el.props.children)),
    notes: all(tree, (el) => el.type === MessageStrip).map((el) => el.props.children),
  }
}

describe('an ingredient transfer between two outlets', () => {
  it('offers the source Kirim and Batalkan and names who receives', () => {
    h.user = mgrA
    expect(actions('draft')).toEqual({ buttons: ['Kirim', 'Batalkan'], notes: [] })
    expect(actions('in_transit')).toEqual({ buttons: ['Batalkan'], notes: ['Menunggu diterima oleh Outlet B.'] })
  })

  it('offers the destination Terima and names who sends', () => {
    h.user = { ...mgrA, outletId: 'b', outletIds: ['b'] }
    expect(actions('draft')).toEqual({ buttons: ['Batalkan'], notes: ['Menunggu dikirim oleh Outlet A.'] })
    expect(actions('in_transit')).toEqual({ buttons: ['Terima'], notes: [] })
  })
})
