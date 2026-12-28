import { format, isSameDay, parseISO } from 'date-fns'
import { id as idLocale } from 'date-fns/locale'
import { ApiError, type StockCountItem, type StockCountMovedLine } from '@mandalika/api'
import { signed } from '../../lib/inventoryApproval'

/** When the shelf of a moved line was counted: before the first of its movements or after the last. */
export type CountedWhen = NonNullable<StockCountItem['countedWhen']>

/** The server's question about one typed line, the number it was asked for, and the answer once given. */
export interface MovedEntry {
  line: StockCountMovedLine
  value: number
  when?: CountedWhen
}

export type MovedEntries = Record<string, MovedEntry>

/** What a line save sends about moved stock. countedWhen goes along only for an answer about this very number. */
export function movedFields(entry: MovedEntry | undefined, value: number | null): { movementSeen: number; countedWhen?: CountedWhen } {
  const movementSeen = entry?.line.movementSeq ?? 0
  return entry?.when && entry.value === value ? { movementSeen, countedWhen: entry.when } : { movementSeen }
}

/** The lines of a refused save (409 count_line_moved), else null. */
export function movedLinesFrom(e: unknown): StockCountMovedLine[] | null {
  if (!(e instanceof ApiError) || e.status !== 409) return null
  const data = (e.body as { data?: { code?: string; lines?: StockCountMovedLine[] } } | null | undefined)?.data
  return data?.code === 'count_line_moved' && Array.isArray(data.lines) ? data.lines : null
}

/**
 * The entry after a refused save. An answer given while an unanswered save was still on its way is kept, as long
 * as it is about the same number and the same movement; anything else is asked again.
 */
export function afterRefusal(
  prev: MovedEntry | undefined,
  line: StockCountMovedLine,
  value: number,
  sent: CountedWhen | undefined,
): MovedEntry {
  const keep = !sent && prev?.value === value && prev.line.movementSeq === line.movementSeq
  return keep && prev.when ? { line, value, when: prev.when } : { line, value }
}

/** Whether the row shows its question: not answered, and the field still holds the number it was asked for. */
export function isOpenQuestion(entry: MovedEntry | undefined, pending: number | null | undefined): boolean {
  return !!entry && !entry.when && entry.value === pending
}

/** "08.05" today, "09 Mei 23.30" on another day. */
export function movedMoment(iso: string, now: Date = new Date()): string {
  const at = parseISO(iso)
  return format(at, isSameDay(at, now) ? 'HH.mm' : 'dd MMM HH.mm', { locale: idLocale })
}

/** The words of the question. allSinceStart is false when the movements asked about are only the later ones. */
export function movedQuestion(line: StockCountMovedLine, allSinceStart: boolean, now: Date = new Date()) {
  const since = allSinceStart ? ' sejak opname dimulai' : ''
  if (line.movementCount <= 1) {
    return {
      question: `Stok bergerak ${signed(line.movedQty)}${since}, terakhir ${movedMoment(line.lastMovedAt, now)}. Kapan rak ini dihitung?`,
      after: 'Setelah itu',
      before: 'Sebelum itu',
      hint: null,
    }
  }
  return {
    question:
      `Stok bergerak ${line.movementCount} kali (jumlah bersih ${signed(line.movedQty)})${since}, antara ` +
      `${movedMoment(line.firstMovedAt, now)} dan ${movedMoment(line.lastMovedAt, now)}. Kapan rak ini dihitung?`,
    after: 'Setelah yang terakhir',
    before: 'Sebelum yang pertama',
    hint: 'Bila rak dihitung di antara pergerakan itu, kedua jawaban tidak tepat. Pilih Hitung ulang, itu yang aman.',
  }
}
