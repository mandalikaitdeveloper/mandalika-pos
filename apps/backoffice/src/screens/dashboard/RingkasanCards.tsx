import { type ReactNode, useState } from 'react'
import { Modal } from '../../ui/Modal'
import { ListSearch } from '../../ui/Field'
import { Button } from '../../ui/Button'
import { ChevronRight, CircleCheck, TriangleAlert } from 'lucide-react'
import type { Product } from '@mandalika/api'
import { BRAND } from '../../lib/brand'
import { formatCount } from '../../lib/countLabel'
import { Link } from '../../lib/router/Link'
import { Badge } from '../../ui/Badge'
import { Card } from '../../ui/Card'
import { MessageStrip } from '../../ui/MessageStrip'
import { RankedList } from './components'
import { lowStock, type PromoUsage, type StockRow } from './metrics'

const PREVIEW_ROWS = 4

export const CARD_TITLE = 'text-base font-semibold tracking-tight text-ink-900'
const LINK_CLASS =
  'inline-flex min-h-6 max-lg:min-h-11 items-center gap-0.5 rounded text-sm font-bold text-brand-strong hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-strong'

/** A card's top-right link ("Lihat transaksi >"). */
export function CardLink({ to, children }: { to: string; children: string }) {
  return (
    <Link to={to} className={LINK_CLASS}>
      {children}
      <ChevronRight className="h-4 w-4" aria-hidden="true" />
    </Link>
  )
}

/**
 * Stok produk: everyone who can open Ringkasan sees it. Only the link to Inventori follows that tab's permission.
 * `products` is undefined while the list has never loaded; `error` means the last refresh failed.
 */
export function StockCard({ canOpenInventory, products, loading, error, onRetry }: {
  canOpenInventory: boolean
  products: Product[] | undefined
  loading: boolean
  error: boolean
  onRetry?: () => void
}) {
  const [open, setOpen] = useState(false)
  const stock = products ? lowStock(products) : []
  const outCount = stock.filter(s => s.stock <= 0).length
  const lowCount = stock.length - outCount
  const warning = error && <MessageStrip tone={products ? 'warning' : 'error'}>
    {products ? 'Pembaruan stok gagal. Data terakhir ditampilkan.' : 'Stok belum dapat dimuat.'}
    {onRetry && <Button variant="secondary" size="sm" onClick={onRetry}>Coba lagi</Button>}
  </MessageStrip>
  const hasVariants = products?.some(p => p.isActive !== false && p.variants.length > 0)
  return (
    <Card className="overview-stock">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className={CARD_TITLE}>Stok produk</h2>
          <p className="text-xs text-ink-500">Kondisi saat ini</p>
        </div>
        {stock.length > 0 && <p className="flex items-center gap-1.5 text-[13px] font-medium">
          <TriangleAlert className="size-4 text-warn" aria-hidden="true" />
          {formatCount(outCount)} habis · {formatCount(lowCount)} menipis
        </p>}
      </div>
      <div className="my-2 grow">
        {warning}
        {loading ? <p>Memuat stok…</p> : !products ? null : !hasVariants ? (
          <p className="py-4 text-ink-500">Belum ada varian aktif.</p>
        ) : stock.length ? <StockRows rows={stock.slice(0, PREVIEW_ROWS)} /> : (
          <p className="flex items-center gap-2 py-4 text-sm text-ink-700">
            <CircleCheck className="size-5 text-ok" aria-hidden="true" />Semua stok aman
          </p>
        )}
      </div>
      {(stock.length > PREVIEW_ROWS || canOpenInventory) && <div className="overview-foot">
        {stock.length > PREVIEW_ROWS && (
          <button type="button" className="min-h-8 text-ink-500 hover:underline max-lg:min-h-11" aria-haspopup="dialog" onClick={() => setOpen(true)}>
            {PREVIEW_ROWS} dari {formatCount(stock.length)} varian
          </button>
        )}
        {canOpenInventory && <CardLink to="#/inventori/stok">Inventori</CardLink>}
      </div>}
      {open && <StockDetails warning={warning} rows={stock} close={() => setOpen(false)} />}
    </Card>
  )
}

