import { shiftDay } from '../../lib/businessDay'
import { reportRangeLabel } from '../reports/chooserGroups'

export interface Period {
  dateFrom: string
  dateTo: string
  semua: boolean
}

export function transactionPeriods(today: string) {
  const yesterday = shiftDay(today, -1)
  const month = today.slice(0, 8) + '01'
  const previous = shiftDay(month, -1)
  return [
    { id: 'today', label: 'Hari ini', from: today, to: today },
    { id: 'yesterday', label: 'Kemarin', from: yesterday, to: yesterday },
    { id: 'week', label: '7 hari terakhir', from: shiftDay(today, -6), to: today },
    { id: 'month', label: 'Bulan ini', from: month, to: today },
    { id: 'last', label: 'Bulan lalu', from: previous.slice(0, 8) + '01', to: previous },
    { id: 'all', label: 'Semua tanggal', from: '', to: '' },
  ]
}

export function customPeriodLabel({ dateFrom, dateTo }: Period): string {
  if (dateFrom && dateTo) return reportRangeLabel(dateFrom, dateTo)
  if (dateFrom) return 'Sejak ' + reportRangeLabel(dateFrom, dateFrom)
  return 'Sampai ' + reportRangeLabel(dateTo, dateTo)
}

export interface Filters { status: string; bayar: string; tanda: string }

/** Only selecting open marks lifts the date bounds. Editing another filter leaves the period intact. */
export function appliedFilters(current: Filters, next: Filters): Filters & { semua?: boolean } {
  const { status, bayar, tanda } = next
  return { status, bayar, tanda, ...(tanda === 'open' && current.tanda !== tanda && { semua: true }) }
}
