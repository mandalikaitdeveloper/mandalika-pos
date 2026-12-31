import { useCallback } from 'react'
import type { BundleSettings, Outlet, Promotion, PromotionInput } from '@mandalika/api'
import { api } from '../../api'
import { useCachedList } from '../../hooks/useCachedList'
import { usePolledQuery } from '../../hooks/usePolledQuery'
import { activeProducts, productCatalogue } from '../../lib/productCatalogue'
import { useConfirm } from '../../ui/ConfirmDialog'
import { bundleSizeList } from '../products/bundleSettings'
import { PromoFormSlideOver } from './PromoFormSlideOver'
import { EMPTY_PROMO, promotionProblems, promotionToInput } from './promotionForm'
import { useEditorGuard, useLeave } from './useEditorLeave'
import { useRecordEditor } from './useRecordEditor'
import { confirmActivation, needsActivationConfirm, wasActiveNow } from './useStatusToggle'

interface PromotionEditorHostProps {
  /** The promotion to edit, or null for a new one. */
  promoId: string | null
  /** Removes the overlay from the URL (replaces the entry, so Back does not reopen it). */
  closeEditor: () => void
  refetchList: () => Promise<unknown>
}

/** The lists behind the pickers change rarely. */
const PICKER_POLL_MS = 600_000

// Stable functions: the editor hook reads them once, at mount.
const fetchPromotions = () => api.listPromotions()
const emptyPromo = (): PromotionInput => ({ ...EMPTY_PROMO })
const createPromo = (input: PromotionInput) => api.createPromotion(input)
const updatePromo = (id: string, input: PromotionInput) => api.updatePromotion(id, input)

/** The pickers' data, read when the editor opens. Each list that did not load can be tried again by itself. */
function isBundleSettings(v: unknown): v is BundleSettings {
  const s = v as Partial<BundleSettings> | null | undefined
  return !!s && Array.isArray(s.standard) && Array.isArray(s.lines) && Array.isArray(s.linePrices)
}

/** A malformed reply must not crash the editor: only a complete settings object is used. */
const fetchBundleSettings = async (): Promise<BundleSettings> => {
  const { data } = await api.getBundleSettings()
  if (!isBundleSettings(data)) throw new Error('Jawaban server tidak lengkap.')
  return data
}

type PickerState = 'loading' | 'ready' | 'failed'
const stateOf = (q: { data?: unknown; error: string | null }): PickerState => (q.data ? 'ready' : q.error ? 'failed' : 'loading')

function usePickerData() {
  // The shared catalogue: opening the editor again within its TTL costs no request, and a product saved in this tab refetches.
  const pq = useCachedList(productCatalogue)
  const oq = usePolledQuery<Outlet[]>(() => api.listOutlets(), [], PICKER_POLL_MS, { retryFast: true })
  const bq = usePolledQuery<BundleSettings>(fetchBundleSettings, [], PICKER_POLL_MS, { retryFast: true })
  const bundle = bq.data
  return {
    products: activeProducts(pq.data) ?? [],
    productsState: stateOf(pq),
    retryProducts: () => void pq.refetch(),
    outlets: oq.data ?? [],
    outletsState: stateOf(oq),
    retryOutlets: () => void oq.refetch(),
    bundleLines: bundle?.lines ?? [],
    bundleSizes: bundle ? bundleSizeList(bundle) : [],
    bundleState: stateOf(bq),
    retryBundle: () => void bq.refetch(),
  }
}

/** The promotion editor overlay, mounted while `?ubah=<id>` / `?baru=1` is in the URL. */
export function PromotionEditorHost({ promoId, closeEditor, refetchList }: PromotionEditorHostProps) {
  const picker = usePickerData()
  const { answeredRef, leave } = useLeave(closeEditor)
  const confirm = useConfirm()
  // Saving it live asks the same question as the list Switch; an already-active promo saved again does not.
  const confirmSave = useCallback(
    async (input: PromotionInput, row: Promotion | null) =>
      !needsActivationConfirm(input.isActive ? await wasActiveNow(row, fetchPromotions) : null, input.isActive) ||
      confirmActivation(confirm, 'promo', input.name),
    [confirm],
  )
  const editor = useRecordEditor<Promotion, PromotionInput>({
    recordId: promoId,
    fetchAll: fetchPromotions,
    toInput: promotionToInput,
    empty: emptyPromo,
    create: createPromo,
    update: updatePromo,
    problemsOf: promotionProblems,
    confirmSave,
    onSaved: async () => {
      await refetchList()
      leave()
    },
    saveFailure: 'Promosi gagal disimpan.',
    loadFailure: 'Promosi gagal dimuat.',
  })
  const requestClose = useEditorGuard({ answeredRef, leave, dirty: editor.dirty, busy: editor.busy, load: editor.load, closeEditor, subject: 'promosi' })

  return (
    <PromoFormSlideOver
      editing={promoId !== null}
      storedType={editor.row?.type ?? null}
      load={editor.load}
      loadError={editor.loadError}
      onRetryLoad={editor.reload}
      form={editor.form}
      setForm={editor.setForm}
      products={picker.products}
      bundleLines={picker.bundleLines}
      bundleSizes={picker.bundleSizes}
      productsState={picker.productsState}
      outlets={picker.outlets}
      outletsState={picker.outletsState}
      onRetryProducts={picker.retryProducts}
      onRetryOutlets={picker.retryOutlets}
      bundleState={picker.bundleState}
      onRetryBundle={picker.retryBundle}
      dirty={editor.dirty}
      busy={editor.busy}
      err={editor.err}
      problems={editor.shownProblems}
      saveBlocked={editor.problems.length > 0}
      onSave={() => void editor.save()}
      onClose={() => void requestClose()}
    />
  )
}
