import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// What a rendered test cannot reach: effects and the close handler of the Rekapan panel.
const panel = readFileSync(new URL('./ShiftRecapPanel.tsx', import.meta.url), 'utf8')
const screen = readFileSync(new URL('./CashierScreen.tsx', import.meta.url), 'utf8')
const shiftHook = readFileSync(new URL('../hooks/useShift.ts', import.meta.url), 'utf8')
// Fails when a marker is gone: an empty slice would satisfy every "not contained" check.
const between = (src: string, from: string, to: string) => {
  const start = src.indexOf(from)
  const end = src.indexOf(to, start + 1)
  expect(start, from).toBeGreaterThan(-1)
  expect(end, to).toBeGreaterThan(start)
  return src.slice(start, end)
}

describe('Rekapan closes the shift it shows', () => {
  it('gets the shift of the header', () => {
    expect(screen).toContain('headerShift={shift.currentShift}')
  })

  it('compares the shown shift, the typed one and the confirmed one with the header before closing', () => {
    const runClose = between(panel, 'const runClose', 'onCloseShift(closing)')
    for (const check of ['id !== headerShift?.id', 'typedFor.current !== id', 'confirmedFor !== id', 'RECAP_SHIFT_CHANGED', 'return']) expect(runClose).toContain(check)
    expect(panel).toContain('void runClose(shiftId)')
  })

  it('drops typed counts and the drawer count when another shift is shown', () => {
    const effect = between(panel, '// Counts typed for one shift', '// Grey boxes give way')
    for (const reset of ['typedFor.current === shownId', 'setCounted({})', "setClosingCash('')", 'setCloseConfirm(null)']) expect(effect).toContain(reset)
  })

  it('a load never replaces typed counts', () => {
    expect(between(panel, 'const loadRekap', 'const loadHistory')).toContain('if (typedFor.current === null && gate.isNewestLoad(ticket)) setCounted(')
  })

  it('drops loads asked before a saved closing', () => {
    expect(between(panel, 'if (!saved) return', 'const countRule')).toContain('rekapGate.current.apply(rekapGate.current.issue(), true)')
  })

  it('notes the waiting closings for every attempt of a refresh, not once', () => {
    expect(between(panel, 'return startRefresh({', 'const ticket = rekapGate.current.issue()')).toContain('const waitingAtStart = waitingNow()')
  })

  it('reloads after reconnecting only once nothing of the shown shift waits to be sent', () => {
    expect(panel).toContain('const catchUp = !isLoading && canCatchUp(view, local, queue)')
    expect(between(panel, 'const catchUp', 'return startRefresh({')).toContain('appliedQueueSignature.current === queueSignature && !catchUp')
  })

  it('notes what waits to be sent with every answer, at its start and when it is kept', () => {
    const keep = between(panel, 'const waitingNow', '// Recorded cash net')
    expect(keep).toContain('[...waitingRef.current, ...unsentRef.current]')
    expect(keep).toContain('waiting: [...waitingAtStart, ...waitingNow()]')
    expect(keep).toContain('savedAt: answer.savedAt')
    expect(between(panel, 'const loadedRef', 'const waitingNow')).toContain('unsentRef.current = local?.unsentShiftIds ?? []')
    expect(between(panel, 'const loadRekap', 'const loadHistory')).toContain('const waitingAtStart = waitingNow()')
  })

  it('goes on asking slowly after an outage: nothing else may change that would start a new round', () => {
    expect(between(panel, 'return startRefresh({', '// Load the active tab')).toContain('thenEveryMs: REFRESH_LATER_MS')
    expect(panel).toContain('const REFRESH_LATER_MS = 30_000')
  })

  it('holds the figures as not fresh after a refresh gave up and after a saved closing', () => {
    const stale = 'setLoaded((l) => l && { ...l, stale: true })'
    expect(between(panel, 'onGiveUp', 'maxAttempts')).toContain(stale)
    expect(between(panel, 'if (!saved) return', 'const countRule')).toContain(stale)
  })

  it('knows a refund of another outlet\'s sale, which never was in the queue', () => {
    const applied = between(screen, 'const crossRefund = useCrossOutletRefund({', 'onOrderRefreshed: (o) => setRefundOrder(o)')
    expect(applied).toContain('engine.notePaidRefund(result.refund.id, result.refund.shiftId, {')
    expect(applied).toContain('saleShiftId: null, paymentMethod: result.refund.paymentMethod, refundAmount: result.amount')
    // Without a condition: also when the server had stored it before, because the answer to the first try was lost.
    expect(applied).toMatch(/\n {6}void engine\.notePaidRefund\(/)
  })

  it('marks the printed slip of provisional figures', () => {
    expect(panel).toContain("title: view.source === 'server' ? 'Rekap Shift' : 'Rekap Shift (sementara)'")
  })

  it('takes a count from the sheet, and the drawer count, as typed for the shown shift', () => {
    expect(panel.slice(panel.indexOf('<DenominationSheet'))).toContain('typeCount(denomFor,')
    expect(panel).toContain('markTyped()\n    if (id === DRAWER_ROW_ID) setClosingCash(raw)')
  })

  it('queues the closing as the panel built it, with the drawer methods', () => {
    expect(between(shiftHook, "engine.enqueue('shift_close'", "outcome.status !== 'saved'")).toContain('shiftId: currentShift.id,\n        ...closing,')
    expect(between(panel, 'const runClose', 'onCloseShift(closing)')).toContain('closingFromTyped({')
  })

  it('names cash entries that are in no figure, also beside a fresh answer', () => {
    expect(panel).toContain('{(provisional || view.parkedFlows > 0 || view.notCountedFlows > 0) && (')
  })

  it('gives the button back after a refused closing', () => {
    const refused = between(shiftHook, 'if (r.data?.id !== currentShift.id)', 'const otherTabletBlock')
    expect(refused).toContain('setIsClosingShift(false)')
  })

  it('refuses a closing for a shift the server no longer has open', () => {
    expect(between(shiftHook, 'const closeShift', "engine.enqueue('shift_close'")).toContain('if (r.data?.id !== currentShift.id)')
  })
})

describe('the notice that the shift changed elsewhere', () => {
  const read = (p: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), p), 'utf8')

  it('is shown once in the recap, also without an open shift', () => {
    const panel = read('ShiftRecapPanel.tsx')
    expect(panel).toContain('setShiftNotice(shownId === null ? SHIFT_GONE_MESSAGE : RECAP_SHIFT_CHANGED)')
    // Both places stay quiet when the shift error says the same; without an open shift only "closed elsewhere" is said.
    expect(panel).toContain('{closeMessage && closeMessage !== shiftError && (')
    expect(panel).toContain('{closeMessage === SHIFT_GONE_MESSAGE && closeMessage !== shiftError && (')
  })

  // Android Back cannot be pressed in a browser: it runs stepBack, which closes the question before anything else.
  it('lets Android Back close the question about unsaved counts first, and do nothing while a closing is saved', () => {
    const panel = read('ShiftRecapPanel.tsx')
    const stepBack = panel.slice(panel.indexOf('const stepBack ='), panel.indexOf('// Rekapan and Riwayat share'))
    expect(stepBack).toMatch(/if \(savingClose\) return\s+if \(leaveAsk\) setLeaveAsk\(false\)/)
    expect(stepBack).toContain('backRef.current = () => { stepBack(); return true }')
  })

  it('leaves the main screen with the recap and with a newer shift answer', () => {
    const screen = read('CashierScreen.tsx')
    expect(screen.slice(screen.indexOf('const closeRecap ='), screen.indexOf('const [showMenu'))).toContain('shift.dismissShiftNotice()')
    const hook = read('../hooks/useShift.ts')
    expect(hook.slice(hook.indexOf('const refreshShift ='), hook.indexOf('// On mount.'))).toContain('setShiftError(withoutShiftNotice)')
  })
})

