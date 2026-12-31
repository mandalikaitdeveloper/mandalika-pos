// What the form does between two renders while a read is missing: the line from a link, the scanner and the
// question before sending.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { find, mount } from '../../testing/hookHarness'
import { answer } from '../../testing/loadStates'

const h = vi.hoisted(() => ({ asked: [] as string[] }))
vi.mock('react', async (orig) => ({ ...(await orig<typeof import('react')>()), ...(await import('../../testing/hookHarness')).hooks }))
vi.mock('../../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../../testing/loadStates')).polled }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../outlet', () => ({ useOutlet: () => ({ outlets: [] }) }))
vi.mock('../../ui/ConfirmDialog', () => ({
  useConfirm: () => async (ask: { consequence: string }) => { h.asked.push(ask.consequence); return { confirmed: false } },
}))

import { Input } from '../../ui/Field'
import { PageHeader } from '../../ui/PageHeader'
import { TableSkeleton } from '../../components/Skeleton'
import { IconButton } from '../../ui/IconButton'
import { StockIoForm } from './StockIoEditor'
import { DEFAULT_TIMEZONE, dayInZone } from '../../lib/businessDay'

/** Every text in what the component returned, including element props such as children and actions. */
const texts = (node: unknown): string[] => {
  if (typeof node === 'string' || typeof node === 'number') return [String(node)]
  if (Array.isArray(node)) return node.flatMap(texts)
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  return Object.values((node as { props: Record<string, unknown> }).props).flatMap(texts)
}
const text = (node: unknown) => texts(node).join('|')

const products = [{ id: 'p1', name: 'Parfum A', isActive: true, variants: [{ size: '30ml', sku: 'A30', barcode: '111' }] }]
const fine = { listOutlets: { data: [] }, listProducts: { data: products }, getTransferLocationStock: { data: [] }, getAppSettings: { data: {} } }
const prefill = { productId: 'p1', variantSize: '30ml' }

const form = (props: Partial<Parameters<typeof StockIoForm>[0]> = {}) =>
  mount(() => StockIoForm({ outletId: 'o1', onCancel: () => {}, onSaved: () => {}, ...props }))

/** The cell under "Stok kini" of the only line. */
const stockCell = (tree: unknown): string => {
  const cells: unknown[] = []
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk)
    if (!n || typeof n !== 'object' || !('props' in n)) return
    const el = n as { type: unknown; props: Record<string, unknown> }
    if (el.type === 'td') cells.push(el.props.children)
    Object.values(el.props).forEach(walk)
  }
  walk(tree)
  return String(cells[1])
}

beforeEach(() => {
  answer(fine)
  h.asked.length = 0
})

describe('the line that comes with a link', () => {
  it('is added when the stock failed, with the stock shown as unknown', () => {
    answer({ ...fine, getTransferLocationStock: { error: 'gangguan' } })
    const tree = form({ prefill })()
    expect(text(tree)).toContain('Parfum A')
    expect(stockCell(tree)).toBe('—')
  })

  it('takes the figure of a later load', () => {
    answer({ ...fine, getTransferLocationStock: { error: 'gangguan' } })
    const render = form({ prefill })
    render()
    answer({ ...fine, getTransferLocationStock: { data: [{ productId: 'p1', variantSize: '30ml', stock: 4 }] } })
    expect(stockCell(render())).toBe('4')
  })

  it('shows 0 for a product the loaded stock does not list', () => {
    expect(stockCell(form({ prefill })())).toBe('0')
  })

  it('waits for the product list instead of saying there is nothing yet', () => {
    answer({ ...fine, listProducts: { error: 'gangguan' } })
    expect(text(form({ prefill })())).not.toContain('Belum ada barang.')
  })
})

/** The props of the search box. */
const searchBox = (tree: unknown): Record<string, unknown> => {
  const inputs: Array<Record<string, unknown>> = []
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk)
    if (!n || typeof n !== 'object' || !('props' in n)) return
    const el = n as { type: unknown; props: Record<string, unknown> }
    if (el.type === Input && el.props.label === 'Cari produk / SKU') inputs.push(el.props)
    Object.values(el.props).forEach(walk)
  }
  walk(tree)
  return inputs[0]
}
const scan = (render: () => unknown, code: string) => {
  ;(searchBox(render()).onChange as (e: unknown) => void)({ target: { value: code } })
  ;(searchBox(render()).onKeyDown as (e: unknown) => void)({ key: 'Enter', preventDefault: () => {} })
}

