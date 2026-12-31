// A product editor whose outlet prices did not load: it says so, loads only them again, and keeps them on sizes
// renamed meanwhile.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ApiError, type ProductVariant } from '@mandalika/api'
import { mount } from '../../testing/hookHarness'

const h = vi.hoisted(() => ({
  standIn: false,
  getProduct: vi.fn(),
  getConfig: vi.fn(),
}))
vi.mock('react', async (orig) => {
  const real = await orig<typeof import('react')>()
  const { hooks } = await import('../../testing/hookHarness')
  const either = (name: keyof typeof hooks) => (...args: unknown[]) =>
    ((h.standIn ? hooks[name] : real[name]) as (...a: unknown[]) => unknown)(...args)
  return { ...real, useState: either('useState'), useEffect: either('useEffect'), useMemo: either('useMemo'), useRef: either('useRef') }
})
vi.mock('../../api', () => ({
  api: { getProduct: (id: string) => h.getProduct(id), getProductOutletConfig: (id: string) => h.getConfig(id) },
}))

import { OutletConfigSection } from './OutletConfigSection'
import { renameMatrix } from './productSave'
import { useProductEditor } from './useProductEditor'

const variant = (id: string | undefined, size: string) => ({ id, size, price: 1000, sku: size, stock: 0 }) as ProductVariant
const row = (price: number) => ({ price, available: true })

describe('renameMatrix', () => {
  it('keeps the price of a renamed size', () => {
    const out = renameMatrix({ 'o1|30ml': row(9), 'o1|50ml': row(12) }, [variant('a', '30ml'), variant('b', '50ml')], [variant('a', '35ml'), variant('b', '50ml')])
    expect(out).toEqual({ 'o1|35ml': row(9), 'o1|50ml': row(12) })
  })

  it('follows two sizes that swapped names', () => {
    const out = renameMatrix({ 'o1|30ml': row(9), 'o1|50ml': row(12) }, [variant('a', '30ml'), variant('b', '50ml')], [variant('a', '50ml'), variant('b', '30ml')])
    expect(out).toEqual({ 'o1|50ml': row(9), 'o1|30ml': row(12) })
  })

  it('gives the name of a removed size to the one renamed into it', () => {
    const out = renameMatrix({ 'o1|30ml': row(9), 'o1|50ml': row(12) }, [variant('a', '30ml'), variant('b', '50ml')], [variant('a', '50ml')])
    expect(out).toEqual({ 'o1|50ml': row(9) })
  })

  it('keeps the price of a size removed and typed in again', () => {
    const off = { price: 9, available: false }
    expect(renameMatrix({ 'o1|30ml': off }, [variant('a', '30ml')], [variant(undefined, '30ml')])).toEqual({ 'o1|30ml': off })
  })

  it('leaves a new size under an old name without the price that moved on', () => {
    const out = renameMatrix({ 'o1|30ml': row(9) }, [variant('a', '30ml')], [variant('a', '35ml'), variant(undefined, '30ml')])
    expect(out).toEqual({ 'o1|35ml': row(9) })
  })
})

describe('the outlet prices that did not load', () => {
  const section = (failed: boolean) => renderToStaticMarkup(
    <OutletConfigSection variants={[variant('a', '30ml')]} ocfgLoading={false} ocfgFailed={failed} onRetry={() => {}} ocfgOutlets={[]}
      ocGet={() => ({ price: null, available: true })} ocSet={() => {}} setOutletAllAvailable={() => {}} basePriceOf={() => 0}
      ocCollapsed={{}} setOcCollapsed={() => {}} />,
  )

  it('are reported, with a way to try again, not as "no outlet"', () => {
    const html = section(true)
    expect(html).toContain('Harga per outlet gagal dimuat. Menyimpan produk tidak mengubahnya.')
    expect(html).toContain('Coba lagi')
    expect(html).not.toContain('Tidak ada outlet aktif.')
  })

  it('an answer without outlets still says there is none', () => {
    expect(section(false)).toContain('Tidak ada outlet aktif.')
  })
})

describe('loading the outlet prices again', () => {
  const product = { id: 'p1', name: 'Parfum A', brand: '', categoryId: 'c', isActive: true, isFeatured: false, variants: [variant('a', '30ml')] }
  const config = [{ outletId: 'o1', outletName: 'Outlet Satu', variantSize: '30ml', price: 9, available: true }]
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0))
  const open = async () => {
    const render = mount(() => useProductEditor({ productId: 'p1', recipesEnabled: false, onSaved: () => {} }))
    render()
    await flush()
    return render
  }

  beforeEach(() => {
    h.standIn = true
    h.getProduct.mockReset().mockResolvedValue(product)
    h.getConfig.mockReset().mockRejectedValue(new ApiError(500, 'gangguan'))
  })

  it('loads only the matrix and leaves the form unchanged', async () => {
    const render = await open()
    expect(render().ocfgFailed).toBe(true)
    h.getConfig.mockResolvedValue(config)
    await render().retryOutletConfig()
    const editor = render()
    expect(h.getProduct).toHaveBeenCalledTimes(1)
    expect(editor.ocfgFailed).toBe(false)
    expect(editor.ocGet('o1', '30ml').price).toBe(9)
    expect(editor.dirty).toBe(false)
  })

  it('keeps what was typed, and the price of a size renamed meanwhile', async () => {
    const render = await open()
    render().updVariant(0, 'size', '35ml')
    h.getConfig.mockResolvedValue(config)
    await render().retryOutletConfig()
    const editor = render()
    expect(editor.form.variants[0].size).toBe('35ml')
    expect(editor.ocGet('o1', '35ml').price).toBe(9)
    expect(editor.dirty).toBe(true)
  })

  it('keeps the price of a size removed and added again meanwhile', async () => {
    const render = await open()
    render().removeVariant(0)
    render().addVariant()
    render().updVariant(0, 'size', '30ml')
    h.getConfig.mockResolvedValue([{ ...config[0], available: false }])
    await render().retryOutletConfig()
    expect(render().ocGet('o1', '30ml')).toEqual({ price: 9, available: false })
  })

  it('still counts a changed name as unsaved', async () => {
    const render = await open()
    render().setForm((f) => ({ ...f, name: 'Parfum B' }))
    h.getConfig.mockResolvedValue(config)
    await render().retryOutletConfig()
    expect(render().form.name).toBe('Parfum B')
    expect(render().dirty).toBe(true)
  })

  it('stays failed, and can be tried once more, when it fails again', async () => {
    const render = await open()
    await render().retryOutletConfig()
    expect(render().ocfgFailed).toBe(true)
    h.getConfig.mockResolvedValue(config)
    await render().retryOutletConfig()
    expect(render().ocfgFailed).toBe(false)
  })

  it('says nothing to a user who may not read them', async () => {
    h.getConfig.mockRejectedValue(new ApiError(403, 'missing permission'))
    const render = await open()
    expect(render().ocfgFailed).toBe(false)
  })
})
