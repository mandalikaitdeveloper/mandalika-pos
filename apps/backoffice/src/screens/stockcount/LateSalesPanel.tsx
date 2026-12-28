import { useState } from 'react'
import { format, parseISO } from 'date-fns'
import { id as idLocale } from 'date-fns/locale'
import type { StockCount } from '@mandalika/api'
import { api, authStore } from '../../api'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { countErrorMessage, withCountScope } from './countScope'
import { MAX_CLOSE, lateSaleRows, lateSaleStatus, openLateSaleLines, type LateSaleRow } from './lateSales'

interface LateSalesPanelProps {
  count: StockCount
  /** A new count of the marked lines was started. */
  onRecounted: (newCountId: string) => void | Promise<void>
  onClosed: () => void | Promise<void>
}

const moment = (iso: string) => format(parseISO(iso), 'dd MMM HH.mm', { locale: idLocale })
const HEADERS = ['Produk', 'Varian', 'Transaksi', 'Terjual', 'Masuk', 'Jumlah', 'Status']

/** The late sales of one opened count: count the lines again, or close a line's marks with a reason. */
export function LateSalesPanel({ count, onRecounted, onClosed }: LateSalesPanelProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [closing, setClosing] = useState<LateSaleRow | null>(null)
  const [closeError, setCloseError] = useState<string | null>(null)
  const rows = lateSaleRows(count)
  if (rows.length === 0) return null
  const open = openLateSaleLines(count).size > 0
  // A transfer receipt booked after its approval is marked like a late sale.
  const receipts = rows.some((r) => r.sale.transferId)
  const sales = rows.some((r) => !r.sale.transferId)
  const title = receipts ? 'Masuk terlambat' : 'Penjualan masuk terlambat'
  const closingReceipts = rows.some((r) => r.sale.transferId && closing?.closes?.includes(r.sale.movementId))

  const recount = async () => {
    setBusy(true)
    setError(null)
    try {
      const { id } = await withCountScope(authStore, count, () => api.recountLateSales(count.id))
      await onRecounted(id)
    } catch (e) {
      setError(countErrorMessage(e, 'Gagal membuat hitung ulang.'))
    } finally {
      setBusy(false)
    }
  }

  const close = async (note: string) => {
    if (!closing?.closes) return
    setBusy(true)
    setCloseError(null)
    try {
      const movementIds = closing.closes.slice(0, MAX_CLOSE)
      await withCountScope(authStore, count, () => api.closeLateSales(count.id, { movementIds, note }))
      setClosing(null)
      await onClosed()
    } catch (e) {
      setCloseError(countErrorMessage(e, 'Gagal menutup tanda.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label={title} className="border-t border-gray-100 px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h3 className="text-sm font-black text-gray-900">{title} ({rows.length})</h3>
          {open && receipts && (
            <p className="text-xs text-ink-700">
              Penerimaan transfer yang menunggu persetujuan dibukukan sesudah barang dihitung, jadi stoknya mungkin tercatat dua kali. Hitung
              ulang baris ini, atau tutup tanda bila stok sudah benar.
            </p>
          )}
          {open && sales && (
            <p className="text-xs text-ink-700">
              Penjualan ini terjadi sebelum barang dihitung, tetapi baru masuk sesudahnya, jadi stoknya mungkin terpotong dua kali. Hitung ulang
              baris ini, atau tutup tanda bila stok sudah benar.
            </p>
          )}
        </div>
        {open && count.status === 'completed' && !count.warehouseId && (
          <Button size="sm" loading={busy && !closing} disabled={busy} onClick={() => void recount()}>
            Hitung ulang baris ini
          </Button>
        )}
      </div>
      {error && <p role="alert" className="mt-2 rounded-xl bg-danger-bg px-4 py-2 text-sm text-danger">{error}</p>}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full">
          <thead className="bg-gray-50">
            <tr>
              {HEADERS.map((h) => (receipts && h === 'Terjual' ? 'Waktu' : h)).map((h) => (
                <th key={h} className={`px-4 py-2 text-xs font-black text-gray-400 uppercase ${h === 'Jumlah' ? 'text-right' : 'text-left'}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {rows.map((row) => (
              <tr key={row.sale.movementId}>
                <td data-col-label="Produk" className="px-4 py-2 text-sm font-bold text-gray-900">{row.productName}</td>
                <td data-col-label="Varian" className="px-4 py-2 text-xs text-gray-600">{row.sale.variantSize}</td>
                <td data-col-label="Transaksi" className="px-4 py-2 text-xs text-gray-600">{row.sale.transferId ? `Terima ${row.sale.orderNumber ?? 'transfer'}` : (row.sale.orderNumber ?? '—')}</td>
                <td data-col-label={receipts ? 'Waktu' : 'Terjual'} className="px-4 py-2 text-xs text-gray-600">{moment(row.sale.soldAt)}</td>
                <td data-col-label="Masuk" className="px-4 py-2 text-xs text-gray-600">{moment(row.sale.arrivedAt)}</td>
                <td data-col-label="Jumlah" className="px-4 py-2 text-sm font-bold text-right tabular-nums">{row.sale.qty}</td>
                <td data-col-label="Status" className="px-4 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    {row.sale.resolution ? <span className="text-gray-600">{lateSaleStatus(row.sale)}</span> : <Badge tone="warning">{lateSaleStatus(row.sale)}</Badge>}
                    {row.closes && (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        aria-label={`Tutup tanda ${row.productName} ${row.sale.variantSize}`}
                        onClick={() => { setCloseError(null); setClosing(row) }}
                      >
                        Tutup tanda
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ConfirmDialog
        key={closing?.sale.movementId ?? 'none'}
        open={!!closing}
        title={`Tutup tanda ${closing?.productName ?? ''} ${closing?.sale.variantSize ?? ''}?`}
        consequence={`${closing?.closes?.length ?? 0} ${closingReceipts ? 'catatan' : 'penjualan'} di baris ini ditandai selesai. Stok tidak berubah; lakukan bila stok sudah benar.`}
        confirmLabel="Tutup tanda"
        input={{ label: 'Alasan', required: true, multiline: true, maxLength: 500 }}
        busy={busy}
        error={closeError}
        onConfirm={(note) => close(note ?? '')}
        onCancel={() => setClosing(null)}
      />
    </section>
  )
}
