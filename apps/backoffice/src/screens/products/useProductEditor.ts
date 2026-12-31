import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, errorText, type Product, type ProductInput, type OutletVariantConfig, type ProductVariant } from '@mandalika/api'
import { SINGLE_UNIT_SIZE } from '@mandalika/types'
import { api } from '../../api'
import { IMAGE_FILE_MESSAGE, isUploadableImage, uploadImage } from '../../lib/uploadImage'
import { EMPTY, EMPTY_OC, EMPTY_VARIANT, MAX_IMAGES, ocKey } from './types'
import type { Form, OcRow, OcfgOutlet } from './types'
import { productFormErrors } from './validateForm'
import { outletConfigItems, persistProduct, renameMatrix } from './productSave'

export type EditorLoad = 'loading' | 'ready' | 'missing' | 'failed'

interface EditorArgs {
  /** The product to edit (a validated id), or null to create a new one. */
  productId: string | null
  recipesEnabled: boolean
  /** View-only catalogue: Simpan writes only the per-outlet price/availability (no shared-field validation, no updateProduct). */
  catalogueLocked?: boolean
  /** Called after a successful save (refetch the list, close the editor). */
  onSaved: () => void | Promise<void>
}

const newForm = (): Form => ({ ...EMPTY, variants: [{ ...EMPTY_VARIANT }] })
const signatureOf = (form: Form, ocfgMap: Record<string, OcRow>): string => JSON.stringify({ form, ocfgMap })

function outletMatrix(cfg: readonly OutletVariantConfig[]): { outlets: OcfgOutlet[]; matrix: Record<string, OcRow> } {
  const outlets = new Map<string, string>()
  const matrix: Record<string, OcRow> = {}
  for (const r of cfg) {
    outlets.set(r.outletId, r.outletName)
    matrix[ocKey(r.outletId, r.variantSize)] = { price: r.price ?? null, available: r.available }
  }
  return { outlets: [...outlets].map(([id, name]) => ({ id, name })), matrix }
}

function formFromProduct(p: Product): Form {
  return {
    name: p.name, brand: p.brand, categoryId: p.categoryId,
    description: p.description || '', images: p.images ?? (p.imageUrl ? [p.imageUrl] : []),
    sellable: p.sellable ?? true,
    isActive: p.isActive, isFeatured: p.isFeatured,
    variants: p.variants.map((v) => ({ ...v })),
    erpLinked: p.erpLinked === true, erpGroupKey: p.erpGroupKey ?? null,
  }
}

/**
 * One product editor session: mounted when the overlay opens (`?ubah=` / `?baru=1`) and gone when it closes, so
 * nothing needs resetting. An edit loads the BASE product by id (the list row may be on another page, and carries
 * outlet-scoped values) plus the per-outlet price/availability matrix, then takes its unsaved-changes baseline.
 */
