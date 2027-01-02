import { useMemo, useRef, useState } from 'react'
import type {
  Outlet,
  Warehouse,
  WarehouseStockRow,
  TransferCreateInput,
} from '@mandalika/api'
import { ArrowLeft, Save } from 'lucide-react'
import { api } from '../../api'
import { usePolledQuery } from '../../hooks/usePolledQuery'
import { useStockDocumentGuard } from '../../hooks/useStockDocumentGuard'
import { newIdempotencyKey } from '../../lib/inventoryApproval'
import { Button } from '../../ui/Button'
import { Select, Textarea, fieldClass } from '../../ui/Field'
import { Card } from '../../ui/Card'
import { MessageStrip } from '../../ui/MessageStrip'
import { PageHeader } from '../../ui/PageHeader'
import { stillUnclear } from '../warehouses/stockWrite'
import { createTransferError } from './transferAction'
import { NO_DEST_HINT, SOURCE_LIMIT_HINT, destAllowed, sourceOutlets, type TransferAccess } from './transferEnds'

type LocKind = 'outlet' | 'warehouse'
interface LocPick {
  kind: LocKind
  id: string
}
const lineKey = (productId: string, variantSize: string) => `${productId}|${variantSize}`

interface TransferFormProps {
  outlets: Outlet[]
  warehouses: Warehouse[]
  /** Which outlets the user covers: decides the sources and destinations on offer. */
  access: TransferAccess
  onCancel: () => void
  /** Called with the new transfer id after a successful create. */
  onCreated: (id: string) => void
  /** Why the outlets or warehouses could not be loaded. */
  locationError?: string | null
  onRetryLocations?: () => void
}

const parse = (v: string): LocPick | null => {
  if (!v) return null
  const idx = v.indexOf(':')
  return { kind: v.slice(0, idx) as LocKind, id: v.slice(idx + 1) }
}

const onHand = (r: WarehouseStockRow) => r.stock

/** Under the source picker when no stock row shows: a failed load is not an empty source. */
export function SourceStockEmpty({ error, onRetry }: { error: string | null; onRetry?: () => void }) {
  if (error) {
    return (
      <MessageStrip tone="error">
        Stok sumber gagal dimuat. {error}{' '}
        {onRetry && <Button variant="secondary" size="sm" onClick={onRetry}>Coba lagi</Button>}
      </MessageStrip>
    )
  }
  return <p className="text-sm text-gray-400">Tidak ada stok di sumber ini.</p>
}

/** Create a draft transfer: pick source + dest (mesh), then qty per source
 *  variant (live on-hand shown so you cannot over-send). */
