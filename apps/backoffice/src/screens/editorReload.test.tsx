import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { answer, retry } from '../testing/loadStates'
import { mount } from '../testing/hookHarness'

const h = vi.hoisted(() => ({ fail: true, standIn: false }))
vi.mock('react', async (orig) => {
  const real = await orig<typeof import('react')>()
  const { hooks } = await import('../testing/hookHarness')
  const either = (name: keyof typeof hooks) => (...args: unknown[]) =>
    ((h.standIn ? hooks[name] : real[name]) as (...a: unknown[]) => unknown)(...args)
  return { ...real, useState: either('useState'), useEffect: either('useEffect'), useMemo: either('useMemo'), useRef: either('useRef') }
})
const product = { id: 'p1', name: 'Melati', variants: [], images: [], isActive: true, isFeatured: false }
vi.mock('../api', () => ({
  api: {
    getProduct: () => (h.fail ? Promise.reject(new Error('gangguan')) : Promise.resolve(product)),
    getProductOutletConfig: () => Promise.resolve([]),
  },
}))
vi.mock('../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../testing/loadStates')).polled }))
vi.mock('../ui/Button', async () => ({ Button: (await import('../testing/loadStates')).Button }))
vi.mock('../lib/productCatalogue', () => ({ productCatalogue: {}, activeProducts: () => [] }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }))
vi.mock('../lib/router/useRoute', () => ({ useRoute: () => ({ path: ['inventori'], query: {} }) }))
vi.mock('../lib/router/useScreenTabs', () => ({ useScreenTabs: () => ({ tabs: [{ key: 'barangMasuk', label: 'Barang Masuk' }], tab: 'barangMasuk', setTab: () => {} }) }))
vi.mock('./inventory/GoodsReceiptsList', () => ({ GoodsReceiptsList: () => <p>daftar</p> }))

import Inventori from './Warehouses'
import { useProductEditor } from './products/useProductEditor'
import { useRecordEditor } from './promotions/useRecordEditor'

const settled = () => new Promise((done) => setTimeout(done))

beforeEach(() => {
  h.fail = true
  h.standIn = false
  answer({})
})

describe('a record that did not load into its editor', () => {
  it('loads again for a promotion or a code', async () => {
    h.standIn = true
    const args = {
      recordId: 'r1', fetchAll: () => (h.fail ? Promise.reject(new Error('gangguan')) : Promise.resolve([{ id: 'r1' }])),
      toInput: () => ({ name: 'x' }), empty: () => ({ name: '' }), create: async () => {}, update: async () => {},
      problemsOf: () => [], onSaved: () => {}, saveFailure: 'Gagal disimpan.', loadFailure: 'Promosi gagal dimuat.',
    }
    const render = mount(() => useRecordEditor(args))
    render()
    await settled()
    expect(render()).toMatchObject({ load: 'failed', loadError: 'Promosi gagal dimuat. gangguan' })
    h.fail = false
    render().reload()
    render()
    await settled()
    expect(render()).toMatchObject({ load: 'ready', loadError: null, form: { name: 'x' } })
  })

  it('loads again for a product', async () => {
    h.standIn = true
    const render = mount(() => useProductEditor({ productId: 'p1', recipesEnabled: false, onSaved: async () => {} }))
    render()
    await settled()
    expect(render()).toMatchObject({ load: 'failed', loadError: 'Produk gagal dimuat. gangguan' })
    h.fail = false
    render().reload()
    render()
    await settled()
    expect(render()).toMatchObject({ load: 'ready', loadError: null, form: { name: 'Melati' } })
  })
})

describe('Inventori without its settings', () => {
  it('says that parts may be missing and offers to try again', () => {
    answer({ getAppSettings: { error: 'gangguan' } })
    const html = renderToStaticMarkup(<Inventori />)
    expect(html).toContain('Pengaturan Inventori gagal dimuat. Beberapa bagian mungkin belum tampil. gangguan')
    expect(retry()).toEqual(['getAppSettings'])
  })

  it('says nothing while the last answer is there', () => {
    answer({ getAppSettings: { data: {}, error: 'gangguan' } })
    expect(renderToStaticMarkup(<Inventori />)).not.toContain('Pengaturan Inventori gagal dimuat.')
  })
})
