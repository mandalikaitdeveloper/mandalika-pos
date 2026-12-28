import { describe, expect, it } from 'vitest'
import {
  canCancelTransfer,
  canDecideDifference,
  canReceiveTransfer,
  canSendTransfer,
  destAllowed,
  differenceExclusion,
  sourceOutlets,
  transferAccessOf,
  type TransferEnd,
} from './transferEnds'

const A: TransferEnd = { kind: 'outlet', id: 'a' }
const B: TransferEnd = { kind: 'outlet', id: 'b' }
const C: TransferEnd = { kind: 'outlet', id: 'c' }
const W: TransferEnd = { kind: 'warehouse', id: 'w' }
const W2: TransferEnd = { kind: 'warehouse', id: 'w2' }

const admin = transferAccessOf({ role: 'admin', outletId: null })
const all = transferAccessOf({ role: 'manager', outletId: 'c', outletIds: [], allOutlets: true })
const mgrA = transferAccessOf({ role: 'manager', outletId: 'a', outletIds: ['a'], allOutlets: false })
const mgrB = transferAccessOf({ role: 'manager', outletId: 'b', outletIds: ['b'], allOutlets: false })
const mgrAB = transferAccessOf({ role: 'manager', outletId: 'a', outletIds: ['a', 'b'], allOutlets: false })
const nobody = transferAccessOf({ role: 'manager', outletId: null, outletIds: [], allOutlets: false })

describe('who may press what on a transfer', () => {
  // [who, source, dest, send, take back after sending, receive]
  it.each([
    ['admin', admin, A, B, true, true, true],
    ['Semua Outlet', all, B, C, true, true, true],
    ['source manager', mgrA, A, B, true, true, false],
    ['destination manager', mgrB, A, B, false, false, true],
    ['both outlets', mgrAB, A, B, true, true, true],
    ['warehouse to own outlet', mgrA, W, A, true, true, true],
    ['warehouse from a request, not covered', nobody, W, C, true, true, false],
    ['own outlet to warehouse', mgrA, A, W, true, true, true],
    ['warehouse to warehouse', mgrA, W, W2, true, true, false],
  ])('%s', (_, access, source, dest, send, takeBack, receive) => {
    expect(canSendTransfer(access, source, dest)).toBe(send)
    expect(canCancelTransfer(access, 'in_transit', source, dest)).toBe(takeBack)
    expect(canReceiveTransfer(access, source, dest)).toBe(receive)
    // A draft moves no stock: whoever sees it may drop it.
    expect(canCancelTransfer(access, 'draft', source, dest)).toBe(true)
  })

  it('leaves the decision on a difference to whoever covers the receiving place', () => {
    expect(canDecideDifference(mgrB, A, B)).toBe(true)
    expect(canDecideDifference(mgrA, A, B)).toBe(false)
    // Goods sent to a warehouse are decided by whoever covers the sending outlet.
    expect(canDecideDifference(mgrA, A, W)).toBe(true)
    expect(canDecideDifference(mgrA, W, W2)).toBe(false)
    expect(canDecideDifference(all, W, W2)).toBe(true)
  })
})

describe('what the new transfer form offers', () => {
  const outlets = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]

  it('takes the source only from covered outlets', () => {
    expect(sourceOutlets(mgrA, outlets)).toEqual([{ id: 'a' }])
    expect(sourceOutlets(all, outlets)).toEqual(outlets)
    expect(sourceOutlets(nobody, outlets)).toEqual([])
  })

  it('offers every destination for a covered source, and only covered outlets for a warehouse source', () => {
    const dests = (access: typeof admin, source: TransferEnd) => [A, B, C, W, W2].filter((d) => destAllowed(access, source, d))
    expect(dests(mgrA, A)).toEqual([B, C, W, W2])
    expect(dests(mgrA, W)).toEqual([A])
    expect(dests(nobody, W)).toEqual([])
    expect(dests(admin, W)).toEqual([A, B, C, W2])
    expect(dests(all, A)).toEqual([B, C, W, W2])
  })
})

describe('who may not approve a difference', () => {
  const pending = { id: 'r', requestedBy: 'counter', requestedAt: '', reason: '', items: [], createdBy: 'creator', sentBy: 'sender', pinApprovedBy: 'pin' }
  it.each([
    ['counter', 'Anda menghitung penerimaan ini.', false],
    ['pin', 'Anda memasukkan PIN untuk penerimaan ini.', true],
    ['creator', 'Anda membuat transfer ini.', true],
    ['sender', 'Anda mengirim transfer ini.', true],
  ])('%s reads why', (user, why, canReject) => {
    expect(differenceExclusion(pending, user)).toEqual({ reason: `${why} Persetujuan harus dilakukan oleh pengguna lain.`, canReject })
  })
  it('gives the counter no rejection, also after typing the PIN too', () => {
    expect(differenceExclusion({ ...pending, pinApprovedBy: 'counter' }, 'counter')?.canReject).toBe(false)
  })
  it('lets anyone else decide, also when the server names no one', () => {
    expect(differenceExclusion(pending, 'other')).toBeNull()
    expect(differenceExclusion({ ...pending, createdBy: undefined, sentBy: undefined, pinApprovedBy: undefined }, 'creator')).toBeNull()
  })
})
