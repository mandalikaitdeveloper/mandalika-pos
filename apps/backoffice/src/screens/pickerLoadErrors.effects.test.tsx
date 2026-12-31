import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'

// No DOM here: state and effects run on a small stand-in for React's hooks.
const h = vi.hoisted(() => {
  const state = { calls: [] as string[], fail: true, found: [] as unknown[], categories: [] as unknown[] }
  const read = (name: string, data: unknown) => () => {
    state.calls.push(name)
    return state.fail ? Promise.reject(new Error('gangguan')) : Promise.resolve(data)
  }
  return Object.assign(state, { read })
})
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  ...(await import('../testing/hookHarness')).hooks,
}))
vi.mock('../api', () => ({
  api: {
    listOutlets: h.read('listOutlets', [{ id: 'o', name: 'Outlet A', isActive: true }]),
    listWarehouses: h.read('listWarehouses', [{ id: 'w', name: 'Pusat', isActive: true }]),
    listIngredientCategories: () => h.read('listIngredientCategories', h.categories)(),
    getVariantRecipe: h.read('getVariantRecipe', null),
    listRecipeVersions: h.read('listRecipeVersions', []),
    lookupCustomers: (...args: unknown[]) => h.read('lookupCustomers', h.found)(...(args as [])),
  },
}))
vi.mock('../lib/loadAll', () => ({ loadAllIngredients: h.read('loadAllIngredients', []) }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }))
vi.mock('../ui/ConfirmDialog', () => ({ useConfirm: () => async () => ({ confirmed: false }), ConfirmDialog: () => null }))
vi.mock('./warehouses/useStockWriteGuard', () => ({ useStockWriteGuard: () => {} }))

import { Button } from '../ui/Button'
import { MessageStrip } from '../ui/MessageStrip'
import { mount } from '../testing/hookHarness'
import { CategoryManager } from './ingredients/CategoryManager'
import { IngredientAdjustModal } from './ingredients/IngredientAdjustModal'
import { IngredientFormModal } from './ingredients/IngredientFormModal'
import { IngredientGoodsInModal } from './ingredients/IngredientGoodsInModal'
import { IngredientTransferForm } from './ingredients/IngredientTransferForm'
import { useRecipe } from './recipes/useRecipe'
import { RecipeSlideOver } from './recipes/RecipeSlideOver'
import { CustomerPicker } from './promotions/CodeFormSlideOver'

type El = ReactElement<Record<string, unknown>>
const all = (node: unknown, pred: (el: El) => boolean): El[] => {
  if (Array.isArray(node)) return node.flatMap((n) => all(n, pred))
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [...(pred(el) ? [el] : []), ...all(el.props.children, pred)]
}
const strips = (tree: unknown) => all(tree, (el) => el.type === MessageStrip)
const words = (node: unknown): string => {
  if (Array.isArray(node)) return node.map(words).join('')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return node && typeof node === 'object' && 'props' in node ? words((node as El).props.children) : ''
}
const pressRetry = (tree: unknown) =>
  (all(strips(tree), (el) => el.type === Button && el.props.children === 'Coba lagi')[0].props.onClick as () => void)()
const settled = (ms = 0) => new Promise((done) => setTimeout(done, ms))
const type = (tree: unknown, label: string, value: string) =>
  (all(tree, (el) => el.props.label === label || el.props['aria-label'] === label)[0].props.onChange as (e: unknown) => void)({ target: { value } })

beforeEach(() => {
  h.calls = []
  h.fail = true
  h.categories = []
})

describe('the ingredient dialogs without their choices', () => {
  const none = () => {}

  it.each([
    ['Stok Masuk', () => IngredientGoodsInModal({ onClose: none, onDone: none }), 'Pemasok'],
    ['Penyesuaian', () => IngredientAdjustModal({ onClose: none, onDone: none }), 'Alasan *'],
    ['Transfer', () => IngredientTransferForm({ onClose: none, onCreated: none }), 'Catatan'],
  ])('%s says so, tries again and keeps what was typed', async (_, screen, field) => {
    const render = mount(screen as () => unknown)
    render()
    await settled()
    expect(words(strips(render()))).toContain('Data pilihan gagal dimuat. gangguan')
    type(render(), field, 'diketik')
    h.fail = false
    h.calls = []
    pressRetry(render())
    await settled()
    const tree = render()
    expect(h.calls).toContain('loadAllIngredients')
    expect(strips(tree)).toEqual([])
    expect(all(tree, (el) => el.props.value === 'diketik')).not.toHaveLength(0)
  })

  it('say nothing about lists they do not show', async () => {
    const render = mount(() => IngredientAdjustModal({ onClose: none, onDone: none, location: { kind: 'outlet', id: 'o', name: 'Outlet A' }, ingredientId: 'i1' }))
    render()
    await settled()
    expect(strips(render())).toEqual([])
  })

  it('the ingredient form keeps the stored category while the list is missing', async () => {
    const editing = { id: 'i1', name: 'Oil', unit: 'g', categoryId: 'c1', categoryName: 'Fragrance Oil', isActive: true }
    const render = mount(() => IngredientFormModal({ editing: editing as never, onClose: none, onDone: none }))
    render()
    await settled()
    expect(words(strips(render()))).toContain('Daftar kategori gagal dimuat. Kategori bahan ini tidak berubah. gangguan')
    expect(all(render(), (el) => el.type === 'option' && el.props.value === 'c1').map(words)).toEqual(['Fragrance Oil'])
    h.fail = false
    pressRetry(render())
    await settled()
    expect(strips(render())).toEqual([])
  })
})

