import type { Transfer, TransferPendingReceive, User } from '@mandalika/api'
import { coveredOutlets, outletCoverageOf } from '../../lib/outletCoverage'

// Which transfer buttons a user gets. The server decides; these only keep a button from being refused.

/** What a signed-in user covers, as the server reads it for a transfer. */
export interface TransferAccess {
  /** Admin or "Semua Outlet" manager: every transfer and every side. */
  wide: boolean
  outletIds: readonly string[]
}

export interface TransferEnd {
  kind: 'outlet' | 'warehouse'
  id: string
}

export function transferAccessOf(
  user: (Pick<User, 'role' | 'outletId'> & Partial<Pick<User, 'outletIds' | 'allOutlets'>>) | null | undefined,
): TransferAccess {
  const cov = outletCoverageOf(user)
  return { wide: user?.role === 'admin' || cov.allOutlets, outletIds: cov.outletIds }
}

const covers = (a: TransferAccess, end: TransferEnd) => a.wide || (end.kind === 'outlet' && a.outletIds.includes(end.id))

/** Only between two outlets does the side count; with a warehouse on one side, seeing the transfer is enough to send. */
const betweenOutlets = (source: TransferEnd, dest: TransferEnd) => source.kind === 'outlet' && dest.kind === 'outlet'

export const canSendTransfer = (a: TransferAccess, source: TransferEnd, dest: TransferEnd) =>
  !betweenOutlets(source, dest) || covers(a, source)

/** A draft moves no stock; taking sent goods back changes the source's stock, like sending. */
export const canCancelTransfer = (a: TransferAccess, status: Transfer['status'], source: TransferEnd, dest: TransferEnd) =>
  status !== 'in_transit' || canSendTransfer(a, source, dest)

/** Receiving always needs a covered side, also for a transfer made from a request. */
export const canReceiveTransfer = (a: TransferAccess, source: TransferEnd, dest: TransferEnd) =>
  betweenOutlets(source, dest) ? covers(a, dest) : covers(a, source) || covers(a, dest)

/** A difference is decided for the receiving outlet, or for the sending one when a warehouse receives. */
export const canDecideDifference = (a: TransferAccess, source: TransferEnd, dest: TransferEnd) =>
  covers(a, dest.kind === 'outlet' ? dest : source)

/** The outlets a new transfer may come from: an uncovered outlet's stock cannot be read. */
export const sourceOutlets = <T extends { id: string }>(a: TransferAccess, outlets: readonly T[]): T[] =>
  coveredOutlets(outlets, { outletIds: a.outletIds, allOutlets: a.wide, canSwitch: false, allowCombined: a.wide }, false)

/** A destination for the chosen source: another place, and one of the two sides covered. */
export const destAllowed = (a: TransferAccess, source: TransferEnd | null, dest: TransferEnd) =>
  !source || (!(source.kind === dest.kind && source.id === dest.id) && (a.wide || covers(a, source) || covers(a, dest)))

export const NO_DEST_HINT = 'Tidak ada tujuan: dari gudang, Anda hanya bisa mengirim ke outlet yang Anda kelola.'
export const SOURCE_LIMIT_HINT = 'Sumber hanya outlet yang Anda kelola atau gudang.'

/** Why this user may not approve a waiting count, and whether they may still reject it; null: they may decide. */
export function differenceExclusion(p: TransferPendingReceive, userId: string): { reason: string; canReject: boolean } | null {
  const found = (
    [
      [p.requestedBy, 'Anda menghitung penerimaan ini.', false],
      [p.pinApprovedBy, 'Anda memasukkan PIN untuk penerimaan ini.', false],
      [p.createdBy, 'Anda membuat transfer ini.', true],
      [p.sentBy, 'Anda mengirim transfer ini.', true],
    ] as const
  ).find(([id]) => id === userId)
  return found ? { reason: `${found[1]} Persetujuan harus dilakukan oleh pengguna lain.`, canReject: found[2] } : null
}
