import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchAllPages, type AppSettings, type StockCountSubmitInput, type StockCount, type StockCountItem, type Outlet, type Warehouse, type ListResult } from '@mandalika/api'
import { format, parseISO } from 'date-fns'
import { id as idLocale } from 'date-fns/locale'
import { Plus, Play, CheckCircle, Send, XCircle, ChevronDown, ChevronUp, ClipboardList } from 'lucide-react'
import { api, authStore } from '../api'
import { activeProducts, productCatalogue } from '../lib/productCatalogue'
import { useCachedList } from '../hooks/useCachedList'
import { localDay } from '../lib/businessDay'
import { useOutlet } from '../outlet'
import { useAuth } from '../auth'
import { canCountWarehouse } from '../lib/navAccess'
import { CountLocationSelect } from './stockcount/CountLocationSelect'
import { usePolledQuery } from '../hooks/usePolledQuery'
import { TableSkeleton } from '../components/Skeleton'
import { completeAfterFlush, createLineSaver, type PendingEdits } from '../lib/pendingEdits'
import { exportToCSV, exportToXLSX, buildExportName } from '../lib/csvUtils'
import { exportScopeOf } from '../lib/outletCoverage'
import { ImportExportMenu } from '../ui/ImportExportMenu'
import { Button } from '../ui/Button'
import { Input, Select, Textarea, fieldClass } from '../ui/Field'
import { Modal } from '../ui/Modal'
import { Card } from '../ui/Card'
import { Badge } from '../ui/Badge'
import { IconButton } from '../ui/IconButton'
import { EmptyState } from '../ui/EmptyState'
import { ListTitle } from '../ui/ListTitle'
import { MessageStrip } from '../ui/MessageStrip'
import { Pagination } from '../ui/Pagination'
import { countStatusLabel, countStatusTone, isApprovalRequired, varianceLines } from '../lib/inventoryApproval'
import { useConfirm } from '../ui/ConfirmDialog'
import { SubmitCountModal } from './approvals/SubmitCountModal'
import { notifyApprovalsChanged } from './approvals/useApprovalCount'
import { CountCsvPanel } from './stockcount/CountCsvPanel'
import { countCreateTarget, countErrorMessage, freezeSummary, newestFirst, withCountScope } from './stockcount/countScope'
import { GO_LIVE_CHECKLIST, goLiveWarningFor, typeForLocation, type LoadedGoLive } from './stockcount/goLive'
import { outletOpts } from './stockio/outletOpts'
import { cancelCountConfirm, completeCountConfirm, leaveProductCountConfirm, lineDifference, startCountConfirm, summarizeCount } from './stockcount/countConfirm'
import { afterRefusal, isOpenQuestion, movedFields, movedLinesFrom, type CountedWhen, type MovedEntries } from './stockcount/movedLines'
import { useMovedLines } from './stockcount/useMovedLines'
import { MovedLineChoice } from './stockcount/MovedLineChoice'
import { READINESS_FAILED, READINESS_TIMEOUT_MS, readinessLines, warehouseFailedLines, warehouseReadinessLines } from './stockcount/tabletReadiness'
import { TabletNotice } from './stockcount/TabletNotice'
import { LateSalesPanel } from './stockcount/LateSalesPanel'
import { canCountStock, notifyLateSalesChanged, openLateSaleLines } from './stockcount/lateSales'
import { useLateSalesCount } from './stockcount/useLateSalesCount'
import { LateSalesStrip } from './stockcount/LateSalesStrip'
import { useUnsavedChanges } from '../lib/useUnsavedChanges'


const tone = countStatusTone
const label = countStatusLabel
const locKind = (sc: StockCount) => (sc.warehouseId ? 'Gudang' : 'Outlet')

/** Products are counted in whole units: digits only. */
const isWholeCount = (text: string) => /^\d+$/.test(text)
const lineKey = (it: StockCountItem) => `${it.productId}|${it.variantSize}`
const badKey = (scId: string, it: StockCountItem) => `${scId}|${lineKey(it)}`

/** Whether a line of a running count waits for an answer about moved stock. */
const hasOpenQuestion = (sc: StockCount, entries: MovedEntries, pending: PendingEdits) =>
  sc.status === 'in_progress' &&
  sc.items.some((it) => isOpenQuestion(entries[badKey(sc.id, it)], pending[sc.id]?.[lineKey(it)]))

/** What to check before one count: tablets (outlets only) and receipts that wait for approval. Never blocks. */
const tabletLines = (sc: StockCount): Promise<string[]> => {
  if (sc.warehouseId) {
    return api.getCountReadiness({ timeoutMs: READINESS_TIMEOUT_MS }, sc.warehouseId).then(warehouseReadinessLines, warehouseFailedLines)
  }
  if (!sc.outletId) return Promise.resolve([])
  return api.getCountReadiness({ ...outletOpts(sc.outletId), timeoutMs: READINESS_TIMEOUT_MS }).then(readinessLines, () => [READINESS_FAILED])
}

