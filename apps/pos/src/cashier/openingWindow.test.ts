import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import type { PendingShiftOp } from '@mandalika/sync'
import { ASK_SHIFT_TIMEOUT_MS, askOpenShift, askThenQueueOpening, openedByAnother, openedElsewhereMessage, shiftOpenOnServer } from '../hooks/shiftView'
import { formatRupiah } from './pricing'
import { openingWindowStep, type OpeningWindowInput } from './openingWindow'

type Shift = components['schemas']['Shift']

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')
const server = { id: 'A', status: 'open', startingCash: 250000 } as Shift
const ctx = { outletId: 'out', cashierId: 'u', cashierName: 'K' }
const op = (type: 'shift_open' | 'shift_close', parked = false, payload: Record<string, unknown> = { shiftId: 'A' }): PendingShiftOp =>
  ({ type, parked, payload, idempotencyKey: type, clientCreatedAt: '2026-12-31T01:00:00Z' })

describe('when the asked-for opening window appears', () => {
  const ready: OpeningWindowInput = { asked: true, hasShift: false, canOpen: true, layers: 0, pickerOpen: false }

  it('at once on a free screen', () => expect(openingWindowStep(ready)).toBe('show'))
  it('not without being asked', () => expect(openingWindowStep({ ...ready, asked: false })).toBe('wait'))
  it('only after other windows and panels are closed', () => {
    expect(openingWindowStep({ ...ready, layers: 1 })).toBe('wait')
    expect(openingWindowStep({ ...ready, pickerOpen: true })).toBe('wait')
  })
  it('waits for the connection', () => expect(openingWindowStep({ ...ready, canOpen: false })).toBe('wait'))
  it('never once a shift is there', () => expect(openingWindowStep({ ...ready, hasShift: true, layers: 1 })).toBe('drop'))
})

describe('the question right before an opening is queued', () => {
  it('finds a shift that another tablet opened', () => {
    expect(shiftOpenOnServer(server, [], ctx)).toBe(server)
    expect(shiftOpenOnServer(null, [], ctx)).toBeNull()
  })
  it('does not count a shift whose closing still waits here', () => {
    expect(shiftOpenOnServer(server, [op('shift_close')], ctx)).toBeNull()
    expect(shiftOpenOnServer(server, [op('shift_close', true)], ctx)).toBe(server)
  })
  it('names the opening cash of the other shift', () => {
    expect(openedElsewhereMessage(server)).toBe(`Shift sudah dibuka di perangkat lain. Kas awal ${formatRupiah(250000)}.`)
  })
})

describe('an opening by hand', () => {
  const run = async (ask: () => Promise<Shift | null>, waiting: PendingShiftOp[] = []) => {
    let queued = 0
    const outcome = await askThenQueueOpening({ ask, ops: () => waiting, ctx, enqueue: async () => { queued += 1 } })
    return { ...outcome, queued }
  }

  it('queues nothing without an answer from the server', async () => {
    expect(await run(() => Promise.reject(new Error('offline')))).toEqual({ answered: false, other: null, queued: 0 })
  })
  it('queues nothing when another tablet has a shift', async () => {
    expect(await run(async () => server)).toEqual({ answered: true, other: server, queued: 0 })
  })
  it('queues once without a shift, and after a closing that still waits here', async () => {
    expect(await run(async () => null)).toEqual({ answered: true, other: null, queued: 1 })
    expect(await run(async () => server, [op('shift_close')])).toEqual({ answered: true, other: null, queued: 1 })
  })
  it('is not taken for another tablet while it is under way or has no id yet', () => {
    expect(openedByAnother(false, server)).toBe(true)
    expect(openedByAnother(true, server)).toBe(false)
    expect(openedByAnother(false, { ...server, id: '' })).toBe(false)
    expect(openedByAnother(false, null)).toBe(false)
  })
})

describe('the question before an opening or a closing', () => {
  it('gives up after ten seconds: the cashier cannot leave the window meanwhile', async () => {
    const calls: unknown[][] = []
    const request = (async (...args: unknown[]) => { calls.push(args); return { data: server } }) as unknown as Parameters<typeof askOpenShift>[0]
    expect(await askOpenShift(request)).toBe(server)
    expect(calls).toEqual([['GET', '/api/v1/shifts/current', undefined, { timeoutMs: ASK_SHIFT_TIMEOUT_MS }]])
    expect(ASK_SHIFT_TIMEOUT_MS).toBe(10_000)
  })
  it('is the same one for both', () => {
    const hook = read('../hooks/useShift.ts')
    expect(hook.split('askOpenShift(api.request)')).toHaveLength(3)
    // The background refresh keeps the usual limit; nobody waits for it.
    expect(hook.split("'/api/v1/shifts/current'")).toHaveLength(2)
  })
})

describe('an opening is never made with an amount nobody typed', () => {
  const hook = read('../hooks/useShift.ts')
  const bar = read('./ShiftBar.tsx')

  it('the automatic chance only asks for the window', () => {
    expect(hook).not.toMatch(/openShift\(\s*\d/)
    expect(hook).toMatch(/autoOpen\.current\.take\(\{[\s\S]*?\}\)[\s\S]{0,40}setOpenAsked\(true\)/)
  })

  it('asks the server before it queues', () => {
    const open = hook.slice(hook.indexOf('const openShift'), hook.indexOf('const autoOpenSetting'))
    const asked = open.indexOf('askOpenShift(api.request)')
    expect(asked).toBeGreaterThan(-1)
    expect(asked).toBeLessThan(open.indexOf("engine.enqueue('shift_open'"))
    expect(open.indexOf('setIsOpeningShift(true)')).toBeLessThan(asked)
    expect(open).toContain('askThenQueueOpening({')
    expect(bar).toContain('openedByAnother(isOpening, currentShift)')
  })

  it('both places keep their button off while the field is empty', () => {
    expect(bar).toContain("disabled={isOpening || depositStr === ''}")
    expect(read('./ShiftRecapPanel.tsx')).toContain("disabled={isOpeningShift || depositAmount === ''}")
    for (const src of [bar, read('./ShiftRecapPanel.tsx')]) expect(src).toContain('Hitung uang yang sudah ada di laci. Ketik 0 bila laci kosong.')
    expect(bar).not.toContain('placeholder="Rp 0"')
  })

  it('one window uses up the question, however it opened, and a request that meets a shift is used up', () => {
    expect(read('./CashierScreen.tsx')).toContain('onOpened={shift.takeOpenAsked}')
    expect(bar).toContain('if (showOpenModal) onOpened?.()')
    expect(bar).toContain('if (!promptOpen) return')
  })

  it('Android Back closes the window before anything under it', () => {
    const screen = read('./CashierScreen.tsx')
    const back = screen.slice(screen.indexOf('setBackHandler(() => {'), screen.indexOf('return () => setBackHandler(null)'))
    expect(back.indexOf('openingWindow.backRef.current?.()')).toBeGreaterThan(-1)
    expect(back.indexOf('openingWindow.backRef.current?.()')).toBeLessThan(back.indexOf('setHeldOpen(false)'))
  })
})
