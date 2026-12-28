import type { StockCountImportReport, StockCountImportRequest, StockCountImportRow } from '@mandalika/api'
import { signed } from '../../lib/inventoryApproval'
import { movedMoment } from './movedLines'

type RowWarning = StockCountImportRow['warnings'][number]

/** Row warning codes (the contract's StockCountImportWarning) in Indonesian. */
export const WARNING_LABEL: Record<RowWarning, string> = {
  unknown_code: 'Kode tidak dikenal',
  ambiguous_sku: 'SKU ganda, pakai barcode',
  not_on_count: 'Bukan bagian dari opname ini (tidak disimpan)',
  stock_moved_since_start: 'Stok bergerak sejak opname dimulai',
  baseline_replaced: 'Baseline input manual bisa diganti oleh hasil scan',
  sku_narrowed: 'SKU dipakai beberapa produk; dicocokkan ke baris di opname ini',
}

/** Unknown or ambiguous codes, bad rows and file errors block "Terapkan" (the server refuses them too). */
export function hasBlockingErrors(r: StockCountImportReport): boolean {
  return (
    r.summary.unknown > 0 ||
    r.summary.ambiguous > 0 ||
    r.fileIssues.some((f) => f.severity === 'error') ||
    r.issues.some((i) => i.severity === 'error')
  )
}

/** When the shelf of the moved lines was scanned, or skip them. */
export type MovedChoice = NonNullable<StockCountImportRequest['movedChoice']>

export const MOVED_CHOICES: readonly { value: MovedChoice; label: string }[] = [
  { value: 'after_movement', label: 'Setelah stok bergerak' },
  { value: 'before_movement', label: 'Sebelum stok bergerak' },
  { value: 'skip', label: 'Tidak yakin: lewati baris itu dan hitung ulang' },
]

/** A server that does not report movedLines asks nothing. */
export const movedLineCount = (r: StockCountImportReport): number => r.movedLines ?? 0

/** Lines that skip still stores: matched, not moved, with a new number. null: the rows shown are not all of them. */
export function savedWithSkip(r: StockCountImportReport): number | null {
  const s = r.summary
  if (r.rows.length < s.matched + s.unknown + s.ambiguous + s.notOnCount) return null
  return r.rows.filter((row) => row.matchedLine && row.movedQty === undefined && row.previous !== row.counted).length
}

/** Apply is useful only when it would store something: a new number, or the answer about a moved line. */
export function canApplyCount(r: StockCountImportReport | null, busy: boolean, choice?: MovedChoice | null): boolean {
  if (!r || busy || hasBlockingErrors(r)) return false
  if (movedLineCount(r) === 0) return r.summary.changed > 0
  if (!choice) return false
  return choice !== 'skip' || savedWithSkip(r) !== 0
}

/** The Idempotency-Key of an apply: kept for a retry of the same choice, new when the choice changed. */
export interface ApplyKey {
  choice: MovedChoice | null
  key: string
}
export function keyFor(prev: ApplyKey | null, choice: MovedChoice | null, make: () => string): ApplyKey {
  return prev && prev.choice === choice ? prev : { choice, key: make() }
}

/** What an applied upload stored. */
export function appliedText(r: StockCountImportReport): string {
  const skipped = r.movedChoice === 'skip' ? r.skippedLines ?? 0 : 0
  if (skipped > 0) {
    const saved = savedWithSkip(r)
    return `${saved === null ? 'Baris lain' : `${saved} baris`} tersimpan, ${skipped} baris yang stoknya bergerak dilewati: hitung ulang baris itu.`
  }
  if (r.summary.changed === 0 && movedLineCount(r) > 0) return 'Jumlah tidak berubah. Jawaban kapan rak discan sudah disimpan.'
  return `${r.summary.changed} baris tersimpan.`
}

/** The note of one row: its warnings, a moved line with how much and when. */
export function rowWarnings(row: StockCountImportRow, now: Date = new Date()): string {
  return row.warnings
    .map((w) => {
      const label = WARNING_LABEL[w] ?? w
      if (w !== 'stock_moved_since_start' || row.movedQty === undefined || !row.firstMovedAt || !row.lastMovedAt) return label
      const count = row.movementCount ?? 1
      const when =
        count > 1
          ? `${count} kali, ${movedMoment(row.firstMovedAt, now)} - ${movedMoment(row.lastMovedAt, now)}`
          : `terakhir ${movedMoment(row.lastMovedAt, now)}`
      return `${label} (${signed(row.movedQty)}, ${when})`
    })
    .join('; ')
}

export function summaryChips(r: StockCountImportReport): { key: string; label: string; value: number; bad: boolean }[] {
  const s = r.summary
  return [
    { key: 'matched', label: 'Cocok', value: s.matched, bad: false },
    { key: 'changed', label: 'Akan diubah', value: s.changed, bad: false },
    { key: 'uncounted', label: 'Belum dihitung', value: s.uncounted, bad: false },
    { key: 'notOnCount', label: 'Bukan di opname', value: s.notOnCount, bad: false },
    { key: 'unknown', label: 'Tidak dikenal', value: s.unknown, bad: s.unknown > 0 },
    { key: 'ambiguous', label: 'SKU ganda', value: s.ambiguous, bad: s.ambiguous > 0 },
  ]
}

/** The 422 body carries the report under data. */
export function reportFromErrorBody(body: unknown): StockCountImportReport | null {
  if (typeof body !== 'object' || body === null) return null
  const data = (body as { data?: unknown }).data
  return data && typeof data === 'object' && 'summary' in data ? (data as StockCountImportReport) : null
}
