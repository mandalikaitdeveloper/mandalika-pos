import type { CashFlow } from '@mandalika/api'

/** "expense" and "withdrawal" are the two older kinds of money out; anything else is shown as stored. */
export function cashKindLabel(type: string): string {
  if (type === 'in') return 'Kas Masuk'
  return type === 'out' || type === 'expense' || type === 'withdrawal' ? 'Kas Keluar' : type
}

/** A server from before the "without shift" filter answers with every entry, so the shift is checked here too.
 *  The period is not: the server decides the day, and such a server ignores it. */
export const withoutShift = (rows: readonly CashFlow[]): CashFlow[] => rows.filter((r) => !r.shiftId)
