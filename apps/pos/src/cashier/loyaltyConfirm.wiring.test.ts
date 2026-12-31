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
  it('tells the check about a correction, and on a refusal takes the gifts off and asks for the points again', () => {
    expect(confirm).toContain('redeemedPoints: derived.redeemedPoints, isCorrection: !!voidDraft,')
    expect(confirm).toMatch(/if \(!loyaltyCheck\.ok\) \{\s+removeGifts\(loyaltyCheck\.removeGifts\)\s+if \(loyaltyCheck\.askPointsAgain\) pointHold\.retry\(\)/)
  })
  it('keeps offline no more points than the server holds', () => {
    expect(screen).toContain('if (pointsAllowed && derived.redeemedPoints <= (heldPoints?.points ?? 0)) return')
  })
  it('tells the hold about a correction, entered payments and the cart\'s own uuid', () => {
    expect(screen).toContain('isCorrection: !!state.voidDraft, customerId: state.selectedCustomer?.id ?? null')
    expect(screen).toContain('hasLines: state.splitMode && state.tenders.length > 0')
    expect(screen).toContain('cartUuid: openCart.ownUuid')
  })
  it('shows the usable points on the chip and the checkout, and a gift list that did not load', () => {
    expect(screen).toContain('points={customerSpendable}')
    expect(screen).toContain('customerPoints={Math.min(customerSpendable, pointHold.available ?? customerSpendable)}')
    expect(screen).toContain('rewardsFailed={rewardsFailed}')
  })
  it('forgets the answer of the sold cart inside the sale gate', () => {
    const gate = confirm.slice(confirm.indexOf('saleGate.current.run('))
    expect(gate.indexOf('loyaltyRewards.forget()')).toBeGreaterThan(gate.indexOf("engine.enqueue('order'"))
  })
  it('frees no hold of a queued sale: the hold is forgotten right after the enqueue, before anything else is awaited', () => {
    const gate = confirm.slice(confirm.indexOf('saleGate.current.run('))
    const forget = gate.indexOf('pointHold.forget()')
    expect(forget).toBeGreaterThan(gate.indexOf("engine.enqueue('order'"))
    expect(forget).toBeLessThan(gate.indexOf('splitDraft.clearForSale('))
  })
  it('the success view draws the totals of the queued receipt, not a new pricing', () => {
    expect(screen).toContain('state.isSuccessOpen && lastReceipt.current ? receiptTotalRows(lastReceipt.current, settings.receipt) : []')
  })
  it('the slip of a correction is told it is one', () => {
    expect(confirm).toContain('derived, state.selectedCustomer?.pointsDebt, !!voidDraft)')
  })
  it('the confirm tap asks the hold, and the success view keeps the points it was priced with', () => {
    expect(confirm).toContain('pointsConfirmed: pointHold.confirmed()')
    expect(screen).toContain('const pointsFrozen = state.isProcessing || state.isSuccessOpen')
    expect(screen).toContain('offlineData.isOnline || pointsFrozen ||')
    expect(screen).toMatch(/if \(offlineData\.isOnline \|\| pointsFrozen \|\| state\.pointsToRedeem === 0\) return/)
  })
})
