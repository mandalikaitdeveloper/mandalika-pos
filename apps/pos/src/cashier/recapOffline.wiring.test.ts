import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// What a rendered test cannot reach: effects and the close handler of the Rekapan panel.
const panel = readFileSync(new URL('./ShiftRecapPanel.tsx', import.meta.url), 'utf8')
const screen = readFileSync(new URL('./CashierScreen.tsx', import.meta.url), 'utf8')
const shiftHook = readFileSync(new URL('../hooks/useShift.ts', import.meta.url), 'utf8')
const between = (src: string, from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to))

describe('Rekapan closes the shift it shows', () => {
  it('gets the shift of the header', () => {
    expect(screen).toContain('headerShift={shift.currentShift}')
  })

  it('compares the shown shift, the typed one and the confirmed one with the header before closing', () => {
    const runClose = between(panel, 'const runClose', 'onCloseShift(\n')
    for (const check of ['id !== headerShift?.id', 'typedFor.current !== id', 'confirmedFor !== id', 'RECAP_SHIFT_CHANGED', 'return']) expect(runClose).toContain(check)
    expect(panel).toContain('void runClose(shiftId)')
  })

  it('drops typed counts and Kas Akhir when another shift is shown', () => {
    const effect = between(panel, '// Counts typed for one shift', '// Grey boxes give way')
    for (const reset of ['typedFor.current === shownId', 'setCounted({})', "setClosingCash('')", 'setCloseConfirm(null)']) expect(effect).toContain(reset)
  })

  it('a load never replaces typed counts', () => {
    expect(between(panel, 'const loadRekap', 'const loadHistory')).toContain('if (typedFor.current === null && gate.isNewestLoad(ticket)) setCounted(')
  })

  it('drops loads asked before a saved closing', () => {
    expect(between(panel, 'if (!saved) return', 'const needsCount')).toContain('rekapGate.current.apply(rekapGate.current.issue(), true)')
  })

  it('notes the waiting closings for every attempt of a refresh, not once', () => {
    expect(between(panel, 'return startRefresh({', 'const ticket = rekapGate.current.issue()')).toContain('const waitingAtStart = waitingRef.current')
  })

  it('reloads after reconnecting only once nothing waits to be sent', () => {
    expect(panel).toContain("const catchUp = view.source !== 'server' && !!queue?.online && queue.pending === 0 && !isLoading")
  })

  it('refuses a closing for a shift the server no longer has open', () => {
    expect(between(shiftHook, 'const closeShift', "engine.enqueue('shift_close'")).toContain('if (r.data?.id !== currentShift.id)')
  })
})
