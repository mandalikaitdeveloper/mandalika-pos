import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Wiring pins: the loyalty checks of the cart and of the confirm tap, and their place in the sale.
const screen = readFileSync(new URL('./CashierScreen.tsx', import.meta.url), 'utf8')
const confirm = screen.slice(screen.indexOf('const handleConfirmPayment'), screen.indexOf('const runPrintJobs'))

describe('loyalty wiring', () => {
  it('asks the preview with the total before points and the replaced sale', () => {
    expect(screen).toMatch(/useLoyaltyRewards\(\{[\s\S]{0,400}total: derived\.total \+ derived\.redeemAmount/)
    expect(screen).toContain('state.voidDraft?.orderId || state.voidDraft?.saleOrderUuid')
    expect(screen).toContain('paused: state.isProcessing || state.isSuccessOpen')
  })
  it('takes no gift out while the sale is being saved or shown', () => {
    expect(screen).toMatch(/if \(giftCheck\.state !== 'gone' \|\| state\.isProcessing \|\| state\.isSuccessOpen\) return/)
  })
  it('checks before the sale is planned and queued', () => {
    const check = confirm.indexOf('confirmLoyalty(')
    expect(check).toBeGreaterThan(confirm.indexOf('guard.clearAll'))
    expect(check).toBeLessThan(confirm.indexOf('planSaleTender('))
  })
  it('forgets the answer of the sold cart inside the sale gate', () => {
    const gate = confirm.slice(confirm.indexOf('saleGate.current.run('))
    expect(gate.indexOf('loyaltyRewards.forget()')).toBeGreaterThan(gate.indexOf("engine.enqueue('order'"))
  })
})
