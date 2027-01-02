import { useRef, useState } from 'react'
import { CalendarDays, ChevronDown, ListFilter, RotateCcw, X } from 'lucide-react'
import { Button } from '../../ui/Button'
import { Input, ListSearch, Select } from '../../ui/Field'
import { SALE_MARKS } from '../../lib/saleMarks'
import { orderStatusLabel } from '../../lib/orderStatus'
import { dateRangeError } from '../reports/reportFilters'
import { FilterPopup } from './FilterPopup'
import { appliedFilters, customPeriodLabel, transactionPeriods, type Filters, type Period } from './transactionFilterModel'
import { SALES_STATUSES, TRANSACTION_STATUSES } from '../reports/orderQuery'

interface Values extends Period, Filters { q: string }
interface Props {
  value: Values
  today: string
  payments: readonly { id: string; label: string }[]
  onChange: (patch: Partial<Values>) => void
  /** Rekap penjualan shows the outlet scope instead of receipt search. */
  scope?: string
}

const clear: Filters = { status: '', bayar: '', tanda: '' }
type Draft = { kind: 'dates'; dateFrom: string; dateTo: string } | ({ kind: 'filters' } & Filters)

export function TransactionFilterFields({ value, payments, recap, onChange }: {
  value: Filters
  payments: Props['payments']
  recap: boolean
  onChange: (patch: Partial<Filters>) => void
}) {
  return <>
    <Select label="Status" value={value.status} onChange={e => onChange({ status: e.target.value })}>
      <option value="">Semua status</option>
      {(recap ? SALES_STATUSES : TRANSACTION_STATUSES).map(id => <option value={id} key={id}>{orderStatusLabel(id)}</option>)}
    </Select>
    <Select label="Pembayaran" value={value.bayar} onChange={e => onChange({ bayar: e.target.value })}>
      <option value="">Semua metode</option>
      {payments.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
    </Select>
    {recap ? <p className="text-xs text-ink-500">CSV refund hanya mengikuti outlet dan tanggal refund.</p> : (
      <Select label="Tanda" value={value.tanda} onChange={e => onChange({ tanda: e.target.value })}>
        <option value="">Semua tanda</option>
        {SALE_MARKS.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </Select>
    )}
  </>
}

export function TransactionFilters({ value, today, payments, onChange, scope }: Props) {
  const [draft, setDraft] = useState<Draft | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const period = useRef<HTMLSelectElement>(null)
  const recap = scope !== undefined
  const searching = !!value.q.trim()
  const dates = draft?.kind === 'dates'
  const anchor = dates ? period : trigger
  const title = recap ? 'Filter rekap penjualan' : 'Filter transaksi'
  const presets = transactionPeriods(today)
  const mode = searching || value.semua ? 'all'
    : presets.find(p => p.from === value.dateFrom && p.to === value.dateTo)?.id ?? 'custom'
  const custom = mode === 'custom' ? customPeriodLabel(value) : ''
  const tags = [
    { key: 'status', label: 'Status', name: value.status && orderStatusLabel(value.status) },
    { key: 'bayar', label: 'Pembayaran', name: payments.find(p => p.id === value.bayar)?.label ?? value.bayar },
    { key: 'tanda', label: 'Tanda', name: SALE_MARKS.find(([id]) => id === value.tanda)?.[1] },
  ].filter(t => t.name)
  const error = dates && dateRangeError(draft.dateFrom, draft.dateTo)

  function close(restoreFocus: boolean) {
    setDraft(null)
    if (restoreFocus) anchor.current?.focus({ preventScroll: true })
  }

  function selectPeriod(id: string) {
    const preset = presets.find(p => p.id === id)
    if (!preset) {
      setDraft({ kind: 'dates', dateFrom: mode === 'all' ? today : value.dateFrom, dateTo: mode === 'all' ? today : value.dateTo })
      return
    }
    // Transaksi has its own all-days switch. The recap represents unbounded endpoints in the URL.
    const all = preset.id === 'all'
    onChange({ dateFrom: all && !recap ? today : preset.from, dateTo: all && !recap ? today : preset.to, semua: all })
  }

  function apply() {
    if (!draft || error) return
    if (draft.kind === 'filters') onChange(appliedFilters(value, draft))
    else if (!draft.dateFrom && !draft.dateTo) selectPeriod('all')
    else onChange({ dateFrom: draft.dateFrom, dateTo: draft.dateTo, semua: false })
    close(true)
  }

  const surface = draft && (
    <FilterPopup anchor={anchor} title={dates ? 'Rentang tanggal' : title} onClose={close}
      footer={<div className="report-filter-footer">
        <Button variant="ghost" icon={<RotateCcw size={15} />} onClick={() => setDraft(dates
          ? { kind: 'dates', dateFrom: today, dateTo: today } : { kind: 'filters', ...clear })}>Atur ulang</Button>
        <Button onClick={apply} disabled={!!error}>Terapkan</Button>
      </div>}>
      <div className="report-filter-fields">
        {dates ? <>
          <Input type="date" label="Dari tanggal" value={draft.dateFrom} onChange={e => setDraft({ ...draft, dateFrom: e.target.value })} />
          <Input type="date" label="Sampai tanggal" value={draft.dateTo} onChange={e => setDraft({ ...draft, dateTo: e.target.value })} />
          {error && <p role="alert" data-testid="draft-range-error" className="text-sm text-danger">{error}</p>}
        </> : <>
          <TransactionFilterFields value={draft} payments={payments} recap={recap} onChange={change => setDraft({ ...draft, ...change })} />
          {draft.tanda === 'open' && value.tanda !== 'open' && !value.semua &&
            <p className="text-xs text-ink-500">Periode akan berubah ke semua tanggal agar tanda lama ikut terlihat.</p>}
        </>}
      </div>
    </FilterPopup>
  )

  return (
    <div role="search" className="report-controls" aria-label={title}>
      <div className="report-tools">
        {recap ? <p data-filter-scope="" className="flex-1 text-[13px] text-ink-700">{scope} · Hari bisnis tiap outlet</p>
          : <div className="min-w-0 flex-1"><ListSearch label="Cari transaksi" placeholder="No. struk, kasir, atau pelanggan"
              value={value.q} onChange={q => onChange({ q })} /></div>}
        <div className="report-period">
          <CalendarDays size={17} aria-hidden="true" />
          <select ref={period} aria-label="Periode" disabled={searching} value={mode} title={custom || undefined}
            onChange={e => selectPeriod(e.target.value)}>
            {custom && <option value="custom" hidden>{custom}</option>}
            {presets.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            <option value="edit">{custom ? 'Ubah tanggal…' : 'Pilih tanggal…'}</option>
          </select>
          <ChevronDown size={16} aria-hidden="true" />
        </div>
        {dates && surface}
        <button ref={trigger} type="button" className="report-filter-trigger" aria-haspopup="dialog" aria-expanded={!!draft && !dates}
          onClick={() => draft ? close(true) : setDraft({ kind: 'filters', status: value.status, bayar: value.bayar, tanda: value.tanda })}>
          <ListFilter size={18} aria-hidden="true" />
          {tags.length ? `Filter (${tags.length})` : 'Filter'}
          <ChevronDown size={15} aria-hidden="true" />
        </button>
        {!dates && surface}
      </div>
      {searching && <p role="status" className="mt-2 text-xs text-ink-500">Pencarian mencakup semua tanggal.</p>}
      {custom && <p className="mt-2 text-xs text-ink-500 min-[760px]:hidden">{custom}</p>}
      {tags.length > 0 && (
        <div className="report-tags" role="group" aria-label="Filter aktif">
          {tags.map(({ key, label, name }) => (
            <button type="button" key={key} aria-label={`Hapus ${label.toLowerCase()} ${name}`}
              onClick={() => { onChange({ [key]: '' }); trigger.current?.focus() }}>
              <span><span className="min-[600px]:inline hidden">{label}: </span><strong>{name}</strong></span>
              <X size={15} aria-hidden="true" />
            </button>
          ))}
          <button type="button" className="clear-tags" onClick={() => { onChange(clear); trigger.current?.focus() }}>Hapus semua</button>
        </div>
      )}
    </div>
  )
}
