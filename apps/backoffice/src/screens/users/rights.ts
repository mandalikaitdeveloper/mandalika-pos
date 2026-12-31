// The rights of an account in one shape, to compare the form with the row it was opened with.
import type { User } from '@mandalika/api'
import { coverageFromUser, coveragePayload, type CoverageValue } from './coverage'
import type { Role } from './roles'

export interface UserRights {
  role: Role
  permissions: string[]
  outletId: string | null
  outletIds: string[]
  allOutlets: boolean
}

/** The rights the account has in this row, as the server shows them. */
export const rowRights = (u: User): UserRights => ({
  role: u.role as Role, permissions: u.permissions ?? [], outletId: u.outletId ?? null,
  outletIds: u.outletIds ?? [], allOutlets: u.allOutlets ?? false,
})

/** What the form would send for these choices. */
export const formRights = (role: Role, permissions: string[], coverage: CoverageValue): UserRights =>
  ({ role, permissions, ...coveragePayload(role, coverage) })

const sameSet = (a: readonly string[], b: readonly string[]) => {
  const seen = new Set(a)
  return seen.size === new Set(b).size && b.every(x => seen.has(x))
}

/** True when the form's choices give the account nothing else than the row does, in whatever order. */
export function keepsRights(base: User, next: UserRights): boolean {
  const had = formRights(base.role as Role, base.permissions ?? [], coverageFromUser(base))
  return had.role === next.role && had.outletId === next.outletId && had.allOutlets === next.allOutlets &&
    sameSet(had.outletIds, next.outletIds) && sameSet(had.permissions, next.permissions)
}
