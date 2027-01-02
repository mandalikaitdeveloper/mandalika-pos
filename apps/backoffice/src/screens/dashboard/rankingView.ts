/** Pure pieces of the "Peringkat produk" card: which rows show, and its detail action. */

export type RankOrder = 'top' | 'bottom'

export const RANK_ORDER_OPTIONS: ReadonlyArray<{ value: RankOrder; label: string }> = [
  { value: 'top', label: 'Terlaris' },
  { value: 'bottom', label: 'Terbawah' },
]

/** Rows shown before "Lihat {n} produk". */
export const RANK_COLLAPSED_ROWS = 4

export interface RankingView<T> {
  rows: T[]
  all: readonly T[]
  /** Null when everything already fits (n <= 4): no button. */
  detailLabel: string | null
}

export function rankingView<T>(top: readonly T[], bottom: readonly T[], order: RankOrder): RankingView<T> {
  const all = order === 'top' ? top : bottom
  return {
    all,
    rows: all.slice(0, RANK_COLLAPSED_ROWS),
    detailLabel: all.length > RANK_COLLAPSED_ROWS ? `Lihat ${all.length} produk` : null,
  }
}
