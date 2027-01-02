import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { Outlet, Warehouse } from '@mandalika/api'

// No DOM here: the form's state runs on a minimal stand-in for React's hooks.
const h = vi.hoisted(() => ({ state: [] as unknown[], at: 0 }))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  useState: (init: unknown) => {
    const i = h.at++
    if (!(i in h.state)) h.state[i] = init
    return [h.state[i], (v: unknown) => { h.state[i] = v }]
  },
  useMemo: (make: () => unknown) => make(),
  useRef: (value: unknown) => ({ current: value }),
  useEffect: () => {},
}))
vi.mock('../../hooks/useStockDocumentGuard', () => ({ useStockDocumentGuard: () => ({ current: false }) }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: () => ({ data: undefined, error: null, loading: false, refetch: async () => {} }),
}))

import { Select } from '../../ui/Field'
import { TransferForm } from './TransferForm'
import { transferAccessOf } from './transferEnds'

type El = ReactElement<{ children?: unknown; value?: string; onChange?: (e: unknown) => void }>
function selects(node: unknown): El[] {
  if (Array.isArray(node)) return node.flatMap(selects)
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return el.type === Select ? [el] : selects(el.props.children)
}

const render = () => {
  h.at = 0
  return selects(TransferForm({
    outlets: [{ id: 'a', name: 'Outlet A' }, { id: 'b', name: 'Outlet B' }] as Outlet[],
    warehouses: [{ id: 'w', name: 'Pusat' }] as Warehouse[],
    access: transferAccessOf({ role: 'manager', outletId: 'a', outletIds: ['a'], allOutlets: false }),
    onCancel: () => {},
    onCreated: () => {},
  }))
}
const pick = (which: 0 | 1, value: string) => render()[which].props.onChange!({ target: { value } })
const destination = () => render()[1].props.value

describe('the destination of a new transfer when the source changes', () => {
  it('is cleared when the new source does not allow it', () => {
    h.state = []
    pick(1, 'outlet:b')
    pick(0, 'warehouse:w')
    expect(destination()).toBe('')
  })

  it('stays when the new source allows it', () => {
    h.state = []
    pick(1, 'outlet:b')
    pick(0, 'outlet:a')
    expect(destination()).toBe('outlet:b')
  })
})
