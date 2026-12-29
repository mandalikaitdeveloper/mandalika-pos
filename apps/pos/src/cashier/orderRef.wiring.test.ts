import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Wiring pins: the sale gate numbers above every receipt the tablet holds, and the counter is repaired at start
// before anything can be sent (sent receipts can later be removed from the tablet).
const screen = readFileSync(new URL('./CashierScreen.tsx', import.meta.url), 'utf8')
const provider = readFileSync(new URL('./SyncProvider.tsx', import.meta.url), 'utf8')

describe('receipt number wiring', () => {
  it('the sale gate reserves above every number the engine knows', () => {
    const gate = screen.slice(screen.indexOf('saleGate.current.run('))
    expect(gate).toContain('reserveOrderNo(engine.getSnapshot().outletCode, engine.deviceId, authStore.outletId, undefined, engine.usedOrderNumbers())')
  })
  it('the start step runs after the queue is read and before the first send', () => {
    // Awaited, so the repaired counter is written before the first send.
    const raise = provider.indexOf('await raiseOrderSeqs(getKV(), engine.usedOrderNumbers())')
    expect(raise).toBeGreaterThan(provider.indexOf('await engine.rehydrate()'))
    // A start that only sends repairs the counter too.
    expect(provider.slice(provider.indexOf('await engine.rehydrate()'), raise)).not.toContain('flushOnly')
    expect(raise).toBeLessThan(provider.indexOf('.resync()'))
    expect(raise).toBeLessThan(provider.indexOf('engine.start('))
  })
})

describe('the number of a refused sale', () => {
  const screen = readFileSync(new URL('./CashierScreen.tsx', import.meta.url), 'utf8')

  it('is kept for the same sale only and dropped once that sale is queued', () => {
    const gate = screen.slice(screen.indexOf('const outcome = await saleGate.current.run'), screen.indexOf("if (outcome.status === 'busy') return", screen.indexOf('const outcome = await saleGate.current.run')))
    expect(gate).toMatch(/const again = refusedNumber\.current\.again\(saleUuid\)\r?\n/)
    expect(gate).toContain('const reserved = again ? { orderNo: again, error: undefined } : await reserveOrderNo(')
    expect(gate.indexOf('refusedNumber.current.keep(saleUuid, orderNo)')).toBeLessThan(gate.indexOf("engine.enqueue('order'"))
    expect(gate.indexOf('refusedNumber.current.clear()')).toBeGreaterThan(gate.indexOf("engine.enqueue('order'"))
  })
})
