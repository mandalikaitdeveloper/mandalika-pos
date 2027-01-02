import { useState } from 'react'
import type { ChangeLogEntry } from '@mandalika/api'
import { History, RefreshCw } from 'lucide-react'
import { api } from '../api'
import { usePolledQuery } from '../hooks/usePolledQuery'
import { useLastKnown } from '../lib/useLastKnown'
import { usePastEndRedirect } from '../lib/pastEndRedirect'
import { useListState, type ListSchema } from '../lib/router/useListState'
import { Button } from '../ui/Button'
import { DataTable, type Column } from '../ui/DataTable'
import { EmptyState } from '../ui/EmptyState'
import { FilterBar } from '../ui/FilterBar'
import { MessageStrip } from '../ui/MessageStrip'
import { PageHeader } from '../ui/PageHeader'
import { Pagination } from '../ui/Pagination'
import { ChangeDetail } from './changeLog/ChangeDetail'
import { actionLabel, rowLabel, summary, TYPE_OPTIONS, typeLabel, whoLabel } from './changeLog/changeLogView'
import { exportTime } from './loginHistory/exportLoginHistory'
import { DEFAULT_PERIOD, loginFilterError, PERIOD_OPTIONS, PERIODS, periodRange, rangeLabel } from './loginHistory/loginHistoryView'
import { PAGING_SCHEMA, dayOf, dayToQuery, enumOf, pageOf, pageSizeOf } from './reports/reportFilters'
import './changeLog/changeLog.css'

interface ChangeLogState {
  periode: string
  dari: string
  sampai: string
  jenis: string
  q: string
  hal: number
  per: number
  [key: string]: string | number
}

const SCHEMA: ListSchema<ChangeLogState> = {
  periode: { key: 'periode', default: DEFAULT_PERIOD },
  dari: { key: 'dari', default: '' },
  sampai: { key: 'sampai', default: '' },
  jenis: { key: 'jenis', default: '' },
  q: { key: 'q', default: '' },
  hal: PAGING_SCHEMA.hal,
  per: PAGING_SCHEMA.per,
}

const TYPE_VALUES = ['', ...TYPE_OPTIONS.map(o => o.value)]

const COLUMNS: Column<ChangeLogEntry>[] = [
  {
    id: 'data', header: 'Data', hideable: false,
    cell: (r) => (
      <>
        <span className="change-name">{rowLabel(r)}</span>
        {rowLabel(r) !== typeLabel(r.entityType) && <span className="change-type">{typeLabel(r.entityType)}</span>}
      </>
    ),
  },
  { id: 'action', header: 'Tindakan', cell: r => actionLabel(r.action) },
  {
    id: 'changes', header: 'Perubahan',
    cell: (r) => {
      const { text, more } = summary(r)
      return (
        <>
          <span className="change-first">{text}</span>
          {more > 0 && <span className="change-more">+{more} lainnya</span>}
        </>
      )
    },
  },
  { id: 'who', header: 'Oleh', cell: r => whoLabel(r) },
  {
    id: 'time', header: 'Waktu (WIB)',
    cell: (r) => {
      // The day and the clock each stay whole, one under the other.
      const [day, clock] = exportTime(r.occurredAt).split(' ')
      return <time dateTime={r.occurredAt}><span>{day}</span> <span>{clock}</span></time>
    },
  },
]

