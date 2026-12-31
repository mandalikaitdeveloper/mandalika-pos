import { useState } from 'react'
import { fetchAllPages, type CashFlow } from '@mandalika/api'
import { api } from '../../api'
import { usePolledQuery } from '../../hooks/usePolledQuery'
import { FULL_LIST_POLL_MS } from '../../hooks/fullListPoll'
import { BRAND } from '../../lib/brand'
import { DataTable, type Column } from '../../ui/DataTable'
import { Pagination } from '../../ui/Pagination'
import { DEFAULT_PAGE_SIZE, totalPagesOf } from './reportFilters'
import { whenShort } from './shiftReport'
import { cashKindLabel, withoutShift } from './shiftlessCash'

interface Props {
  dateFrom: string
  dateTo: string
  outletId: string | null | undefined
  /** The combined view: each row then names its outlet. */
  allOutlets: boolean
  outletName: (id: string) => string
}

const columns = (allOutlets: boolean, outletName: (id: string) => string): Column<CashFlow>[] => [
  { id: 'diterima', header: 'Diterima', nowrap: true, cell: (r) => whenShort(r.createdAt) },
  ...(allOutlets ? [{ id: 'outlet', header: 'Outlet', cell: (r: CashFlow) => outletName(r.outletId) }] : []),
  { id: 'kasir', header: 'Kasir', cell: (r) => r.cashierName || '-' },
  { id: 'jenis', header: 'Jenis', nowrap: true, cell: (r) => cashKindLabel(r.type) },
  { id: 'keterangan', header: 'Keterangan', cell: (r) => r.description },
  { id: 'jumlah', header: 'Jumlah', align: 'right', nowrap: true, cell: (r) => BRAND.currency.format(r.amount) },
]

/** Cash entries that belong to no shift, so no shift recap holds them. Read only; nothing when there are none. */
export function ShiftlessCashPanel({ dateFrom, dateTo, outletId, allOutlets, outletName }: Props) {
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(DEFAULT_PAGE_SIZE)
  const q = usePolledQuery<CashFlow[]>(async () => withoutShift(await fetchAllPages((p, limit) =>
    api.listCashFlows({ withoutShift: true, dateFrom: dateFrom || undefined, dateTo: dateTo || undefined, page: p, limit }))),
  [outletId, dateFrom, dateTo], FULL_LIST_POLL_MS)
  const all = q.data ?? []
  if (!q.error && all.length === 0) return null
  const totalPages = totalPagesOf(all.length, size)
  const shownPage = Math.min(page, totalPages)
  return (
    <div className="space-y-2">
      <p className="max-w-4xl text-[13px] text-ink-700">
        Catatan ini tidak masuk rekap shift mana pun. Tanggal mengikuti saat catatan diterima server. Catatan yang shift-nya
        belum terkirim dari tablet juga tampil di sini.
      </p>
      <DataTable
        title="Kas masuk/keluar tanpa shift" titleCount={q.data ? all.length : undefined} caption="Kas masuk/keluar tanpa shift"
        columns={columns(allOutlets, outletName)} rows={all.slice((shownPage - 1) * size, shownPage * size)} rowKey={(r) => r.id}
        error={q.error ? 'Kas masuk/keluar tanpa shift gagal dimuat.' : null}
        onRetry={() => void q.refetch()}
        footer={all.length > DEFAULT_PAGE_SIZE ? (
          <Pagination page={shownPage} totalPages={totalPages} total={all.length} onChange={setPage}
            pageSize={size} onPageSizeChange={(n) => { setSize(n); setPage(1) }} />
        ) : undefined}
      />
    </div>
  )
}
