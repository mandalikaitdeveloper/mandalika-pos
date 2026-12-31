import { tagChipClasses } from './tagColors'

const META: Record<string, { label: string; color: string }> = {
  earn: { label: 'Perolehan', color: 'green' },
  redeem: { label: 'Penukaran', color: 'amber' },
  adjust: { label: 'Penyesuaian', color: 'blue' },
  refund: { label: 'Refund', color: 'red' },
  void: { label: 'Pembatalan', color: 'red' },
  debt_paid: { label: 'Pelunasan utang', color: 'gray' },
}

export const pointTypeLabel = (t: string): string => META[t]?.label ?? t
export const pointTypeChipClasses = (t: string): string => tagChipClasses(META[t]?.color ?? 'gray')

/** The kind a history row is shown as. Points that pay a debt are stored as a refund row with a falling debt. */
export const pointEntryType = (t: { type: string; debtDelta?: number | null }): string =>
  t.type === 'refund' && (t.debtDelta ?? 0) < 0 ? 'debt_paid' : t.type
