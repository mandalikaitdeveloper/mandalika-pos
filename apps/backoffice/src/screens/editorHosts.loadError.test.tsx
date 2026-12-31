// What the editor hosts and the code list hand on when a list behind them could not load.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { answer, refetched, retry } from '../testing/loadStates'

const h = vi.hoisted(() => ({
  fetchers: [] as Array<() => Promise<unknown>>,
  props: {} as Record<string, Record<string, unknown>>,
  row: null as { type: string } | null,
  reload: () => {},
  seen: (name: string) => (props: Record<string, unknown>) => {
    h.props[name] = props
    return null
  },
}))
vi.mock('../hooks/usePolledQuery', async () => {
  const { polled } = await import('../testing/loadStates')
  return { usePolledQuery: (fetcher: () => Promise<unknown>) => { h.fetchers.push(fetcher); return polled(fetcher) } }
})
vi.mock('../ui/Button', async () => ({ Button: (await import('../testing/loadStates')).Button }))
vi.mock('../hooks/useCachedList', () => ({ useCachedList: () => ({ data: [], error: null, refetch: async () => {} }) }))
vi.mock('../api', () => ({ api: { getBundleSettings: async () => ({ data: {} }) } }))
vi.mock('../lib/productCatalogue', () => ({ productCatalogue: {}, activeProducts: () => [] }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }))
vi.mock('../ui/ConfirmDialog', () => ({ useConfirm: () => async () => ({ confirmed: false }) }))
vi.mock('../ui/Toast', () => ({ useToast: () => () => {} }))
vi.mock('../lib/useUnsavedChanges', () => ({ useUnsavedChanges: () => {} }))
const editor = () => ({ load: 'failed', loadError: 'gagal', reload: h.reload, form: {}, setForm: () => {}, dirty: false, busy: false, err: null, problems: [], shownProblems: [], row: h.row, save: () => {} })
vi.mock('./promotions/useRecordEditor', () => ({ useRecordEditor: () => editor() }))
vi.mock('./promotions/useEditorLeave', () => ({ useLeave: () => ({ answeredRef: { current: false }, leave: () => {} }), useEditorGuard: () => () => {} }))
vi.mock('./products/useProductEditor', () => ({ useProductEditor: (args: Record<string, unknown>) => { h.props.productEditor = args; return editor() } }))
vi.mock('./promotions/PromoFormSlideOver', () => ({ PromoFormSlideOver: h.seen('promo') }))
vi.mock('./promotions/CodeFormSlideOver', () => ({ CodeFormSlideOver: h.seen('code') }))
vi.mock('./products/ProductFormSlideOver', () => ({ ProductFormSlideOver: h.seen('product') }))
vi.mock('./recipes/RecipeSlideOver', () => ({ RecipeSlideOver: () => null }))
vi.mock('./promotions/usePromoList', () => ({
  usePromoList: () => ({ state: { q: '', jenis: '', status: '', hal: 1, per: 25, ubah: '', baru: false }, rows: [], total: 0, loaded: true, setOverlay: () => {}, refetch: async () => {} }),
}))
vi.mock('./promotions/useRowDelete', () => ({ useRowDelete: () => ({ target: null }) }))
vi.mock('./promotions/useStatusToggle', () => ({
  useStatusToggle: () => ({ busyIds: new Set() }), confirmActivation: () => {}, confirmBatchActivation: () => {}, batchNeedsConfirm: () => false, needsActivationConfirm: () => false, wasActiveNow: () => {},
}))
vi.mock('./promotions/PromoListFilters', () => ({ PromoListFilters: () => null }))
vi.mock('./promotions/DiscountCodeBatchModal', () => ({ DiscountCodeBatchModal: h.seen('batch') }))
vi.mock('./products/DeleteConfirmDialog', () => ({ DeleteConfirmDialog: () => null }))
vi.mock('../ui/PageHeader', () => ({ PageHeader: () => null }))
vi.mock('../ui/Pagination', () => ({ Pagination: () => null }))

