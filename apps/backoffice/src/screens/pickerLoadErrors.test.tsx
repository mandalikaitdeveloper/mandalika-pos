import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { answer, retry } from '../testing/loadStates'

vi.mock('../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../testing/loadStates')).polled }))
vi.mock('../ui/Button', async () => ({ Button: (await import('../testing/loadStates')).Button }))
vi.mock('../api', () => ({ api: {} }))
vi.mock('../lib/productCatalogue', () => ({ productCatalogue: {}, activeProducts: () => [] }))
// The panel is rendered in place, so that what it shows is in the markup.
vi.mock('../ui/SlideOver', () => ({
  SlideOver: Object.assign(({ children, footer }: { children: unknown; footer?: unknown }) => <section>{children as never}{footer as never}</section>,
    { Footer: ({ children }: { children: unknown }) => <>{children as never}</> }),
}))

import { RecipeIngredientPicker } from './recipes/RecipeIngredientPicker'
import { PromoFormSlideOver, type PromoFormSlideOverProps } from './promotions/PromoFormSlideOver'
import { CodeFormSlideOver, type CodeFormSlideOverProps } from './promotions/CodeFormSlideOver'
import { DiscountCodeBatchModal } from './promotions/DiscountCodeBatchModal'
import { EMPTY_PROMO } from './promotions/promotionForm'
import { EMPTY_BATCH, EMPTY_CODE } from './promotions/discountCodeForm'
import { OutletFormModal } from './inventory/OutletFormModal'

vi.mock('../ui/Modal', () => ({ Modal: ({ children }: { children: unknown }) => <div>{children as never}</div> }))
vi.mock('../ui/ConfirmDialog', () => ({ ConfirmDialog: () => null, useConfirm: () => async () => ({ confirmed: false }) }))
vi.mock('../ui/Toast', () => ({ useToast: () => () => {} }))
vi.mock('../lib/useUnsavedChanges', () => ({ useUnsavedChanges: () => {} }))

beforeEach(() => answer({}))

describe('the ingredient picker of a recipe', () => {
  const picker = () => renderToStaticMarkup(<RecipeIngredientPicker excludeIds={[]} onPick={() => {}} />)

  it('says the list did not load instead of saying nothing matches', () => {
    answer({ loadAllIngredients: { error: 'gangguan' }, listIngredientCategories: { data: [] } })
    const html = picker()
    expect(html).toContain('Daftar bahan gagal dimuat. gangguan')
    expect(html).not.toContain('Tidak ada bahan cocok.')
    expect(retry()).toEqual(['loadAllIngredients'])
  })

  it('is loading, not empty, before the list has answered', () => {
    const html = picker()
    expect(html).toContain('Memuat bahan…')
    expect(html).not.toContain('Tidak ada bahan cocok.')
  })

  it('says when only the categories did not load', () => {
    answer({ loadAllIngredients: { data: [] }, listIngredientCategories: { error: 'gangguan' } })
    const html = picker()
    expect(html).toContain('Daftar kategori bahan gagal dimuat. gangguan')
    expect(html).toContain('Tidak ada bahan cocok.')
    expect(retry()).toEqual(['listIngredientCategories'])
  })
})

const pressed: string[] = []
const press = (name: string) => () => { pressed.push(name) }

