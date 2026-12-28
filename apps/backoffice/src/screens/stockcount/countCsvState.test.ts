import { describe, expect, it } from 'vitest'
import type { StockCountImportReport } from '@mandalika/api'
import {
  appliedText,
  canApplyCount,
  hasBlockingErrors,
  keyFor,
  movedLineCount,
  reportFromErrorBody,
  rowWarnings,
  savedWithSkip,
} from './countCsvState'

const report = (over: Partial<StockCountImportReport['summary']> = {}, extra: Partial<StockCountImportReport> = {}): StockCountImportReport => ({
  kind: 'stock_count',
  delimiter: ',',
  fileSha256: 'abc',
  totalRows: 2,
  summary: { matched: 2, unknown: 0, ambiguous: 0, notOnCount: 0, uncounted: 1, changed: 2, digest: 'd', ...over },
  fileIssues: [],
  issues: [],
  rows: [],
  uncounted: [],
  ...extra,
})

describe('count CSV state', () => {
  it('allows apply only for a clean file that changes something', () => {
    expect(canApplyCount(report(), false)).toBe(true)
    expect(canApplyCount(report({ changed: 0 }), false)).toBe(false)
    expect(canApplyCount(report(), true)).toBe(false)
    expect(canApplyCount(null, false)).toBe(false)
  })

  it('blocks on unknown or ambiguous codes and on error issues', () => {
    expect(hasBlockingErrors(report({ unknown: 1 }))).toBe(true)
    expect(hasBlockingErrors(report({ ambiguous: 1 }))).toBe(true)
    expect(
      hasBlockingErrors(report({}, { issues: [{ row: 1, line: 2, severity: 'error', code: 'invalid_qty', message: 'x' }] })),
    ).toBe(true)
    expect(
      hasBlockingErrors(report({}, { issues: [{ row: 1, line: 2, severity: 'warning', code: 'not_on_count', message: 'x' }] })),
    ).toBe(false)
  })

  it('labels row warnings and reads the 422 report', () => {
    expect(rowWarnings({ row: 1, code: 'x', counted: 1, warnings: ['stock_moved_since_start'] })).toContain('bergerak')
    expect(reportFromErrorBody({ data: report(), error: 'x' })?.kind).toBe('stock_count')
    expect(reportFromErrorBody({ error: 'x' })).toBeNull()
  })
})

type Row = StockCountImportReport['rows'][number]
const row = (n: number, over: Partial<Row> = {}): Row => ({
  row: n, code: `c${n}`, counted: 8, warnings: [], matchedLine: { productId: `p${n}`, variantSize: '30ml' }, ...over,
})
/** Three matched lines: moved and changed, not moved and changed, not moved and unchanged. */
const movedReport = (over: Partial<StockCountImportReport['summary']> = {}) =>
  report(
    { matched: 3, changed: 2, ...over },
    { movedLines: 1, rows: [row(1, { movedQty: -2 }), row(2), row(3, { previous: 8 })] },
  )

describe('count CSV moved lines', () => {
  it('needs a choice when lines moved, and then also applies unchanged numbers', () => {
    expect(canApplyCount(movedReport(), false)).toBe(false)
    expect(canApplyCount(movedReport(), false, 'after_movement')).toBe(true)
    expect(canApplyCount(movedReport({ changed: 0 }), false, 'before_movement')).toBe(true)
  })

  it('counts what skip would store, and refuses when that is nothing', () => {
    expect(savedWithSkip(movedReport())).toBe(1)
    expect(canApplyCount(movedReport(), false, 'skip')).toBe(true)
    const onlyMoved = report({ matched: 1, changed: 1 }, { movedLines: 1, rows: [row(1, { movedQty: 0 })] })
    expect(savedWithSkip(onlyMoved)).toBe(0)
    expect(canApplyCount(onlyMoved, false, 'skip')).toBe(false)
  })

  it('does not guess what skip stores when the rows are cut off', () => {
    const cut = report({ matched: 900, changed: 900 }, { movedLines: 3, rows: [row(1, { movedQty: -1 })] })
    expect(savedWithSkip(cut)).toBeNull()
    expect(canApplyCount(cut, false, 'skip')).toBe(true)
  })

  it('asks nothing of a server without movedLines', () => {
    expect(movedLineCount(report())).toBe(0)
    expect(canApplyCount(report(), false)).toBe(true)
  })

  it('keeps the safety key for the same choice and renews it for another', () => {
    let n = 0
    const make = () => `k${++n}`
    const first = keyFor(null, 'skip', make)
    expect(keyFor(first, 'skip', make)).toBe(first)
    expect(keyFor(first, 'after_movement', make).key).not.toBe(first.key)
  })

  it('says what was stored', () => {
    expect(appliedText(report())).toContain('2 baris tersimpan')
    expect(appliedText({ ...movedReport(), movedChoice: 'skip', skippedLines: 1 })).toContain('1 baris tersimpan, 1 baris')
    expect(appliedText({ ...movedReport({ changed: 0 }), movedChoice: 'after_movement' })).toContain('Jumlah tidak berubah')
  })

  it('notes how much a line moved and when, and does not promise the baseline is replaced', () => {
    const now = new Date(2026, 4, 10, 17)
    const at = (h: number) => new Date(2026, 4, 10, h).toISOString()
    const one = row(1, { warnings: ['stock_moved_since_start'], movedQty: -2, movementCount: 1, firstMovedAt: at(9), lastMovedAt: at(9) })
    expect(rowWarnings(one, now)).toBe('Stok bergerak sejak opname dimulai (-2, terakhir 09.00)')
    expect(rowWarnings({ ...one, movementCount: 2, lastMovedAt: at(11) }, now)).toContain('(-2, 2 kali, 09.00 - 11.00)')
    expect(rowWarnings(row(1, { warnings: ['baseline_replaced'] }))).toContain('bisa diganti')
  })
})