/** "Riwayat Perubahan": who changed which user, right, price, promotion, code, outlet, warehouse or setting, newest first. Admin only. */
export default function ChangeLog() {
  const [state, setState] = useListState(SCHEMA)
  const [opened, setOpened] = useState<ChangeLogEntry | null>(null)
  const [refreshing, setRefreshing] = useState(false)

  const page = pageOf(state.hal)
  const pageSize = pageSizeOf(state.per)
  const periode = enumOf(state.periode, PERIODS, DEFAULT_PERIOD)
  const { from, to } = periodRange(periode, dayOf(state.dari, ''), dayOf(state.sampai, ''))
  const type = enumOf(state.jenis, TYPE_VALUES, '')
  const search = state.q.trim()
  const invalid = loginFilterError(from, to, search, false)

  const q = usePolledQuery(
    async () => {
      if (invalid) return undefined
      const filters: Record<string, string | number> = { from, to, page, limit: pageSize }
      if (type) filters.type = type
      if (search) filters.q = search
      return api.listChangeLog(filters)
    },
    [from, to, type, search, page, pageSize, invalid],
  )
  const rows = q.data?.data ?? []
  const total = q.data?.meta?.total ?? 0
  // Kept across page / size changes; any filter change drops it.
  const shownTotal = useLastKnown(q.data ? total : undefined, [from, to, type, search].join('|'), q.data)
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  usePastEndRedirect(q, page, rows.length, totalPages, (p) => setState({ hal: p }, { replace: true }))

  const refresh = async () => {
    setRefreshing(true)
    try {
      await q.refetch()
    } finally {
      setRefreshing(false)
    }
  }
  const activeCount = [periode !== DEFAULT_PERIOD, type, search].filter(Boolean).length
  const reset = () => setState({ periode: DEFAULT_PERIOD, dari: '', sampai: '', jenis: '', q: '', hal: 1 })

  return (
    <div className="change-log p-6 space-y-5">
      <PageHeader title="Riwayat Perubahan" subtitle="Siapa mengubah pengguna, harga, promosi, kode diskon, outlet, gudang, dan pengaturan." />
      <FilterBar onReset={reset} activeCount={activeCount}>
        <FilterBar.Search label="Cari nama pengguna atau data" labelPosition="above" value={state.q}
          onChange={value => setState({ q: value, hal: 1 }, { replace: true })} />
        <FilterBar.Select label="Periode" labelPosition="above" value={periode} options={PERIOD_OPTIONS}
          onChange={value => setState({ periode: value, hal: 1 })} />
        <FilterBar.Select label="Jenis" labelPosition="above" value={type}
          options={[{ value: '', label: 'Semua' }, ...TYPE_OPTIONS]}
          onChange={value => setState({ jenis: value, hal: 1 })} />
        {periode === 'sendiri' && (
          <FilterBar.DateRange from={from} to={to}
            onChange={range => setState({
              dari: range.from ? dayToQuery(range.from) : from, sampai: range.to ? dayToQuery(range.to) : to, hal: 1,
            })} />
        )}
      </FilterBar>
      {invalid ? (
        <MessageStrip tone="error">{invalid}</MessageStrip>
      ) : (
        <DataTable
          caption="Riwayat perubahan"
          title="Daftar perubahan"
          titleCount={shownTotal}
          titleDescription={`${rangeLabel(from, to)} WIB`}
          titleActions={
            <Button size="sm" variant="ghost" icon={<RefreshCw size={16} />} disabled={q.loading} loading={refreshing} onClick={refresh}>
              Muat ulang
            </Button>
          }
          columns={COLUMNS}
          rows={rows}
          rowKey={r => r.id}
          loading={q.loading && !rows.length}
          error={q.error ? (q.data ? 'Pembaruan gagal. Daftar masih menampilkan data terakhir.' : 'Riwayat perubahan gagal dimuat.') : null}
          onRetry={refresh}
          empty={
            <EmptyState icon={<History />} title={activeCount ? 'Tidak ada perubahan yang cocok' : 'Belum ada perubahan pada periode ini'}
              subtitle={activeCount ? 'Ubah filter atau pilih Atur ulang filter.' : 'Pilih periode yang lebih panjang untuk melihat riwayat sebelumnya.'} />
          }
          onRowClick={setOpened}
          selectedKey={opened?.id ?? null}
          columnPrefsKey="mandalika.bo.changeLog.columns"
          footer={total > 0 && (
            <Pagination page={page} totalPages={totalPages} total={total}
              onChange={hal => setState({ hal })} pageSize={pageSize}
              onPageSizeChange={per => setState({ per, hal: 1 })} />
          )}
        />
      )}
      <div className="change-notes">
        <p>Riwayat disimpan 24 bulan.</p>
        <p>Password dan PIN tidak pernah dicatat, hanya bahwa keduanya diganti. Persetujuan stok, refund, pembatalan, dan rilis tablet punya riwayat sendiri.</p>
      </div>
      {opened && <ChangeDetail entry={opened} onClose={() => setOpened(null)} />}
    </div>
  )
}