describe('the stock of a line while it is not loaded', () => {
  const failed = { ...fine, getTransferLocationStock: { error: 'gangguan' } }
  const stocked = (stock: number) => ({ ...fine, getTransferLocationStock: { data: [{ productId: 'p1', variantSize: '30ml', stock }] } })

  it('is not the figure of the outlet a new document was on before', () => {
    let outletId = 'o1'
    answer(stocked(40))
    const render = mount(() => StockIoForm({ outletId, onCancel: () => {}, onSaved: () => {} }))
    scan(render, '111')
    expect(stockCell(render())).toBe('40')
    outletId = 'o2'
    answer(failed)
    expect(text(render())).toContain('Parfum A')
    expect(stockCell(render())).toBe('—')
  })

  it('is unknown, not 0, for a line added to a draft', () => {
    answer(failed)
    const draft = { id: 'd1', number: 'SIO-1', outletId: 'o1', status: 'draft', transactionDate: '2026-05-10', lines: [] }
    const render = form({ draft: draft as never })
    scan(render, '111')
    expect(stockCell(render())).toBe('—')
  })

  it('stays the figure of a saved draft', () => {
    answer(failed)
    const draft = {
      id: 'd1', number: 'SIO-1', outletId: 'o1', status: 'draft', transactionDate: '2026-05-10',
      lines: [{ id: 'l1', productId: 'p1', variantSize: '30ml', liveQty: 7, direction: 'in', qty: 1, reasonCode: 'found' }],
    }
    expect(stockCell(form({ draft: draft as never })())).toBe('7')
  })

  it('warns about going below zero once the stock has loaded', () => {
    answer(failed)
    const render = form({ prefill: { ...prefill, direction: 'out' } })
    expect(text(render())).not.toContain('Stok akan minus')
    answer(stocked(0))
    expect(text(render())).toContain('Qty keluar melebihi stok kini (0). Stok akan minus.')
  })
})

describe('the empty text of a new document with a link', () => {
  const waiting = { listOutlets: { data: [] }, listProducts: { data: products }, getAppSettings: { data: {} } }

  it('waits while the stock has not answered', () => {
    answer(waiting)
    const tree = form({ prefill })()
    expect(text(tree)).not.toContain('Belum ada barang.')
    expect(find(tree, TableSkeleton)).toBeDefined()
  })

  it('shows once the linked product is not in the list', () => {
    expect(text(form({ prefill: { ...prefill, productId: 'gone' } })())).toContain('Belum ada barang.')
  })

  it('shows once the linked line is removed, also while the stock loads again', () => {
    const render = form({ prefill })
    ;(find(render(), IconButton)!.props.onClick as () => void)()
    expect(text(render())).toContain('Belum ada barang.')
    answer(waiting)
    expect(text(render())).toContain('Belum ada barang.')
  })
})

describe('a scan without the product list', () => {
  it('says the list is missing and keeps the typed code', () => {
    answer({ ...fine, listProducts: { error: 'gangguan' } })
    const render = form()
    const box = () => find(render(), Input)
    const search = () => {
      const inputs: Array<Record<string, unknown>> = []
      const walk = (n: unknown) => {
        if (Array.isArray(n)) return n.forEach(walk)
        if (!n || typeof n !== 'object' || !('props' in n)) return
        const el = n as { type: unknown; props: Record<string, unknown> }
        if (el.type === Input && el.props.label === 'Cari produk / SKU') inputs.push(el.props)
        Object.values(el.props).forEach(walk)
      }
      walk(render())
      return inputs[0]
    }
    expect(box()).toBeDefined()
    ;(search().onChange as (e: unknown) => void)({ target: { value: '111' } })
    ;(search().onKeyDown as (e: unknown) => void)({ key: 'Enter', preventDefault: () => {} })
    expect(text(render())).toContain('Daftar produk belum dimuat.')
    expect(text(render())).not.toContain('Kode tidak dikenal')
    expect(search().value).toBe('111')
  })
})

describe('the question before sending', () => {
  // Past midnight in Jakarta while it is still the day before in UTC.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-10T18:00:00Z') }) })
  afterEach(() => { vi.useRealTimers() })

  const draft = {
    id: 'd1', number: 'SIO-1', outletId: 'o1', status: 'draft', transactionDate: dayInZone(new Date().toISOString(), DEFAULT_TIMEZONE),
    lines: [{ id: 'l1', productId: 'p1', variantSize: '30ml', liveQty: 7, direction: 'in', qty: 1, reasonCode: 'found' }],
  }
  const send = async () => {
    const render = form({ draft: draft as never })
    const actions = find(render(), PageHeader)!.props.actions
    const buttons: Array<Record<string, unknown>> = []
    const walk = (n: unknown) => {
      if (Array.isArray(n)) return n.forEach(walk)
      if (!n || typeof n !== 'object' || !('props' in n)) return
      const el = n as { props: Record<string, unknown> }
      if (el.props.children === 'Kirim') buttons.push(el.props)
      Object.values(el.props).forEach(walk)
    }
    walk(actions)
    ;(buttons[0].onClick as () => void)()
    await Promise.resolve()
    return h.asked.at(-1)
  }

  it('does not promise direct posting while the approval setting is unknown', async () => {
    answer({ ...fine, getAppSettings: { error: 'gangguan' } })
    expect(await send()).toBe('Dokumen dikirim. Bila perlu persetujuan, stok berubah setelah disetujui.')
  })

  it('says it posts directly when the setting is off', async () => {
    expect(await send()).toBe('Dokumen dikirim dan langsung diposting. Stok berubah sekarang.')
  })
})
