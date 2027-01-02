import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@mandalika/api'
import { find, mount } from '../../testing/hookHarness'

// No DOM here: the form runs on the small hook stand-in.
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  ...(await import('../../testing/hookHarness')).hooks,
}))
const api = vi.hoisted(() => ({ createTransfer: vi.fn() }))
vi.mock('../../api', () => ({ api }))
const guard = vi.hoisted(() => ({ ref: { current: false }, calls: [] as unknown[][] }))
vi.mock('../../hooks/useStockDocumentGuard', () => ({
  useStockDocumentGuard: (...args: unknown[]) => {
    guard.calls.push(args)
    return guard.ref
  },
}))
const rows = [{ productId: 'p1', productName: 'Parfum A', variantSize: '30ml', stock: 40 }]
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: () => ({ data: { source: 'warehouse:w1', rows }, error: null, loading: false, refetch: async () => {} }),
}))

import { Select, Textarea } from '../../ui/Field'
import { PageHeader } from '../../ui/PageHeader'
import { TransferForm } from './TransferForm'

type El = { type: unknown; props: Record<string, unknown> }
const every = (node: unknown, match: (el: El) => boolean): El[] => {
  if (Array.isArray(node)) return node.flatMap((n) => every(n, match))
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [...(match(el) ? [el] : []), ...every(Object.values(el.props), match)]
}
const texts = (node: unknown): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(texts).join('')
  if (!node || typeof node !== 'object' || !('props' in node)) return ''
  return texts((node as El).props.children)
}

const newForm = (onCreated: (id: string) => void = () => {}) => {
  const render = mount(() => TransferForm({
    outlets: [{ id: 'o1', name: 'Outlet Satu' }] as never, warehouses: [{ id: 'w1', name: 'Pusat' }] as never,
    access: { wide: true, outletIds: [] }, onCancel: () => {}, onCreated,
  }))
  const change = (match: (el: El) => boolean, value: string) =>
    (every(render(), match)[0].props.onChange as (e: unknown) => void)({ target: { value } })
  const pick = (label: string, value: string) => change((el) => el.type === Select && el.props.label === label, value)
  const qty = (value: string) => change((el) => el.props['aria-label'] === 'Qty kirim Parfum A 30ml', value)
  const note = (value: string) => change((el) => el.type === Textarea, value)
  const fill = () => {
    pick('Sumber', 'warehouse:w1')
    pick('Tujuan', 'outlet:o1')
    qty('2')
  }
  const actions = () => every(find(render(), PageHeader)!.props.actions, (el) => typeof el.props.onClick === 'function')
  const save = () => (actions().at(-1)!.props.onClick as () => Promise<void>)()
  const back = () => actions()[0].props
  const alert = () => texts(every(render(), (el) => el.props.role === 'alert').at(-1))
  return { pick, qty, note, fill, save, back, alert, render }
}

const keys = () => api.createTransfer.mock.calls.map((c) => c[1] as string)
const lastGuard = () => guard.calls.at(-1)!

beforeEach(() => {
  api.createTransfer.mockReset()
  guard.ref.current = false
  guard.calls.length = 0
})

describe('Simpan Draft of a new transfer', () => {
  it('sends once for two presses before the screen has redrawn, and opens the way before it leaves', async () => {
    let answer!: (v: { id: string }) => void
    api.createTransfer.mockReturnValue(new Promise((done) => { answer = done }))
    const opened: Array<[string, boolean]> = []
    const form = newForm((id) => opened.push([id, guard.ref.current]))
    form.fill()
    const first = form.save()
    const second = form.save()
    form.render()
    expect(form.back().disabled).toBe(true)
    answer({ id: 't1' })
    await Promise.all([first, second])
    expect(api.createTransfer).toHaveBeenCalledTimes(1)
    expect(keys()[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(opened).toEqual([['t1', true]])
  })

  it('keeps the key after an unknown result and says what to do', async () => {
    api.createTransfer.mockRejectedValueOnce(new ApiError(503, 'Server sibuk')).mockResolvedValueOnce({ id: 't1' })
    const form = newForm()
    form.fill()
    await form.save()
    expect(form.alert()).toContain('tekan Simpan Draft lagi')
    expect(lastGuard()[1]).toBe(true)
    expect(lastGuard()[3]).toContain('mungkin sudah tersimpan')
    await form.save()
    expect(keys()).toEqual([keys()[0], keys()[0]])
    expect(api.createTransfer.mock.calls[1][0]).toEqual(api.createTransfer.mock.calls[0][0])
  })

  it('still asks after an unknown result when the form is emptied', async () => {
    api.createTransfer.mockRejectedValueOnce(new ApiError(503, 'Server sibuk'))
    const form = newForm()
    form.fill()
    await form.save()
    form.qty('')
    form.render()
    expect(lastGuard()[1]).toBe(true)
    expect(lastGuard()[3]).toContain('mungkin sudah tersimpan')
  })

  it('stays unknown when a later send is refused without saying what happened to the first', async () => {
    api.createTransfer.mockRejectedValueOnce(new ApiError(503, 'Server sibuk'))
      .mockRejectedValueOnce(new ApiError(429, 'Terlalu banyak permintaan'))
    const form = newForm()
    form.fill()
    await form.save()
    await form.save()
    expect(form.alert()).toContain('Terlalu banyak permintaan')
    expect(form.alert()).toContain('tekan Simpan Draft lagi')
    form.qty('')
    form.render()
    expect(lastGuard()[1]).toBe(true)
    expect(lastGuard()[3]).toContain('mungkin sudah tersimpan')
    expect(keys()[0]).toBe(keys()[1])
  })

  it('asks before leaving when only a note is typed', () => {
    const form = newForm()
    form.note('Kirim besok')
    form.render()
    expect(lastGuard()[1]).toBe(true)
  })

  it('asks nothing before something is typed, and stays free to save after an incomplete form', async () => {
    api.createTransfer.mockResolvedValue({ id: 't1' })
    const form = newForm()
    form.pick('Sumber', 'warehouse:w1')
    form.render()
    expect(lastGuard().slice(0, 3)).toEqual(['transfer', false, false])
    await form.save()
    expect(api.createTransfer).not.toHaveBeenCalled()
    form.fill()
    form.render()
    expect(lastGuard()[1]).toBe(true)
    expect(lastGuard()[3]).toBeUndefined()
    await form.save()
    expect(api.createTransfer).toHaveBeenCalledTimes(1)
  })

  it('uses another key on a newly opened form', async () => {
    api.createTransfer.mockResolvedValue({ id: 't1' })
    for (let i = 0; i < 2; i++) {
      const form = newForm()
      form.fill()
      await form.save()
    }
    expect(keys()[0]).not.toBe(keys()[1])
  })
})