export function TransferForm({ outlets, warehouses, access, onCancel, onCreated, locationError, onRetryLocations }: TransferFormProps) {
  const [source, setSource] = useState<LocPick | null>(null)
  const [dest, setDest] = useState<LocPick | null>(null)
  const [note, setNote] = useState('')
  const [qty, setQty] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // One key per opened form and never a new one: a repeat of a send that got no answer makes no second draft.
  const [key] = useState(newIdempotencyKey)
  const inFlight = useRef(false)
  const [unclear, setUnclear] = useState(false)
  const dirty = note.trim() !== '' || Object.values(qty).some((v) => v !== '')
  const savedRef = useStockDocumentGuard('transfer', dirty || unclear, busy, unclear
    ? 'Hasil simpan belum pasti: draft ini mungkin sudah tersimpan. Periksa daftar Transfer sebelum membuatnya lagi.'
    : undefined)

  // Options as "kind:id" so a single <select> spans both warehouses + outlets.
  const options = useMemo(
    () => [
      ...warehouses.map((w) => ({ value: `warehouse:${w.id}`, label: `Gudang · ${w.name}` })),
      ...outlets.map((o) => ({ value: `outlet:${o.id}`, label: `Outlet · ${o.name}` })),
    ],
    [warehouses, outlets],
  )

  const sourceValues = new Set([
    ...warehouses.map((w) => `warehouse:${w.id}`),
    ...sourceOutlets(access, outlets).map((o) => `outlet:${o.id}`),
  ])
  const sourceOptions = options.filter((o) => sourceValues.has(o.value))
  const destOptions = options.filter((o) => destAllowed(access, source, parse(o.value)!))
  const pickSource = (next: LocPick | null) => {
    setSource(next)
    if (dest && !destAllowed(access, next, dest)) setDest(null)
  }

  // The source's on-hand. It carries the source it was read for, so another source never shows these rows.
  const sourceKey = source ? `${source.kind}:${source.id}` : ''
  const stockQ = usePolledQuery(
    () => source
      ? api.getTransferLocationStock(source.kind, source.id).then((rows) => ({ source: sourceKey, rows }))
      : Promise.resolve({ source: '', rows: [] as WarehouseStockRow[] }),
    [source?.kind, source?.id],
    60000,
  )
  const loaded = stockQ.data?.source === sourceKey ? stockQ.data.rows : undefined
  const srcRows = loaded ?? []
  const retryStock = () => void stockQ.refetch()

  const submit = async () => {
    if (inFlight.current) return
    if (!source || !dest) {
      setErr('Pilih sumber dan tujuan.')
      return
    }
    if (source.kind === dest.kind && source.id === dest.id) {
      setErr('Sumber dan tujuan tidak boleh sama.')
      return
    }
    if (!loaded) {
      setErr('Stok sumber belum dimuat.')
      return
    }
    const items = srcRows
      .map((r) => {
        const n = Number(qty[lineKey(r.productId, r.variantSize)] ?? '')
        if (!n || n <= 0) return null
        return { productId: r.productId, variantSize: r.variantSize, qty: n }
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
    if (items.length === 0) {
      setErr('Isi qty minimal satu baris.')
      return
    }
    const over = items.find((it) => {
      const row = srcRows.find(
        (r) => r.productId === it.productId && r.variantSize === it.variantSize,
      )
      return row ? it.qty > row.stock : false
    })
    if (over) {
      setErr('Qty melebihi stok sumber.')
      return
    }
    inFlight.current = true
    setBusy(true)
    setErr(null)
    try {
      const body: TransferCreateInput = { source, dest, note: note.trim() || null, items }
      const { id } = await api.createTransfer(body, key)
      savedRef.current = true
      onCreated(id)
    } catch (e: unknown) {
      const still = stillUnclear(unclear, e)
      setUnclear(still)
      setErr(createTransferError(e, still))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Transfer Baru"
        subtitle="Pindahkan stok antar gudang / outlet"
        actions={
          <>
            <Button variant="secondary" icon={<ArrowLeft className="w-4 h-4" />} onClick={onCancel} disabled={busy}>
              Kembali ke Transfer
            </Button>
            <Button icon={<Save className="w-4 h-4" />} onClick={submit} loading={busy}>
              {busy ? 'Menyimpan...' : 'Simpan Draft'}
            </Button>
          </>
        }
      />

      {locationError && (
        <MessageStrip tone="error">
          Daftar lokasi gagal dimuat. {locationError}{' '}
          <Button variant="secondary" size="sm" onClick={onRetryLocations}>Coba lagi</Button>
        </MessageStrip>
      )}

      <Card className="p-5 space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Select
            label="Sumber"
            value={source ? `${source.kind}:${source.id}` : ''}
            onChange={(e) => pickSource(parse(e.target.value))}
            hint={access.wide ? undefined : SOURCE_LIMIT_HINT}
          >
            <option value="">Pilih sumber…</option>
            {sourceOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          <Select
            label="Tujuan"
            value={dest ? `${dest.kind}:${dest.id}` : ''}
            onChange={(e) => setDest(parse(e.target.value))}
            hint={source && destOptions.length === 0 ? NO_DEST_HINT : undefined}
          >
            <option value="">Pilih tujuan…</option>
            {destOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
        <Textarea
          label="Catatan"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          placeholder="Opsional"
        />
      </Card>

      <Card className="p-5">
        {!source ? (
          <p className="text-sm text-gray-400">Pilih sumber untuk melihat stok.</p>
        ) : !loaded && !stockQ.error ? (
          <p role="status" className="text-sm text-gray-400">Memuat stok…</p>
        ) : srcRows.length === 0 ? (
          <SourceStockEmpty error={stockQ.error} onRetry={retryStock} />
        ) : (
          <div>
            {stockQ.error && (
              <MessageStrip tone="error" className="mb-3">
                Data stok terbaru gagal dimuat. {stockQ.error}{' '}
                <Button variant="secondary" size="sm" onClick={retryStock}>Coba lagi</Button>
              </MessageStrip>
            )}
            <div className="grid grid-cols-12 gap-2 px-1 mb-2">
              <span className="col-span-5 text-[11px] font-bold text-gray-400">Produk</span>
              <span className="col-span-2 text-[11px] font-bold text-gray-400">Ukuran</span>
              <span className="col-span-2 text-[11px] font-bold text-gray-400">Stok</span>
              <span className="col-span-3 text-[11px] font-bold text-gray-400">Qty Kirim</span>
            </div>
            <div className="space-y-2 max-h-96 overflow-y-auto">
              {srcRows.map((r) => {
                const key = lineKey(r.productId, r.variantSize)
                return (
                  <div key={key} className="grid grid-cols-12 gap-2 items-center">
                    <span className="col-span-5 text-xs text-gray-600 truncate">{r.productName}</span>
                    <span className="col-span-2 text-xs text-gray-500">{r.variantSize}</span>
                    <span className="col-span-2 text-xs text-gray-500">{onHand(r)}</span>
                    <input
                      type="number"
                      min={0}
                      max={r.stock}
                      value={qty[key] ?? ''}
                      aria-label={`Qty kirim ${r.productName} ${r.variantSize}`}
                      onChange={(e) => setQty((m) => ({ ...m, [key]: e.target.value }))}
                      placeholder="0"
                      className={`${fieldClass} col-span-3 py-1.5`}
                    />
                  </div>
                )
              })}
            </div>
            <p className="text-[11px] text-gray-400 mt-2">
              Hanya baris dengan qty &gt; 0 yang dikirim. Qty tidak boleh melebihi stok.
            </p>
          </div>
        )}
        {err && <p role="alert" className="text-sm text-danger mt-3">{err}</p>}
      </Card>
    </div>
  )
}
