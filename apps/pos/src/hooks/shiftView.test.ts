import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import type { KV, OutboxType, PendingShiftOp } from '@mandalika/sync'
import { canOpenShift, isPendingOpen, opsSignature, planOpsUpdate, overlayShift, readShiftCache, shiftCacheKey, createAutoOpenChance, savedNewWork, writeShiftCache, type AutoOpenInput, withoutShiftNotice, SHIFT_MOVED_MESSAGE, SHIFT_GONE_MESSAGE, PENDING_CLOSE_MESSAGE } from './shiftView'

type Shift = components['schemas']['Shift']

function memKV(): KV {
  const m = new Map<string, string>()
  return {
    get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k),
    setDurable: async (k, v) => void m.set(k, v), removeDurable: async (k) => void m.delete(k),
  }
}
const server = (over: Partial<Shift> = {}): Shift => ({
  id: 'shift-1', outletId: 'out-1', cashierId: 'u', cashierName: 'Kasir', status: 'open', openedAt: '2026-10-11T01:00:00Z',
  startingCash: 50000, totalSales: 0, totalOrders: 0, totalRefunds: 0, cashSales: 0, cardSales: 0, transferSales: 0, qrisSales: 0, ...over,
})
const op = (type: PendingShiftOp['type'], key: string, payload: Record<string, unknown>, parked = false): PendingShiftOp => ({
  type, idempotencyKey: key, payload, clientCreatedAt: '2026-10-11T02:00:00Z', parked,
})
const ctx = { outletId: 'out-1', cashierId: 'u', cashierName: 'Kasir' }

describe('last-known shift cache (per outlet)', () => {
  it('round-trips and is keyed by outlet', () => {
    const kv = memKV()
    writeShiftCache(kv, 'out-1', server())
    expect(readShiftCache(kv, 'out-1')).toEqual(server())
    expect(readShiftCache(kv, 'out-2')).toBeNull()
    expect(kv.get(shiftCacheKey('out-1'))).not.toBeNull()
  })

  it('no shift from the server clears the cache; closed or junk is never trusted', () => {
    const kv = memKV()
    writeShiftCache(kv, 'out-1', server())
    writeShiftCache(kv, 'out-1', null)
    expect(readShiftCache(kv, 'out-1')).toBeNull()
    writeShiftCache(kv, 'out-1', server({ status: 'closed' }))
    expect(readShiftCache(kv, 'out-1')).toBeNull()
    kv.set(shiftCacheKey('out-1'), '{broken')
    expect(readShiftCache(kv, 'out-1')).toBeNull()
    kv.set(shiftCacheKey('out-1'), JSON.stringify(server({ id: '' })))
    expect(readShiftCache(kv, 'out-1')).toBeNull()
    expect(readShiftCache(kv, null)).toBeNull()
  })
})

describe('overlayShift: pending opens/closes on top of the last known shift', () => {
  it('no ops: the server shift as it is', () => {
    expect(overlayShift(server(), [], ctx)).toEqual(server())
    expect(overlayShift(null, [], ctx)).toBeNull()
  })

  it('an offline open shows an active shift without an id, so Buka Shift is not offered twice', () => {
    const s = overlayShift(null, [op('shift_open', 'k1', { startingCash: 25000, outletName: 'BSD' })], ctx)
    expect(s).toMatchObject({ id: '', status: 'open', startingCash: 25000, outletName: 'BSD', cashierName: 'Kasir', openedAt: '2026-10-11T02:00:00Z' })
    expect(isPendingOpen(s)).toBe(true)
    expect(isPendingOpen(server())).toBe(false)
  })

  it('a pending open never replaces or doubles a shift the server already has', () => {
    expect(overlayShift(server(), [op('shift_open', 'k1', { startingCash: 1 })], ctx)).toEqual(server())
  })

  it('a pending close of the known shift hides it', () => {
    expect(overlayShift(server(), [op('shift_close', 'k2', { shiftId: 'shift-1', closingCash: 1 })], ctx)).toBeNull()
    expect(overlayShift(server(), [op('shift_close', 'k2', { shiftId: 'other', closingCash: 1 })], ctx)).toEqual(server())
  })

  it('close then reopen leaves the new pending shift', () => {
    const s = overlayShift(server(), [
      op('shift_close', 'k2', { shiftId: 'shift-1', closingCash: 1 }),
      op('shift_open', 'k3', { startingCash: 7 }),
    ], ctx)
    expect(s).toMatchObject({ id: '', startingCash: 7 })
  })

  it('parked operations are ignored because they will not be sent', () => {
    expect(overlayShift(null, [op('shift_open', 'k1', {}, true)], ctx)).toBeNull()
    expect(overlayShift(server(), [op('shift_close', 'k2', { shiftId: 'shift-1' }, true)], ctx)).toEqual(server())
  })

  it('tolerates a malformed starting cash', () => {
    expect(overlayShift(null, [op('shift_open', 'k1', { startingCash: 'x' })], ctx)?.startingCash).toBe(0)
  })
})

describe('opsSignature', () => {
  it('changes when an operation is acknowledged or parked', () => {
    const a = op('shift_open', 'k1', {})
    expect(opsSignature([a])).not.toBe(opsSignature([]))
    expect(opsSignature([a])).not.toBe(opsSignature([{ ...a, parked: true }]))
    expect(opsSignature([a])).toBe(opsSignature([{ ...a }]))
  })
})