describe('the promotion editor', () => {
  const render = (over: Partial<PromoFormSlideOverProps>) => {
    answer({})
    pressed.length = 0
    return renderToStaticMarkup(
      <PromoFormSlideOver editing storedType="bundle_discount" load="ready" loadError={null} form={{ ...EMPTY_PROMO, type: 'bundle_discount', outletIds: ['o1'] }} setForm={() => {}}
        products={[]} productsState="ready" outlets={[]} outletsState="ready" bundleState="ready" dirty={false} busy={false} err={null}
        problems={[]} saveBlocked={false} onSave={() => {}} onClose={() => {}} onRetryLoad={press('record')}
        onRetryProducts={press('products')} onRetryOutlets={press('outlets')} onRetryBundle={press('bundle')} {...over} />,
    )
  }

  it.each([
    [{ productsState: 'failed' }, 'Daftar produk gagal dimuat.', 'products'],
    [{ outletsState: 'failed' }, 'Daftar outlet gagal dimuat.', 'outlets'],
    [{ bundleState: 'failed' }, 'Daftar lini dan ukuran bundle gagal dimuat.', 'bundle'],
    [{ load: 'failed', loadError: 'Promosi gagal dimuat. gangguan' }, 'Promosi gagal dimuat. gangguan', 'record'],
  ] as const)('names what did not load and tries it again: %o', (over, message, name) => {
    expect(render(over)).toContain(message)
    retry()
    expect(pressed).toEqual([name])
  })

  it('offers no retry for a promotion that is gone', () => {
    expect(render({ load: 'missing', loadError: 'Data tidak ditemukan.' })).not.toContain('Coba lagi')
  })

  const saveOff = /<button type="button" disabled="">Simpan<\/button>/
  const percentage = { ...EMPTY_PROMO, name: 'Diskon 20', value: 20 }

  it.each([
    [{ outletsState: 'loading' }],
    [{ outletsState: 'failed' }],
    [{ productsState: 'loading' }],
    [{ productsState: 'failed' }],
    [{ productsState: 'failed', form: { ...percentage, type: 'buy_x_get_y' } }],
    [{ bundleState: 'loading', form: { ...percentage, type: 'bundle_discount' } }],
    [{ bundleState: 'failed', form: { ...percentage, type: 'bundle_discount' } }],
  ] as const)('holds Simpan of a new promotion while a list it chooses from is missing: %o', (over) => {
    expect(render({ editing: false, storedType: null, form: percentage, ...over })).toMatch(saveOff)
  })

  it.each([
    [{}],
    // Lists this jenis does not choose from, or where an empty choice is refused anyway.
    [{ bundleState: 'failed' }],
    [{ productsState: 'failed', form: { ...percentage, type: 'tiered' } }],
    [{ productsState: 'failed', form: { ...percentage, type: 'bundle_discount' } }],
    // A stored promotion keeps what it has.
    [{ editing: true, outletsState: 'failed', productsState: 'failed', bundleState: 'failed', form: { ...percentage, type: 'bundle_discount' } }],
    // Changed to a jenis that does not choose from the missing list.
    [{ editing: true, storedType: 'percentage', productsState: 'failed', form: { ...percentage, type: 'tiered' } }],
  ] as const)('leaves Simpan on otherwise: %o', (over) => {
    const html = render({ editing: false, form: percentage, ...over })
    expect(html).toContain('>Simpan</button>')
    expect(html).not.toMatch(saveOff)
  })

  // The new jenis starts with an empty choice, and empty means all.
  it.each([
    [{ productsState: 'failed', form: { ...percentage, type: 'buy_x_get_y' } }, 'Daftar produk gagal dimuat. Perubahan jenis belum bisa disimpan.'],
    [{ bundleState: 'failed', form: { ...percentage, type: 'bundle_discount' } }, 'Daftar lini dan ukuran bundle gagal dimuat. Perubahan jenis belum bisa disimpan.'],
  ] as const)('holds Simpan of a stored promotion whose jenis was changed while its list is missing: %o', (over, message) => {
    const html = render({ editing: true, storedType: 'percentage', ...over })
    expect(html).toMatch(saveOff)
    expect(html).toContain(message)
    expect(html).not.toContain('tidak diubah')
  })

  it.each([
    [{ outletsState: 'failed' }, 'Daftar outlet gagal dimuat. Promosi baru belum bisa disimpan.'],
    [{ productsState: 'failed' }, 'Daftar produk gagal dimuat. Promosi baru belum bisa disimpan.'],
    [{ bundleState: 'failed', form: { ...percentage, type: 'bundle_discount' } }, 'Daftar lini dan ukuran bundle gagal dimuat. Promosi baru belum bisa disimpan.'],
  ] as const)('does not speak of an unchanged choice on a new promotion: %o', (over, message) => {
    const html = render({ editing: false, form: percentage, ...over })
    expect(html).toContain(message)
    expect(html).not.toContain('tidak diubah')
  })
})

describe('the discount code forms without the promotion list', () => {
  const code = (over: Partial<CodeFormSlideOverProps>) => renderToStaticMarkup(
    <CodeFormSlideOver editing load="ready" loadError={null} form={{ ...EMPTY_CODE, promotionId: 'p1' }} setForm={() => {}} promotions={[]}
      promotionsError={null} onRetryPromotions={press('promotions')} onRetryLoad={press('record')} customerName="" onCustomerChange={() => {}}
      dirty={false} busy={false} err={null} problems={[]} saveBlocked={false} onSave={() => {}} onClose={() => {}} {...over} />,
  )

  it('say so, keep the chosen link and try again', () => {
    answer({})
    pressed.length = 0
    const html = code({ promotionsError: 'gangguan' })
    expect(html).toContain('Daftar promosi gagal dimuat. gangguan')
    expect(html).toMatch(/<option value="p1"[^>]*selected/)
    retry()
    expect(pressed).toEqual(['promotions'])
  })

  it('try the code itself again when it did not load', () => {
    answer({})
    pressed.length = 0
    expect(code({ load: 'failed', loadError: 'Kode diskon gagal dimuat.' })).toContain('Kode diskon gagal dimuat.')
    retry()
    expect(pressed).toEqual(['record'])
  })

  it('say so in the batch dialog', () => {
    answer({})
    pressed.length = 0
    const html = renderToStaticMarkup(
      <DiscountCodeBatchModal open busy={false} form={EMPTY_BATCH} setForm={() => {}} promotions={[]} promotionsError="gangguan"
        onRetryPromotions={press('promotions')} onGenerate={() => {}} onClose={() => {}} />,
    )
    expect(html).toContain('Daftar promosi gagal dimuat. gangguan')
    retry()
    expect(pressed).toEqual(['promotions'])
  })
})

describe('the lead time of the company on the outlet form', () => {
  const form = () => renderToStaticMarkup(<OutletFormModal editing={null} onClose={() => {}} onDone={() => {}} />)

  it('is not named while unknown, and a failed load can be tried again', () => {
    answer({ getAppSettings: { error: 'gangguan' } })
    const html = form()
    expect(html).toContain('Kosongkan untuk mengikuti perusahaan.')
    expect(html).not.toContain('(3 hari)')
    expect(html).toContain('Lead time perusahaan gagal dimuat. gangguan')
    expect(retry()).toEqual(['getAppSettings'])
  })

  it('is three days for a company that set none', () => {
    answer({ getAppSettings: { data: {} } })
    expect(form()).toContain('mengikuti perusahaan (3 hari).')
  })
})