/** How long leaving the screen waits for saves that are still on their way before it asks. */
const LEAVE_WAIT_MS = 5000

/** Lines holding a typed number that is not stored, of counts not known to be over. */
const unsavedLineCount = (edits: PendingEdits, refused: Record<string, string>, counts: StockCount[]) => {
  const keys = new Set(Object.keys(refused))
  for (const [scId, lines] of Object.entries(edits)) for (const key of Object.keys(lines)) keys.add(`${scId}|${key}`)
  const over = new Set(counts.filter((c) => c.status !== 'in_progress').map((c) => c.id))
  return [...keys].filter((k) => !over.has(k.split('|')[0])).length
}

export default function StockCount() {
  const { outletId, activeOutletId, activeOutletName, outlets: ctxOutlets, allowCombined } = useOutlet()
  const { user } = useAuth()
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const canCount = canCountStock(user)
  // "Tampilkan": only the counts with a late sale still to look at, so one on a later page is not lost.
  const [lateOnly, setLateOnly] = useState(false)
  const lateSales = useLateSalesCount(canCount, outletId)
  const scq = usePolledQuery<ListResult<StockCount>>(
    () => api.listStockCounts(page, pageSize, lateOnly ? 'open' : undefined),
    [outletId, page, pageSize, lateOnly],
  )
  const showLate = (only: boolean) => {
    setLateOnly(only)
    setPage(1)
  }
  // The whole product list is read once per outlet scope (shared cache), not on the 12 s poll.
  const pq = useCachedList(productCatalogue)
  const ouq = usePolledQuery<Outlet[]>(() => api.listOutlets(), [])
  const wq = usePolledQuery<Warehouse[]>(() => api.listWarehouses(), [])
  const setq = usePolledQuery<AppSettings>(() => api.getAppSettings(), [], 300000)
  const approvalOn = setq.data?.inventoryApprovalRequired === true
  const [submitFor, setSubmitFor] = useState<StockCount | null>(null)
  const [submitNotice, setSubmitNotice] = useState<string[]>([])
  const moved = useMovedLines()
  const ask = useConfirm()
  const stockCounts = useMemo(() => newestFirst(scq.data?.data ?? []), [scq.data])
  const scTotal = scq.data?.meta?.total ?? 0
  const scTotalPages = Math.max(1, Math.ceil(scTotal / pageSize))
  const products = useMemo(() => activeProducts(pq.data) ?? [], [pq.data])
  const outlets = ctxOutlets.length ? ctxOutlets : ouq.data ?? []
  // Only inventory managers may count a warehouse; a stock-count-only manager sees outlets alone.
  const canWarehouse = canCountWarehouse(user)
  const warehouses = canWarehouse ? wq.data ?? [] : []

  const [expanded, setExpanded] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [pageErr, setPageErr] = useState<string | null>(null)
  // Unsaved local edits. The ref mirrors the state so async saves read the latest value.
  const [edits, setEdits] = useState<PendingEdits>({})
  const editsRef = useRef<PendingEdits>({})
  const updateEdits = (fn: (d: PendingEdits) => PendingEdits) => {
    editsRef.current = fn(editsRef.current)
    setEdits(editsRef.current)
  }
  // Latest list + refetch for the saver, which outlives any single render.
  const countsRef = useRef<StockCount[]>([])
  countsRef.current = stockCounts
  const refetchRef = useRef(scq.refetch)
  refetchRef.current = scq.refetch
  // Every call about an existing count runs under that count's own outlet: under "Semua outlet" the header sends
  // none, and the server answers "not found" for an outlet count it cannot place.
  const onCount = <T,>(sc: StockCount, fn: () => Promise<T>): Promise<T> => withCountScope(authStore, sc, fn)
  const lineSaver = useRef(
    createLineSaver({
      getEdits: () => editsRef.current,
      setEdits: updateEdits,
      send: async (scId, key, value) => {
        const owner = countsRef.current.find((c) => c.id === scId)
        const line = owner?.items.find((i) => lineKey(i) === key)
        if (!owner || !line) throw new Error('Baris tidak ditemukan. Muat ulang halaman.')
        const movedKey = `${scId}|${key}`
        const fields = movedFields(moved.ref.current[movedKey], value)
        try {
          await onCount(owner, () => api.updateStockCount(scId, { items: [{ ...line, actualQty: value, ...fields }] }))
        } catch (e) {
          const refused = movedLinesFrom(e)?.find((l) => `${l.productId}|${l.variantSize}` === key)
          if (refused && value !== null) moved.set(movedKey, afterRefusal(moved.ref.current[movedKey], refused, value, fields.countedWhen))
          throw e
        }
        if (moved.ref.current[movedKey]?.value === value) moved.drop(movedKey)
      },
      refresh: () => refetchRef.current(),
    }),
  ).current
  const [form, setForm] = useState({
    name: '',
    locationKey: '',
    plannedDate: localDay(),
    notes: '',
    type: 'regular' as 'regular' | 'go_live',
  })
  // The go-live check reads the outlet chosen in the form, not the active one.
  const createOutletId = allowCombined ? (form.locationKey.startsWith('o:') ? form.locationKey.slice(2) : null) : outletId
  const wantsGoLive = open && form.type === 'go_live' && !!createOutletId
  const [goLive, setGoLive] = useState<LoadedGoLive | null>(null)
  const [goLiveErr, setGoLiveErr] = useState(false)
  useEffect(() => {
    setGoLive(null)
    setGoLiveErr(false)
    if (!wantsGoLive || !createOutletId) return
    let live = true
    api.getGoLiveCheck(outletOpts(createOutletId)).then((c) => { if (live) setGoLive({ outletId: createOutletId, check: c }) }, () => { if (live) setGoLiveErr(true) })
    return () => { live = false }
  }, [wantsGoLive, createOutletId])
  const goLiveText = goLiveWarningFor(goLive, createOutletId)
  // The form's location picker: the outlets may already be known from the outlet switcher, and a warehouse is only for some.
  const locationError = allowCombined ? (ctxOutlets.length ? null : ouq.error) ?? (canWarehouse ? wq.error : null) : null
  const retryLocations = () => { void ouq.refetch(); if (canWarehouse) void wq.refetch() }
  // Closing the form drops a go-live choice, so the next open starts as a regular count.
  const closeForm = () => {
    setOpen(false)
    setForm((f) => ({ ...f, type: 'regular' }))
  }

  // Local edits only apply to a running count; finished counts show stored values.
  const itemsFor = (sc: StockCount) =>
    sc.status !== 'in_progress'
      ? sc.items
      : sc.items.map((it) => {
          const e = edits[sc.id]?.[lineKey(it)]
          return e === undefined ? it : { ...it, actualQty: e }
        })
  // Typed text that is not a whole number (e.g. 1.9, -2): shown with a message, never turned into a count or saved.
  const [badInput, setBadInput] = useState<Record<string, string>>({})
  const dropEdits = (scId: string) => {
    moved.dropCount(scId)
    setBadInput((b) => Object.fromEntries(Object.entries(b).filter(([k]) => !k.startsWith(`${scId}|`))))
    dropEditsOnly(scId)
  }
  const dropEditsOnly = (scId: string) =>
    updateEdits((d) => {
      if (!(scId in d)) return d
      const rest = { ...d }
      delete rest[scId]
      return rest
    })
  // Lines with an unsaved edit (read from the ref: never stale inside async work).
  const pendingLines = (sc: StockCount) =>
    sc.items.filter((it) => editsRef.current[sc.id]?.[lineKey(it)] !== undefined)
  // Leaving the screen loses what is not stored (an open question, a refused entry, a failed save), so it asks
  // first. Leaving a field starts its save, so the saves on their way get to end before the question.
  const saving = useRef(new Set<Promise<boolean>>())
  const [leaving, setLeaving] = useState(false)
  const hasUnsaved = unsavedLineCount(edits, badInput, stockCounts) > 0
  useUnsavedChanges(hasUnsaved || leaving, async () => {
    // Stays on while asking: a save that ends meanwhile must not remove the guard under its own question.
    setLeaving(true)
    try {
      await Promise.race([Promise.all(saving.current), new Promise((done) => setTimeout(done, LEAVE_WAIT_MS))])
      const lines = unsavedLineCount(editsRef.current, badInput, countsRef.current)
      if (lines === 0) return true
      if (!(await ask(leaveProductCountConfirm(lines))).confirmed) return false
      new Set([...Object.keys(editsRef.current), ...Object.keys(badInput).map((k) => k.split('|')[0])]).forEach(dropEdits)
      return true
    } finally {
      setLeaving(false)
    }
  })
  const fail = (e: unknown, fallback: string) => setPageErr(countErrorMessage(e, fallback))
  // A line that waits for an answer is shown by its own question, not as a failed save.
  const hasQuestion = (sc: StockCount) => hasOpenQuestion(sc, moved.ref.current, editsRef.current)
  const reportUnsaved = (sc: StockCount) => {
    if (hasQuestion(sc)) setExpanded(sc.id)
    else setPageErr((m) => m ?? 'Ada hitungan yang belum tersimpan. Periksa lalu coba lagi.')
  }

  const createSC = async () => {
    if (!form.name.trim()) return setErr('Nama wajib diisi')
    const target = countCreateTarget(allowCombined, form.locationKey)
    if (!target) return setErr('Pilih lokasi')
    const { kind, locId } = target
    setBusy(true)
    setErr(null)
    const prev = authStore.outletId
    try {
      if (kind === 'w' && locId) {
        // Warehouse count: snapshot from warehouse stock, no authStore switch.
        const wrows = await api.getWarehouseStock(locId)
        const items: StockCountItem[] = wrows.map((r) => ({
          productId: r.productId,
          productName: r.productName,
          variantSize: r.variantSize,
          sku: r.sku ?? '',
          frozenQty: r.stock,
        }))
        await api.createStockCount({
          name: form.name.trim(),
          warehouseId: locId,
          plannedDate: form.plannedDate,
          notes: form.notes.trim(),
          items,
        })
      } else {
        // Outlet count: snapshot from products, switch authStore for the combined-view roles. The product list is keyed by the
        // header outlet and carries that outlet's stock, so switch first, then read it fresh (not from the shared cache).
        if (allowCombined && locId) authStore.outletId = locId
        const frozen = activeProducts(await productCatalogue.get({ force: true })) ?? []
        const items: StockCountItem[] = frozen.flatMap((p) =>
          p.variants.map((v) => ({
            productId: p.id,
            productName: p.name,
            variantSize: v.size,
            sku: v.sku,
            frozenQty: v.stock,
          })),
        )
        await api.createStockCount({
          name: form.name.trim(),
          outletId: allowCombined ? locId ?? '' : '',
          type: form.type,
          plannedDate: form.plannedDate,
          notes: form.notes.trim(),
          items,
        })
      }
      setOpen(false)
      setForm({ name: '', locationKey: '', plannedDate: localDay(), notes: '', type: 'regular' })
      await scq.refetch()
    } catch (e: unknown) {
      setErr(countErrorMessage(e, 'Gagal membuat opname.'))
    } finally {
      authStore.outletId = prev
      setBusy(false)
    }
  }

  const start = async (sc: StockCount) => {
    setActiveId(sc.id)
    const notice = await tabletLines(sc)
    setActiveId(null)
    const question = startCountConfirm(sc.name, !sc.warehouseId)
    if (!(await ask({ ...question, consequence: <>{question.consequence}<TabletNotice lines={notice} /></> })).confirmed) return
    setPageErr(null)
    try {
      await onCount(sc, () => api.updateStockCount(sc.id, { status: 'in_progress' }))
      setExpanded(sc.id)
    } catch (e) {
      fail(e, 'Gagal memulai opname.')
    }
    await scq.refetch()
  }
  const cancel = async (sc: StockCount) => {
    if (!(await ask(cancelCountConfirm(sc.name, sc.status))).confirmed) return
    setPageErr(null)
    try {
      await onCount(sc, () => api.updateStockCount(sc.id, { status: 'cancelled' }))
      dropEdits(sc.id)
    } catch (e) {
      fail(e, 'Gagal membatalkan opname.')
    }
    await scq.refetch()
  }
  const setQty = (sc: StockCount, it: StockCountItem, raw: string) => {
    const text = raw.trim()
    // Another entry is another count: an answer given for the old number does not carry over.
    const asked = moved.ref.current[badKey(sc.id, it)]
    if (!asked || text !== String(asked.value)) moved.drop(badKey(sc.id, it))
    if (text !== '' && !isWholeCount(text)) {
      setBadInput((b) => ({ ...b, [badKey(sc.id, it)]: raw }))
      return
    }
    setBadInput((b) => {
      const { [badKey(sc.id, it)]: _gone, ...rest } = b
      return rest
    })
    const qty = text === '' ? null : parseInt(text, 10)
    updateEdits((d) => ({ ...d, [sc.id]: { ...(d[sc.id] ?? {}), [lineKey(it)]: qty } }))
  }
  // Save one line on blur/Enter so the server captures the stock at count time. One
  // request per line at a time (see createLineSaver); resolves true if saved.
  const saveLine = (sc: StockCount, it: StockCountItem): Promise<boolean> => {
    const saved = storeLine(sc, it)
    saving.current.add(saved)
    void saved.finally(() => saving.current.delete(saved))
    return saved
  }
  const storeLine = async (sc: StockCount, it: StockCountItem): Promise<boolean> => {
    if (badInput[badKey(sc.id, it)] !== undefined) return false
    try {
      await lineSaver.save(sc.id, lineKey(it))
      setPageErr(null)
      return true
    } catch (e) {
      if (!movedLinesFrom(e)) fail(e, 'Gagal menyimpan hitungan.')
      return false
    }
  }
  const answerMoved = (sc: StockCount, it: StockCountItem, when: CountedWhen) => {
    const entry = moved.ref.current[badKey(sc.id, it)]
    if (!entry) return
    moved.set(badKey(sc.id, it), { ...entry, when })
    void saveLine(sc, it)
  }
  // Throws the typed number away; the line is then counted and typed again. A number saved earlier is cleared on
  // the server too, else it would still be applied and the same number typed again would not be asked about.
  const recountLine = (sc: StockCount, it: StockCountItem) => {
    moved.drop(badKey(sc.id, it), true)
    const saved = sc.items.some((i) => lineKey(i) === lineKey(it) && i.actualQty != null)
    updateEdits((d) => {
      const lines = { ...d[sc.id] }
      if (saved) lines[lineKey(it)] = null
      else delete lines[lineKey(it)]
      return { ...d, [sc.id]: lines }
    })
    if (saved) void saveLine(sc, it)
  }
  // Save every pending line (each through its own queue); true only if none is left pending.
  const flushPending = async (sc: StockCount): Promise<boolean> => {
    // A field still showing a refused (non-whole) entry is an unsaved count the operator can see.
    if (Object.keys(badInput).some((k) => k.startsWith(`${sc.id}|`))) return false
    const results = await Promise.all(pendingLines(sc).map((it) => saveLine(sc, it)))
    await scq.refetch()
    return !results.includes(false) && pendingLines(sc).length === 0
  }
  const saveProgress = async (sc: StockCount) => {
    setActiveId(sc.id)
    setPageErr(null)
    try {
      if (!(await flushPending(sc)) && hasQuestion(sc)) setExpanded(sc.id)
    } finally {
      setActiveId(null)
    }
  }
  const complete = async (sc: StockCount) => {
    setActiveId(sc.id)
    setPageErr(null)
    try {
      // Save pending lines first: saving re-captures each line's baseline from live stock, so only the saved count
      // tells the net the server will apply. Saving moves no stock, so a Batal after it is harmless.
      if (!(await flushPending(sc))) return reportUnsaved(sc)
      const saved = await onCount(sc, () => api.getStockCount(sc.id))
      const notice = await tabletLines(sc)
      const question = completeCountConfirm(saved.name, summarizeCount(saved.items), !sc.warehouseId)
      const { confirmed } = await ask({ ...question, consequence: <>{question.consequence}<TabletNotice lines={notice} /></> })
      if (!confirmed) return
      // Nothing is pending now; the flush stays as the guard it was.
      const done = await completeAfterFlush(
        () => flushPending(sc),
        async () => {
          await onCount(sc, () => api.completeStockCount(sc.id))
          dropEdits(sc.id)
          notifyLateSalesChanged()
          await scq.refetch()
        },
      )
      if (!done) reportUnsaved(sc)
    } catch (e) {
      if (isApprovalRequired(e)) {
        setPageErr('Persetujuan stok wajib. Gunakan "Ajukan Persetujuan".')
        await setq.refetch()
      } else fail(e, 'Gagal menyelesaikan opname.')
      await scq.refetch()
    } finally {
      setActiveId(null)
    }
  }

  // Opens the approval form after saving pending lines; a count with no variance is completed by the server.
  const openSubmit = async (sc: StockCount) => {
    setActiveId(sc.id)
    setPageErr(null)
    try {
      const ok = await flushPending(sc)
      if (!ok) return reportUnsaved(sc)
      const [saved, notice] = [await onCount(sc, () => api.getStockCount(sc.id)), await tabletLines(sc)]
      setSubmitNotice(notice)
      setSubmitFor(saved)
    } catch (e) {
      fail(e, 'Gagal memuat opname.')
    } finally {
      setActiveId(null)
    }
  }
  const submitCount = async (input: StockCountSubmitInput, key: string) => {
    if (!submitFor) return
    await onCount(submitFor, () => api.submitStockCount(submitFor.id, input, key))
    dropEdits(submitFor.id)
    setSubmitFor(null)
    await scq.refetch()
    notifyApprovalsChanged()
    notifyLateSalesChanged()
  }

  const recounted = async (newCountId: string) => {
    notifyLateSalesChanged()
    showLate(false)
    setExpanded(newCountId)
    await scq.refetch()
  }
  const marksClosed = async () => {
    notifyLateSalesChanged()
    await scq.refetch()
  }

  const exportStockCounts = async (fmt: 'csv' | 'xlsx') => {
    const all = await fetchAllPages((page, limit) => api.listStockCounts(page, limit))
    const exportRows = all.map((sc) => ({
      Nama: sc.name,
      Lokasi: locName(sc),
      'Tipe Lokasi': locKind(sc),
      Status: label(sc.status),
      'Tanggal Rencana': sc.plannedDate ?? '',
      Selesai: sc.completedAt ? sc.completedAt.slice(0, 10) : '',
      'Jumlah Item': sc.items.length,
    }))
    const scope = exportScopeOf(activeOutletId, activeOutletName)
    const name = buildExportName('opname-produk', [scope])
    if (fmt === 'csv') exportToCSV(exportRows, name)
    else exportToXLSX(exportRows, name)
  }

  const createLocName = allowCombined
    ? [...outlets.map((o) => ({ key: `o:${o.id}`, name: o.name })), ...warehouses.map((w) => ({ key: `w:${w.id}`, name: w.name }))].find((l) => l.key === form.locationKey)?.name
    : undefined
  const createTitle = createLocName ? `Buat Opname Baru · ${createLocName}` : 'Buat Opname Baru'
  const outletName = (oid: string) => outlets.find((o) => o.id === oid)?.name || oid
  const locName = (sc: StockCount) =>
    sc.warehouseId
      ? warehouses.find((w) => w.id === sc.warehouseId)?.name ?? 'Gudang'
      : outletName(sc.outletId ?? '')

  return (
    <div className="inventory-count space-y-5">
      <ListTitle
        className="px-0 py-0"
        title="Opname Produk"
        description="Kirim dulu semua penjualan dari tablet, tekan Mulai, baru hitung rak. Selisih diterapkan ke stok saat opname selesai."
        actions={
          <>
            <ImportExportMenu
              onExport={(fmt) => void exportStockCounts(fmt)}
              exportDisabled={scTotal === 0 && !lateOnly}
            />
            <Button icon={<Plus className="w-4 h-4" />} onClick={() => { setErr(null); setOpen(true) }}>
              Tambah opname
            </Button>
          </>
        }
      />

      {pageErr && (
        <div role="alert" className="bg-danger-bg text-danger rounded-xl px-4 py-3 text-sm flex justify-between gap-3">
          <span>{pageErr}</span>
          <button type="button" className="font-bold" onClick={() => setPageErr(null)}>Tutup</button>
        </div>
      )}

      {stockCounts.some((sc) => hasOpenQuestion(sc, moved.entries, edits)) && (
        <p role="status" className="bg-warn-bg text-warn-strong rounded-xl px-4 py-3 text-sm">
          Ada baris yang stoknya bergerak sejak opname dimulai. Jawab pertanyaan di baris itu.
        </p>
      )}

      {canCount && (
        <LateSalesStrip count={lateSales.count} known={lateSales.known} lateOnly={lateOnly} onToggle={() => showLate(!lateOnly)} />
      )}

      <div className="space-y-3">
        {scq.error && (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-danger">
            Daftar opname gagal dimuat.
            <Button variant="secondary" onClick={() => void scq.refetch()}>Coba lagi</Button>
          </div>
        )}
        {scq.loading ? (
          <TableSkeleton />
        ) : stockCounts.length === 0 && scq.error ? null : stockCounts.length === 0 ? (
          <Card>
            <EmptyState icon={<ClipboardList />} title={lateOnly ? 'Tidak ada opname yang perlu dihitung ulang' : 'Belum ada opname produk'} />
          </Card>
        ) : (
          stockCounts.map((sc) => {
            const items = itemsFor(sc)
            const lateLines = canCount ? openLateSaleLines(sc) : new Set<string>()
            return (
              <Card key={sc.id} className="inventory-count-row">
                <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 shrink-0 bg-gold-50 rounded-xl flex items-center justify-center">
                      <ClipboardList className="w-5 h-5 text-gold-600" />
                    </div>
                    <div>
                      <p className="font-bold text-gray-900">{sc.name} {sc.type === 'go_live' && <Badge tone="gold">Opname go-live</Badge>}</p>
                      <p className="text-xs text-gray-400">
                        <span className="font-bold text-gray-500">{locKind(sc)}</span> {locName(sc)} · {sc.plannedDate ? format(parseISO(sc.plannedDate), 'dd MMM yyyy', { locale: idLocale }) : '—'} · {items.length} item
                        {sc.status === 'in_progress' && ` · ${items.filter((i) => i.actualQty != null).length}/${items.length} dihitung`}
                      </p>
                    </div>
                  </div>
                  <div className="inventory-count-actions flex flex-wrap items-center gap-2">
                    <Badge tone={tone(sc.status)}>{label(sc.status)}</Badge>
                    {lateLines.size > 0 && <Badge tone="warning">{lateLines.size} baris perlu dihitung ulang</Badge>}
                    {sc.status === 'planned' && (
                      <Button size="sm" icon={<Play className="w-3 h-3" />} disabled={activeId === sc.id} onClick={() => start(sc)}>
                        Mulai
                      </Button>
                    )}
                    {sc.status === 'in_progress' && (
                      <>
                        <CountCsvPanel count={sc} blocked={pendingLines(sc).length > 0} onApplied={() => { dropEdits(sc.id); void scq.refetch() }} />
                        <Button variant="secondary" size="sm" loading={activeId === sc.id} onClick={() => saveProgress(sc)}>
                          Simpan
                        </Button>
                        {approvalOn ? (
                          <Button size="sm" icon={<Send className="w-3 h-3" />} disabled={activeId === sc.id} onClick={() => openSubmit(sc)}>
                            Ajukan Persetujuan
                          </Button>
                        ) : (
                          <Button size="sm" icon={<CheckCircle className="w-3 h-3" />} disabled={activeId === sc.id} onClick={() => complete(sc)}>
                            Selesai
                          </Button>
                        )}
                      </>
                    )}
                    {['planned', 'in_progress'].includes(sc.status) && (
                      <IconButton tone="danger" label={`Batalkan opname ${sc.name}`} onClick={() => cancel(sc)}>
                        <XCircle className="w-4 h-4" />
                      </IconButton>
                    )}
                    <IconButton
                      label={expanded === sc.id ? `Tutup rincian ${sc.name}` : `Buka rincian ${sc.name}`}
                      aria-expanded={expanded === sc.id}
                      onClick={() => setExpanded(expanded === sc.id ? null : sc.id)}
                    >
                      {expanded === sc.id ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </IconButton>
                  </div>
                </div>
                {sc.rejectedNote && sc.status === 'in_progress' && (
                  <p role="alert" className="mx-5 mb-3 rounded-xl bg-danger-bg px-4 py-2 text-sm font-bold text-danger">
                    Ditolak: {sc.rejectedNote}
                  </p>
                )}
                {sc.status === 'pending_approval' && (
                  <p className="mx-5 mb-3 text-xs text-warn-strong">
                    Diajukan {sc.submittedAt ? format(parseISO(sc.submittedAt), 'dd MMM yyyy HH:mm', { locale: idLocale }) : ''} oleh {sc.submittedByName ?? sc.submittedBy?.slice(0, 8) ?? '-'}. Menunggu persetujuan, tidak bisa diubah.
                  </p>
                )}
                {sc.status === 'completed' && sc.approvedBy && (
                  <p className="mx-5 mb-3 text-xs text-gray-500">
                    Disetujui {sc.approvedAt ? format(parseISO(sc.approvedAt), 'dd MMM yyyy HH:mm', { locale: idLocale }) : ''} oleh {sc.approvedByName ?? sc.approvedBy.slice(0, 8)}.
                  </p>
                )}
                {expanded === sc.id && canCount && <LateSalesPanel count={sc} onRecounted={recounted} onClosed={marksClosed} />}
                {expanded === sc.id && (
                  <div className="border-t border-gray-100 overflow-x-auto">
                    <table className="w-full">
                      <thead className="sticky top-0 bg-gray-50">
                        <tr>
                          {['Produk', 'Varian', 'SKU', 'Stok sistem', 'Stok dihitung', 'Selisih', ...(sc.status === 'completed' ? ['Stok Sebelum → Sesudah'] : [])].map((h) => (
                            <th key={h} className="text-left px-4 py-2 text-xs font-black text-gray-400 uppercase">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-50">
                        {items.map((it) => (
                          <tr key={`${it.productId}-${it.variantSize}`} className="hover:bg-gray-50">
                            <td data-col-label="Produk" className="px-4 py-2 text-sm font-bold text-gray-900">
                              {it.productName}
                              {lateLines.has(lineKey(it)) && <Badge tone="warning" className="ml-2">Perlu hitung ulang</Badge>}
                            </td>
                            <td data-col-label="Varian" className="px-4 py-2 text-xs text-gray-600">{it.variantSize}</td>
                            <td data-col-label="SKU" className="px-4 py-2 text-xs text-gray-400 font-mono">{it.sku}</td>
                            <td data-col-label="Stok sistem" className="px-4 py-2 text-sm font-bold text-gold-700">{it.frozenQty}</td>
                            <td data-col-label="Stok dihitung" className="px-4 py-2">
                              {sc.status === 'in_progress' ? (
                                <>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <input type="number" min={0} step={1} inputMode="numeric" value={badInput[badKey(sc.id, it)] ?? it.actualQty ?? ''} aria-invalid={badInput[badKey(sc.id, it)] !== undefined} onChange={(e) => setQty(sc, it, e.target.value)} onBlur={() => void saveLine(sc, it)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} aria-label={`Jumlah dihitung ${it.productName}${it.variantSize ? ` ${it.variantSize}` : ''}`} className={`${fieldClass} w-20 min-w-[5rem] shrink-0 px-2 py-1 text-center`} />
                                    {badInput[badKey(sc.id, it)] !== undefined && (
                                      <span role="alert" className="text-xs text-danger">Hanya bilangan bulat, 0 atau lebih. Belum disimpan.</span>
                                    )}
                                    {it.countedAt && edits[sc.id]?.[lineKey(it)] === undefined && (
                                      <span className="text-xs text-gray-400">dihitung {format(parseISO(it.countedAt), 'HH:mm')}</span>
                                    )}
                                    {moved.recounts[badKey(sc.id, it)] && (
                                      <span role="status" className="text-xs text-warn-strong">Angka yang diketik dibuang. Hitung lagi rak ini.</span>
                                    )}
                                  </div>
                                  {isOpenQuestion(moved.entries[badKey(sc.id, it)], edits[sc.id]?.[lineKey(it)]) && (
                                    <MovedLineChoice
                                      line={moved.entries[badKey(sc.id, it)].line}
                                      allSinceStart={it.baselineQty == null}
                                      label={`${it.productName} ${it.variantSize}`}
                                      onAnswer={(when) => answerMoved(sc, it, when)}
                                      onRecount={() => recountLine(sc, it)}
                                    />
                                  )}
                                </>
                              ) : (
                                <span className="text-sm font-bold text-gray-900">{it.actualQty ?? '—'}</span>
                              )}
                            </td>
                            <td data-col-label="Selisih" className="px-4 py-2">
                              {(() => {
                                const diff = lineDifference(it)
                                return diff != null ? (
                                  <span className={`text-sm font-black ${diff > 0 ? 'text-ok' : diff < 0 ? 'text-danger' : 'text-gray-400'}`}>
                                    {diff > 0 ? '+' : ''}{diff}
                                  </span>
                                ) : '—'
                              })()}
                            </td>
                            {sc.status === 'completed' && (
                              <td data-col-label="Stok sebelum → sesudah" className="px-4 py-2 text-xs text-gray-600">
                                {it.stockBefore != null && it.stockAfter != null ? `${it.stockBefore} → ${it.stockAfter}` : '—'}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            )
          })
        )}
      </div>

      <Pagination
        page={page}
        totalPages={scTotalPages}
        total={scTotal}
        onChange={setPage}
        pageSize={pageSize}
        onPageSizeChange={(s) => { setPageSize(s); setPage(1) }}
      />

      {submitFor && (
        <SubmitCountModal
          countName={submitFor.name}
          lines={varianceLines(submitFor.items)}
          onSubmit={submitCount}
          onClose={() => setSubmitFor(null)}
          notice={<TabletNotice lines={submitNotice} />}
        />
      )}

      <Modal
        open={open}
        onClose={closeForm}
        title={createTitle}
        footer={
          <>
            <Button variant="secondary" className="flex-1" onClick={closeForm}>Batal</Button>
            <Button className="flex-1" loading={busy} onClick={createSC}>{busy ? 'Membuat...' : 'Tambah opname'}</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Input label="Nama *" type="text" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
          {allowCombined && (
            <CountLocationSelect outlets={outlets} warehouses={warehouses} canWarehouse={canWarehouse} value={form.locationKey}
              onChange={(key) => setForm((f) => ({ ...f, locationKey: key, type: typeForLocation(f.type, allowCombined, key) }))} />
          )}
          {locationError && (
            <MessageStrip tone="error">
              Daftar lokasi gagal dimuat. {locationError}{' '}
              <Button variant="secondary" size="sm" onClick={retryLocations}>Coba lagi</Button>
            </MessageStrip>
          )}
          {(allowCombined ? form.locationKey.startsWith('o:') : true) && (
            <Select label="Jenis opname" value={form.type} onChange={(e) => setForm((f) => ({ ...f, type: e.target.value as 'regular' | 'go_live' }))}>
              <option value="regular">Biasa</option>
              <option value="go_live">Go-live</option>
            </Select>
          )}
          {wantsGoLive && (
            <div className="space-y-2">
              {goLiveText && <p role="alert" className="rounded-xl bg-warn-bg px-3 py-2 text-xs text-warn-strong">{goLiveText}</p>}
              {goLiveErr && <p className="text-xs text-gray-500">Pengecekan go-live gagal dimuat. Cek daftar go-live sebelum lanjut.</p>}
              <details className="rounded-xl border border-gray-200 p-3 text-xs text-ink-700">
                <summary className="cursor-pointer font-bold">Daftar go-live</summary>
                <ol className="mt-2 list-decimal space-y-1 pl-4">
                  {GO_LIVE_CHECKLIST.map((step) => <li key={step}>{step}</li>)}
                </ol>
              </details>
            </div>
          )}
          <Input label="Tanggal Rencana" type="date" value={form.plannedDate} onChange={(e) => setForm((f) => ({ ...f, plannedDate: e.target.value }))} />
          <Textarea label="Catatan" rows={2} value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
          {pq.error && (
            <MessageStrip tone="error">
              Daftar produk gagal dimuat. {pq.error}{' '}
              <Button variant="secondary" size="sm" onClick={() => void pq.refetch()}>Coba lagi</Button>
            </MessageStrip>
          )}
          <div className="rounded-xl border border-gray-200 bg-paper-0 p-3 text-xs text-ink-700">
            Cakupan yang dibekukan: <span className="font-bold text-ink-900">{form.locationKey.startsWith('w:') ? 'semua varian produk di gudang ini' : pq.data ? freezeSummary(products) : 'belum dimuat'}</span>
          </div>
          {err && <p className="text-sm text-danger">{err}</p>}
        </div>
      </Modal>
    </div>
  )
}
