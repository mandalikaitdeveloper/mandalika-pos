import type { ReactNode } from 'react'

/** Delta text of the KPI pill: one id-ID decimal, arrow; the sign is carried by the arrow (and by `deltaDirection`). */
export function formatDelta(pct: number): string {
  const r = Math.round(pct * 10) / 10
  if (r === 0) return 'Tetap'
  const n = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.abs(r))
  return `${r >= 0 ? '↗' : '↘'} ${n}%`
}

/** Spoken direction of a delta, from the same rounded value the pill shows. */
function deltaDirection(pct: number) {
  const tenths = Math.round(pct * 10)
  return tenths === 0 ? 'tetap' : tenths > 0 ? 'naik' : 'turun'
}

interface DeltaPillProps {
  /** Percent change vs the previous period; null hides the pill. */
  deltaPct: number | null | undefined
  /** Comparison words shown in the pill, e.g. "vs 30 hari lalu". */
  compare?: string
}

/** Delta as a tinted pill with the comparison words; the direction is also spoken, never colour alone. */
export function DeltaPill({ deltaPct, compare }: DeltaPillProps) {
  if (deltaPct == null) return null
  const direction = deltaDirection(deltaPct)
  if (direction === 'tetap') {
    return <span className="rounded bg-paper-1 px-2 py-0.5 text-xs font-semibold text-ink-700">Tetap{compare && ' ' + compare}</span>
  }
  const up = direction === 'naik'
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded px-2 py-0.5 text-xs font-bold ${up ? 'bg-ok-bg text-ok' : 'bg-danger-bg text-danger'}`}
    >
      <span className="sr-only">{direction} </span>
      <span aria-hidden="true">{formatDelta(deltaPct)}</span>
      {compare ? <span className="ml-1">{compare}</span> : null}
    </span>
  )
}

interface RankedRow {
  name: string
  right: ReactNode
}

/** Numbered "1. Name … value" list used for top/bottom products and promos. */
export function RankedList({ rows, empty }: { rows: RankedRow[]; empty: string }) {
  if (rows.length === 0)
    return <p className="text-[13px] text-ink-500 py-3">{empty}</p>
  return (
    <div className="divide-y divide-paper-2">
      {rows.map((r, i) => (
        <div key={i} className="flex items-center justify-between gap-2 py-2 text-[13px]">
          <span className="text-ink-700 wrap-anywhere min-w-0">
            <span className="text-ink-500 tabular-nums mr-1">{i + 1}.</span>
            {r.name}
          </span>
          <span className="font-semibold text-ink-900 whitespace-nowrap flex-shrink-0">{r.right}</span>
        </div>
      ))}
    </div>
  )
}