function StockRows({ rows }: { rows: StockRow[] }) {
  return <div className="divide-y divide-paper-2">
    {rows.map((s, i) => (
      <div key={i} className="flex items-center justify-between gap-2 py-1.5 text-[13px]">
        <span className="min-w-0 wrap-anywhere text-ink-700">{s.name}</span>
        <Badge tone={s.stock <= 0 ? 'danger' : 'warning'} className="shrink-0 rounded px-2 py-0.5 font-semibold">
          {s.stock <= 0 ? 'Habis' : 'Sisa ' + formatCount(s.stock)}
        </Badge>
      </div>
    ))}
  </div>
}

function StockDetails({ rows, close, warning }: { rows: StockRow[]; close: () => void; warning: ReactNode }) {
  const [query, setQuery] = useState('')
  const filtered = rows.filter(s => s.name.toLowerCase().includes(query.trim().toLowerCase()))
  return <Modal open title="Stok habis dan menipis" onClose={close} confirmDiscard={false}>
    {warning}
    <ListSearch label="Cari varian" value={query} onChange={setQuery} />
    {filtered.length ? <StockRows rows={filtered} /> : <p className="mt-4">Tidak ada varian yang cocok.</p>}
  </Modal>
}

/**
 * Promosi: everyone who can open Ringkasan sees it. Usage and value come from the orders, so they show even when the
 * promotion list failed to load (`error`; then every discount label on the orders is counted, manual ones included).
 * While the list is still loading (`loading`) there are no numbers yet. Only the link to Daftar promosi follows the
 * promotions permission.
 */
export function PromoCard({ canOpenPromotions, promo, error, loading, refreshFailed = false, onRetry, salesWarning }: {
  canOpenPromotions: boolean
  promo: PromoUsage
  /** The promotion list never loaded: the numbers count every discount label on the orders. */
  error: boolean
  loading: boolean
  /** A refresh failed but an earlier list is still used. */
  onRetry?: () => void
  refreshFailed?: boolean
  salesWarning?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const warning = (error || refreshFailed) && <MessageStrip tone="warning" className="mb-3">
    {error ? 'Daftar promosi gagal dimuat. Angka di bawah mencakup semua diskon, termasuk manual dan kode.'
      : 'Daftar nama promosi belum dapat diperbarui.'}
    {onRetry && <Button variant="secondary" size="sm" onClick={onRetry}>Coba lagi</Button>}
  </MessageStrip>
  const used = promo.rows.filter(r => r.count > 0)
  const list = (rows: PromoUsage['rows']) => (
    <RankedList rows={rows.map(r => ({ name: r.name, right: formatCount(r.count) }))}
      empty={error ? 'Tidak ada diskon pada periode ini.' : 'Belum ada promosi yang digunakan pada periode ini.'} />
  )
  return (
    <Card className="overview-promo">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className={CARD_TITLE}>Promosi</h2>
        {canOpenPromotions && <CardLink to="#/promosi/daftar">Daftar promosi</CardLink>}
      </div>
      {warning}
      {loading ? <p className="text-sm text-ink-500">Memuat promosi…</p> : <>
        <div className="overview-promo-body">
          <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
            <div>
              <p className="text-xs text-ink-500">Penggunaan</p>
              <p className="text-lg font-semibold">{formatCount(promo.totalCount)}</p>
            </div>
            <div className="text-right">
              <p className="text-xs text-ink-500">{error ? 'Total diskon' : 'Nilai promosi'}</p>
              <p className="text-lg font-semibold">{BRAND.currency.format(promo.totalAmount)}</p>
            </div>
          </div>
          {list(used.slice(0, PREVIEW_ROWS))}
        </div>
        {used.length > PREVIEW_ROWS && <button type="button" className="overview-link" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          Lihat {formatCount(used.length)} {error ? 'diskon' : 'promosi'}<ChevronRight aria-hidden="true" size={16} />
        </button>}
        <Modal open={open} title={error ? 'Penggunaan diskon' : 'Penggunaan promosi'} onClose={() => setOpen(false)}>
          {salesWarning}
          {warning}
          {list(used)}
        </Modal>
      </>}
    </Card>
  )
}