export function useProductEditor({ productId, recipesEnabled, catalogueLocked = false, onSaved }: EditorArgs) {
  const [form, setForm] = useState<Form>(newForm)
  const [load, setLoad] = useState<EditorLoad>(productId ? 'loading' : 'ready')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [baseline, setBaseline] = useState<string | null>(() => (productId ? null : signatureOf(newForm(), {})))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // A refused or failed photo, shown at the photo button and not at the end of the form.
  const [imageErr, setImageErr] = useState<string | null>(null)
  const [submitted, setSubmitted] = useState(false)
  const [uploading, setUploading] = useState(false)
  // Per-outlet price/availability for the product being edited, keyed `${outletId}|${variantSize}`.
  const [ocfgOutlets, setOcfgOutlets] = useState<OcfgOutlet[]>([])
  const [ocfgMap, setOcfgMap] = useState<Record<string, OcRow>>({})
  // The matrix did not load: the section says so and a save leaves the stored outlet prices alone.
  const [ocfgFailed, setOcfgFailed] = useState(false)
  const [ocCollapsed, setOcCollapsed] = useState<Record<string, boolean>>({})
  const [recipeVariantIds, setRecipeVariantIds] = useState<Set<string>>(new Set())

  // Read after a later answer, when the form may have moved on.
  const formRef = useRef(form)
  useEffect(() => { formRef.current = form })
  const retrying = useRef(false)

  // Counts the "Coba lagi" presses: each one loads the product again.
  const [tries, setTries] = useState(0)
  const reload = () => {
    setLoad('loading')
    setLoadError(null)
    setTries((n) => n + 1)
  }

  useEffect(() => {
    if (!productId) return
    let alive = true
    const hydrate = async () => {
      try {
        // The per-outlet matrix is optional: without it that section stays empty and a save leaves it alone.
        let failed = false
        const [base, cfg] = await Promise.all([api.getProduct(productId), api.getProductOutletConfig(productId).catch((e: unknown) => {
          // A user who may not read them would fail again on every try.
          failed = !(e instanceof ApiError && e.status === 403)
          return []
        })])
        if (!alive) return
        const { outlets, matrix } = outletMatrix(cfg)
        const loaded = formFromProduct(base)
        setForm(loaded)
        setOcfgOutlets(outlets)
        setOcfgMap(matrix)
        setOcfgFailed(failed)
        setBaseline(signatureOf(loaded, matrix))
        setLoad('ready')
      } catch (e: unknown) {
        if (!alive) return
        const missing = e instanceof ApiError && e.status === 404
        setLoadError(missing ? 'Produk tidak ditemukan. Mungkin sudah dihapus.' : `Produk gagal dimuat. ${errorText(e, '')}`.trim())
        setLoad(missing ? 'missing' : 'failed')
      }
    }
    void hydrate()
    return () => {
      alive = false
    }
  }, [productId, tries])

  useEffect(() => {
    if (!productId || !recipesEnabled) return
    let alive = true
    api.getRecipeVariantIds(productId)
      .then((ids) => alive && setRecipeVariantIds(new Set(ids)))
      .catch(() => alive && setRecipeVariantIds(new Set()))
    return () => {
      alive = false
    }
  }, [productId, recipesEnabled])

  const refreshRecipeIds = () => {
    if (!productId || !recipesEnabled) return
    api.getRecipeVariantIds(productId).then((ids) => setRecipeVariantIds(new Set(ids))).catch(() => {})
  }

  /** Loads only the outlet matrix again; the form keeps what was typed. */
  const retryOutletConfig = async () => {
    if (!productId || !baseline || retrying.current) return
    retrying.current = true
    try {
      const { outlets, matrix } = outletMatrix(await api.getProductOutletConfig(productId))
      const { form: loaded } = JSON.parse(baseline) as { form: Form }
      setOcfgOutlets(outlets)
      setOcfgMap(renameMatrix(matrix, loaded.variants, formRef.current.variants))
      // The matrix as loaded is the new base, so typed changes stay unsaved and nothing else does.
      setBaseline(signatureOf(loaded, matrix))
      setOcfgFailed(false)
    } catch {
      // Still failed: the section keeps saying so.
    } finally {
      retrying.current = false
    }
  }

  const dirty = load === 'ready' && baseline !== null && signatureOf(form, ocfgMap) !== baseline
  const errors = useMemo(() => productFormErrors(form), [form])
  // Field errors appear after the first save attempt and then follow the form, so they vanish as they are fixed.
  const shownErrors = submitted ? errors : []

  const ocGet = (oid: string, size: string): OcRow => ocfgMap[ocKey(oid, size)] ?? EMPTY_OC
  const ocSet = (oid: string, size: string, patch: Partial<OcRow>) =>
    setOcfgMap((m) => {
      const k = ocKey(oid, size)
      return { ...m, [k]: { ...(m[k] ?? EMPTY_OC), ...patch } }
    })
  // Master tick: set availability for every variant of one outlet.
  const setOutletAllAvailable = (oid: string, available: boolean) =>
    setOcfgMap((m) => {
      const next = { ...m }
      for (const v of form.variants) {
        if (!v.size.trim()) continue
        const k = ocKey(oid, v.size)
        next[k] = { ...(next[k] ?? EMPTY_OC), available }
      }
      return next
    })
  const basePriceOf = (size: string) => form.variants.find((v) => v.size === size)?.price ?? 0

  const onImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target
    const files = Array.from(input.files ?? [])
    if (files.length === 0) return
    setImageErr(null)
    // All or nothing: one wrong file and none is uploaded.
    if (!files.every(isUploadableImage)) {
      setImageErr(IMAGE_FILE_MESSAGE)
      input.value = ''
      return
    }
    setUploading(true)
    try {
      for (const file of files) {
        if (form.images.length >= MAX_IMAGES) break
        const url = await uploadImage(file)
        setForm((f) => (f.images.length >= MAX_IMAGES ? f : { ...f, images: [...f.images, url] }))
      }
    } catch {
      setImageErr('Gagal upload gambar.')
    } finally {
      setUploading(false)
      input.value = ''
    }
  }
  const removeImage = (i: number) => setForm((f) => ({ ...f, images: f.images.filter((_, x) => x !== i) }))
  const makeMainImage = (i: number) => setForm((f) => ({ ...f, images: [f.images[i], ...f.images.filter((_, x) => x !== i)] }))

  const updVariant = (i: number, k: keyof ProductVariant, val: string) => {
    let next = val
    if (k === 'size') {
      // A single-unit product's blank Ukuran stands for the stored "Satuan" (kept in state so the per-outlet keys hold).
      if (productId && !val.trim() && form.variants.length === 1) next = SINGLE_UNIT_SIZE
      // Renaming a size carries its per-outlet price/availability over to the new key (rows are keyed by size).
      const old = form.variants[i].size
      if (old && old !== next) {
        setOcfgMap((m) => {
          const moved: typeof m = {}
          for (const [key, cfg] of Object.entries(m)) {
            const sep = key.indexOf('|')
            const oid = key.slice(0, sep)
            const sz = key.slice(sep + 1)
            moved[sz === old ? `${oid}|${next}` : key] = cfg
          }
          return moved
        })
      }
    }
    setForm((f) => {
      const v = [...f.variants]
      v[i] = { ...v[i], [k]: k === 'price' ? Number(next) : next }
      return { ...f, variants: v }
    })
  }
  const addVariant = () => setForm((f) => ({ ...f, variants: [...f.variants, { ...EMPTY_VARIANT }] }))
  const removeVariant = (i: number) => setForm((f) => ({ ...f, variants: f.variants.filter((_, x) => x !== i) }))

  const save = async () => {
    setSubmitted(true)
    setErr(null)
    setImageErr(null)
    if (!catalogueLocked && errors.length > 0) {
      document.getElementById(errors[0].fieldId)?.focus()
      return
    }
    const single = form.variants.length === 1
    const variants = form.variants.map((v) => ({ ...v, size: v.size.trim() || (single ? SINGLE_UNIT_SIZE : '') }))
    setBusy(true)
    try {
      const body: ProductInput = {
        name: form.name.trim(),
        brand: form.brand.trim(),
        categoryId: form.categoryId,
        description: form.description,
        imageUrl: form.images[0] ?? '',
        images: form.images,
        sellable: form.sellable,
        isActive: form.isActive,
        isFeatured: form.isFeatured,
        variants: variants.map((v) => ({
          id: v.id, size: v.size, price: Number(v.price),
          stock: 0, // stock managed in Inventori; kept as 0 to satisfy ProductVariant type
          sku: v.sku.trim(),
          barcode: (v.barcode ?? '').trim() || v.sku.trim(),
        })),
      }
      await persistProduct(api, {
        productId, catalogueLocked, body,
        items: outletConfigItems(ocfgOutlets, variants, ocfgMap),
        hasOutlets: ocfgOutlets.length > 0,
      })
      await onSaved()
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : 'Gagal menyimpan.')
    } finally {
      setBusy(false)
    }
  }

  return {
    form, setForm, load, loadError, reload, dirty, busy, err, imageErr, shownErrors, uploading,
    onImage, removeImage, makeMainImage, save,
    addVariant, removeVariant, updVariant,
    recipeVariantIds, refreshRecipeIds,
    ocfgOutlets, ocfgLoading: load === 'loading', ocfgFailed, retryOutletConfig, ocGet, ocSet, setOutletAllAvailable, basePriceOf, ocCollapsed, setOcCollapsed,
  }
}