import { PromotionEditorHost } from './promotions/PromotionEditorHost'
import { CodeEditorHost } from './promotions/CodeEditorHost'
import { CodesTab } from './promotions/CodesTab'
import { CodesTable } from './promotions/CodesTable'
import { ProductEditorHost } from './products/ProductEditorHost'

const call = (name: string, prop: string) => (h.props[name][prop] as () => void)()

beforeEach(() => {
  answer({})
  h.fetchers = []
  h.props = {}
  h.row = null
})

describe('the lists of the promotion editor', () => {
  const host = () => renderToStaticMarkup(<PromotionEditorHost promoId={null} closeEditor={() => {}} refetchList={async () => {}} />)

  it('are failed when they never loaded, and each retry loads its own list', () => {
    answer({ listOutlets: { error: 'gangguan' }, getBundleSettings: { error: 'gangguan' } })
    host()
    expect(h.props.promo).toMatchObject({ outletsState: 'failed', bundleState: 'failed', productsState: 'ready' })
    refetched.length = 0
    call('promo', 'onRetryOutlets')
    expect(refetched).toEqual(['listOutlets'])
  })

  it('come with the jenis as stored, so that a changed one can wait for them', () => {
    host()
    expect(h.props.promo.storedType).toBeNull()
    h.row = { type: 'percentage' }
    host()
    expect(h.props.promo.storedType).toBe('percentage')
  })

  it('stay usable when a later load fails', () => {
    answer({ listOutlets: { data: [], error: 'gangguan' } })
    host()
    expect(h.props.promo).toMatchObject({ outletsState: 'ready', bundleState: 'loading' })
  })

  it('take no half answer for the bundle settings', async () => {
    host()
    const bundle = h.fetchers.find((f) => String(f).includes('getBundleSettings'))!
    await expect(bundle()).rejects.toThrow('Jawaban server tidak lengkap.')
  })
})

describe('the code editor', () => {
  it('passes on that the promotions did not load, and loads the code itself again', () => {
    answer({ listPromotions: { error: 'gangguan' } })
    h.reload = vi.fn()
    renderToStaticMarkup(<CodeEditorHost codeId="c1" closeEditor={() => {}} refetchList={async () => {}} />)
    expect(h.props.code.promotionsError).toBe('gangguan')
    call('code', 'onRetryLoad')
    expect(h.reload).toHaveBeenCalledTimes(1)
  })
})

describe('the code list without the promotion list', () => {
  it('says so, above the list and in the batch dialog, and tries again', () => {
    answer({ listPromotions: { error: 'gangguan' } })
    const html = renderToStaticMarkup(<CodesTab tabs={null} />)
    expect(html).toContain('Daftar promosi gagal dimuat. gangguan')
    expect(h.props.batch.promotionsError).toBe('gangguan')
    expect(retry()).toEqual(['listPromotions'])
  })

  it('does not name a linked promotion by its id', () => {
    const none = () => {}
    const row = { id: 'c1', code: 'HEMAT', type: 'fixed', value: 1000, usageCount: 0, isActive: true, promotionId: 'promo-id-1' }
    const html = renderToStaticMarkup(
      <CodesTable rows={[row as never]} promotions={[]} today="2027-01-01" loading={false} onToggle={none} onEdit={none} onCopy={none} onDelete={none} />,
    )
    expect(html).toContain('Tertaut: —')
    expect(html).not.toContain('promo-id-1')
  })
})

describe('the product editor', () => {
  const host = () => renderToStaticMarkup(<ProductEditorHost productId="p1" categories={[]} closeEditor={() => {}} refetchList={async () => {}} />)

  it('loads the product again on request', () => {
    h.reload = vi.fn()
    host()
    call('product', 'onRetryLoad')
    expect(h.reload).toHaveBeenCalledTimes(1)
  })

  it('offers recipes once the settings say they are on', () => {
    answer({ getAppSettings: { data: { recipesEnabled: true } } })
    host()
    expect(h.props.product.recipesEnabled).toBe(true)
    expect(h.props.productEditor.recipesEnabled).toBe(true)
  })
})