describe('the history of a marked shift', () => {
  it('compares its stored sales only with sales loaded just now', () => {
    expect(panel).toContain('liveSalesTotal({ loading: loadingSelected, failed: !!selectedError, stale: selectedStale }, b.totalSales)')
  })
})

describe('the closing and the slips use the whole drawer', () => {
  it('sends nothing for an empty drawer count, and only the counts of the rows shown', () => {
    const runClose = between(panel, 'const runClose', 'onCloseShift(closing)')
    expect(runClose).toContain('closingFromTyped({ typed: closingCash, figures, rows, counted: entered })')
    expect(runClose).toContain('if (!closing) return')
  })

  it('prints the drawer on the slip of the open shift', () => {
    expect(between(panel, 'const buildCurrentRecap', 'cashIn,')).toContain('drawer: figures ? { ...figures, counted: entered[DRAWER_ROW_ID] ?? null } : undefined')
  })

  it('prints the stored drawer figures for a marked shift from the history', () => {
    const slip = between(panel, 'const recapData: RecapData', 'className="p-4 space-y-4"')
    expect(slip).toContain('...(marked ? {')
    expect(slip).toContain('methods: marked.methods, totalRecorded: marked.totalRecorded, totalCounted: marked.totalCounted')
    expect(slip).toContain('drawer: marked.drawer, changedAfterClose: marked.changedAfterClose')
  })
})