describe('createAutoOpenChance: one automatic opening per app start or sign-in, never after a close', () => {
  const base: AutoOpenInput = { enabled: true, fetchedThisSession: true, hasShift: false, closeWaiting: false, isOpening: false, online: true }
  /** One chance, asked once per step as the header changes; returns what each step answered. */
  const run = (...steps: Partial<AutoOpenInput>[]) => {
    const chance = createAutoOpenChance()
    return steps.map((over) => chance.take({ ...base, ...over }))
  }

  it('started without a shift and the setting on: opens once', () => {
    expect(run({}, {})).toEqual([true, false])
  })
  it('started during a shift, then closed: never opens', () => {
    expect(run({ hasShift: true }, {})).toEqual([false, false])
  })
  it('started offline with a cached shift, closed offline, then the server says none: never opens', () => {
    const chance = createAutoOpenChance()
    expect(chance.take({ ...base, fetchedThisSession: false, hasShift: true, online: false })).toBe(false)
    chance.spend() // the close
    expect(chance.take(base)).toBe(false)
  })
  it('started with a close still in the queue: never opens, also once it is confirmed', () => {
    expect(run({ fetchedThisSession: false, closeWaiting: true, online: false }, {})).toEqual([false, false])
  })
  it('a refused (parked) close does not give the chance back', () => {
    expect(run({ hasShift: true }, { closeWaiting: true }, { hasShift: true }, {})).toEqual([false, false, false, false])
  })
  it('a cached shift does not use up the chance before the server answered', () => {
    expect(run({ fetchedThisSession: false, hasShift: true }, {})).toEqual([false, true])
  })
  it('the connection flag still off does not use up the chance', () => {
    expect(run({ online: false }, {}, {})).toEqual([false, true, false])
  })
  it('an opening already running does not use up the chance', () => {
    expect(run({ isOpening: true }, {})).toEqual([false, true])
  })
  it('the settings not yet on the tablet do not use up the chance', () => {
    expect(run({ enabled: undefined }, {})).toEqual([false, true])
  })
  it('setting off at the start, switched on later: never opens', () => {
    expect(run({ enabled: false }, {})).toEqual([false, false])
  })
  it('each sign-in has its own chance', () => {
    expect(run({ hasShift: true }, {})).toEqual([false, false])
    expect(run({})).toEqual([true])
  })
})

describe('savedNewWork: the tablet was worked on since the app started', () => {
  const item = (idempotencyKey: string, type: OutboxType) => ({ idempotencyKey, type })
  const known = new Set(['yesterday'])

  it('counts a new sale, refund, void or cash entry', () => {
    for (const type of ['order', 'refund', 'void', 'cash_flow'] as const) expect(savedNewWork([item('new', type)], known)).toBe(true)
  })
  it('does not count what was already waiting at the start, so it cannot block the morning opening', () => {
    expect(savedNewWork([item('yesterday', 'order')], known)).toBe(false)
  })
  it('does not count entries that are no work under a shift', () => {
    expect(savedNewWork([item('a', 'shift_open'), item('b', 'shift_close'), item('c', 'customer_create'), item('d', 'transfer_receive')], known)).toBe(false)
  })
})

describe('planOpsUpdate: the overlay is dropped only after a fresh server shift (M1)', () => {
  const a = op('shift_open', 'k1', {})
  const b = op('shift_close', 'k2', { shiftId: 's' })
  it('no change', () => expect(planOpsUpdate([a], [{ ...a }])).toBe('none'))
  it('a newly queued op shows at once', () => expect(planOpsUpdate([], [a])).toBe('apply'))
  it('an acknowledged op needs a refetch before the overlay goes (old behaviour applied immediately)', () => {
    expect(planOpsUpdate([a], [])).toBe('fetch-then-apply')
    expect(planOpsUpdate([a, b], [b])).toBe('fetch-then-apply')
  })
  it('an op that becomes parked also needs a refetch', () => {
    expect(planOpsUpdate([a], [{ ...a, parked: true }])).toBe('fetch-then-apply')
  })
  it('is decided against what is displayed, so a failed fetch retries on the next tick', () => {
    const shown = [a]
    expect(planOpsUpdate(shown, [])).toBe('fetch-then-apply')
    expect(planOpsUpdate(shown, [])).toBe('fetch-then-apply') // nothing was applied: still pending
  })
})

describe('canOpenShift (M2)', () => {
  it('needs reachability AND a successful shift fetch this session', () => {
    expect(canOpenShift(true, true)).toBe(true)
    expect(canOpenShift(true, false)).toBe(false)
    expect(canOpenShift(false, true)).toBe(false)
    expect(canOpenShift(false, false)).toBe(false)
  })
})

describe('overlayShift refund defaults (A06)', () => {
  it('a synthesized pending open has no refunds paid yet', () => {
    const s = overlayShift(null, [op('shift_open', 'k1', { startingCash: 10000 })], ctx)
    expect(s).toMatchObject({ cashRefundsPaid: 0, refundsPaidByMethod: {} })
  })
})

describe('withoutShiftNotice', () => {
  it('drops the notices that the shift changed elsewhere', () => {
    expect(withoutShiftNotice(SHIFT_MOVED_MESSAGE)).toBeNull()
    expect(withoutShiftNotice(SHIFT_GONE_MESSAGE)).toBeNull()
  })
  it('keeps a failure that still matters', () => {
    expect(withoutShiftNotice('Tutup shift gagal disimpan')).toBe('Tutup shift gagal disimpan')
    expect(withoutShiftNotice(PENDING_CLOSE_MESSAGE)).toBe(PENDING_CLOSE_MESSAGE)
    expect(withoutShiftNotice(null)).toBeNull()
  })
})
