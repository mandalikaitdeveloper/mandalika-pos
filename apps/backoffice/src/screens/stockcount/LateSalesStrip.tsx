import { Button } from '../../ui/Button'

interface LateSalesStripProps {
  /** Null when the number could not be loaded. */
  count: number | null
  /** True once the server has answered: only then "none left" is a fact. */
  known: boolean
  lateOnly: boolean
  onToggle: () => void
}

/** The note above the counts about lines that need a recount; it also leads to them and back. */
export function LateSalesStrip({ count, known, lateOnly, onToggle }: LateSalesStripProps) {
  if (count === 0 && !lateOnly) return null
  const text = count === null ? 'Jumlah baris yang perlu dihitung ulang belum diketahui.'
    : count > 0 ? `${count} baris opname perlu dihitung ulang.`
      : known ? 'Tidak ada lagi baris opname yang perlu dihitung ulang.' : null
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-3 bg-warn-bg text-warn-strong rounded-xl px-4 py-3 text-sm">
      <span>{text}</span>
      <Button variant="secondary" size="sm" onClick={onToggle}>
        {lateOnly ? 'Tampilkan semua' : 'Tampilkan'}
      </Button>
    </div>
  )
}
