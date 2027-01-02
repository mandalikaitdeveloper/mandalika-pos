import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// No DOM here: the form's state and effects run on a minimal stand-in for React's hooks.
const hooks = vi.hoisted(() => ({
  state: [] as unknown[],
  deps: [] as unknown[][],
  at: 0,
  effectAt: 0,
}))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  useState: (init: unknown) => {
    const i = hooks.at++
    if (!(i in hooks.state)) hooks.state[i] = init
    return [hooks.state[i], (v: unknown) => { hooks.state[i] = v }]
  },
  useMemo: (make: () => unknown) => make(),
  useRef: (value: unknown) => ({ current: value }),
  useEffect: (run: () => void, deps: unknown[]) => {
    const i = hooks.effectAt++
    const last = hooks.deps[i]
    hooks.deps[i] = deps
    if (!last || deps.some((d, n) => d !== last[n])) run()
  },
}))
vi.mock('../../hooks/useStockDocumentGuard', () => ({ useStockDocumentGuard: () => ({ current: false }) }))
vi.mock('../../api', () => ({
  api: { getTransferLocationStock: () => Promise.reject(new Error('lokasi di luar jangkauan')) },
}))
// The real read of the form, answered without the polling: a failure lands in `error` on the next render.
const read = vi.hoisted(() => ({ error: null as string | null }))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: (fetcher: () => Promise<unknown>) => {
    void fetcher().catch((e: Error) => { read.error = e.message })
    return { data: undefined, error: read.error, loading: false, refetch: async () => {} }
  },
}))

import { SourceStockEmpty, TransferForm } from './TransferForm'

type El = ReactElement<{ children?: unknown; label?: string; onChange?: (e: unknown) => void }>

function find(node: unknown, pred: (el: El) => boolean): El | undefined {
  if (Array.isArray(node)) return node.map((n) => find(n, pred)).find(Boolean)
  if (!node || typeof node !== 'object' || !('props' in node)) return undefined
  const el = node as El
  return pred(el) ? el : find(el.props.children, pred)
}

const render = () => {
  hooks.at = 0
  hooks.effectAt = 0
  return TransferForm({ outlets: [], warehouses: [], access: { wide: true, outletIds: [] }, onCancel: () => {}, onCreated: () => {} })
}

describe('TransferForm source stock', () => {
  it('shows the server message when the stock of the picked source is refused', async () => {
    const source = find(render(), (el) => el.props.label === 'Sumber')!
    source.props.onChange!({ target: { value: 'outlet:o1' } })
    render() // the picked source starts the read
    await new Promise((done) => setTimeout(done))

    const empty = find(render(), (el) => el.type === SourceStockEmpty)!
    const html = renderToStaticMarkup(empty)
    expect(html).toContain('Stok sumber gagal dimuat.')
    expect(html).toContain('lokasi di luar jangkauan')
    expect(html).not.toContain('Tidak ada stok')
  })
})