describe('the stored category of an ingredient', () => {
  const editing = { id: 'i1', name: 'Oil', unit: 'g', categoryId: 'c1', categoryName: 'Fragrance Oil', isActive: true }
  const options = (tree: unknown) => all(tree, (el) => el.type === 'option' && el.props.value === 'c1').map(words)
  const open = async () => {
    const render = mount(() => IngredientFormModal({ editing: editing as never, onClose: () => {}, onDone: () => {} }))
    render()
    await settled()
    return render
  }

  it('can be chosen again after "Tanpa kategori" while the list is missing', async () => {
    const render = await open()
    type(render(), 'Kategori', '')
    expect(options(render())).toEqual(['Fragrance Oil'])
    expect(words(strips(render()))).toContain('Daftar kategori gagal dimuat.')
    expect(words(strips(render()))).not.toContain('tidak berubah')
    type(render(), 'Kategori', 'c1')
    expect(words(strips(render()))).toContain('Kategori bahan ini tidak berubah.')
  })

  it('is not offered again once it was deleted here, also when another choice was selected', async () => {
    h.fail = false
    h.categories = [{ id: 'c1', name: 'Fragrance Oil' }]
    const render = await open()
    type(render(), 'Kategori', '')
    const toggle = all(render(), (el) => el.type === 'button' && words(el) === 'Kelola kategori')[0]
    ;(toggle.props.onClick as () => void)()
    // What the panel reports after the delete.
    const panel = all(render(), (el) => el.type === CategoryManager)[0].props
    ;(panel.onCategoriesChange as (next: unknown[]) => void)([])
    expect(options(render())).toEqual([])
  })
})

describe('a recipe that did not load', () => {
  it('is not an empty recipe until a later try succeeds', async () => {
    const render = mount(() => useRecipe({ productId: 'p', variantId: 'v' }))
    render()
    await settled()
    expect(render()).toMatchObject({ loaded: false, loadFailed: true, err: 'gangguan' })
    h.fail = false
    void render().loadCurrent()
    await settled()
    expect(render()).toMatchObject({ loaded: true, loadFailed: false, err: null })
  })

  it('names no cost and takes no note while it is still loading', () => {
    const render = mount(() => RecipeSlideOver({ productId: 'p', variantId: 'v', variantLabel: 'x', onClose: () => {} }))
    expect(((render() as El).props.footer as El).props.disabled).toBe(true)
  })

  it('shows no lines, offers no save and tries again', async () => {
    const render = mount(() => RecipeSlideOver({ productId: 'p', variantId: 'v', variantLabel: 'x', onClose: () => {} }))
    render()
    await settled()
    const tree = render() as El
    expect(words(strips(tree))).toContain('Resep gagal dimuat. gangguan')
    expect(words(tree)).not.toContain('Belum ada bahan.')
    expect((tree.props.footer as El).props.disabled).toBe(true)
    expect(words(tree.props.footer)).not.toContain('Estimasi biaya bahan')
    h.fail = false
    h.calls = []
    pressRetry(tree)
    await settled()
    expect(h.calls).toEqual(['getVariantRecipe', 'listRecipeVersions'])
    expect(words(render())).toContain('Belum ada bahan.')
  })
})

describe('the customer search of a discount code', () => {
  it('says the search failed, not that nobody matches, and searches again', async () => {
    const render = mount(() => CustomerPicker({ form: {} as never, customerName: '', phoneOnly: false, onCustomerChange: () => {} }))
    type(render(), 'Cari pelanggan', 'rina')
    expect(words(render())).toContain('Mencari pelanggan…')
    await settled(300)
    expect(words(strips(render()))).toContain('Pencarian pelanggan gagal. gangguan')
    expect(words(render())).not.toContain('Tidak ada pelanggan cocok.')
    h.fail = false
    pressRetry(render())
    render()
    await settled(300)
    expect(h.calls).toEqual(['lookupCustomers', 'lookupCustomers'])
    expect(words(render())).toContain('Tidak ada pelanggan cocok.')
  })

  it('searches anew, without an old answer, for the same term after a pick was taken back', async () => {
    h.fail = false
    const form = {} as { customerId?: string }
    const render = mount(() => CustomerPicker({ form: form as never, customerName: 'Rina', phoneOnly: false, onCustomerChange: (id) => { form.customerId = id } }))
    h.found = [{ id: 'c1', name: 'Rina', phone: '08' }]
    type(render(), 'Cari pelanggan', 'rina')
    render()
    await settled(300)
    const row = all(render(), (el) => el.type === 'button' && words(el).includes('Rina'))[0]
    ;(row.props.onClick as () => void)()
    render()
    const clear = all(render(), (el) => el.props['aria-label'] === 'Hapus pelanggan terpilih')[0]
    ;(clear.props.onClick as () => void)()
    h.found = []
    type(render(), 'Cari pelanggan', 'rina')
    expect(words(render())).toContain('Mencari pelanggan…')
    expect(words(render())).not.toContain('Tidak ada pelanggan cocok.')
  })
})
