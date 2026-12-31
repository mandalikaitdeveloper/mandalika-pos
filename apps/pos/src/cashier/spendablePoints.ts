import type { components } from '@mandalika/api'
import type { VoidDraft } from './void/voidReplacement'

type Customer = components['schemas']['Customer']

/** The points a sale may use: the balance with the points debt settled first. In a correction, never below what the
 *  replaced sale used (`reusePoints`). */
export function spendablePoints(customer: Pick<Customer, 'points' | 'pointsDebt'> | null | undefined, reusePoints = 0): number {
  return customer ? Math.max(0, customer.points - (customer.pointsDebt ?? 0), reusePoints) : 0
}

/** The points an open correction may use again, for the customer of the replaced sale only. */
export function correctionPoints(draft: Pick<VoidDraft, 'reuse'> | null, customerId: string | undefined): number {
  return draft?.reuse && draft.reuse.customerId === customerId ? draft.reuse.points : 0
}
