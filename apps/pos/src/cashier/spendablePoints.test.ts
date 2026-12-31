import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import { spendablePoints, correctionPoints } from './spendablePoints'
import { heldCustomerRecord, heldOrderFromState } from './heldOrders'
import { CASHIER_INITIAL_STATE } from './state/cashierReducer'

type Customer = components['schemas']['Customer']

const customer = (over: object = {}) => ({ id: 'c1', name: 'Ani', phone: '0812345678', points: 500, ...over }) as Customer

describe('spendablePoints', () => {
  it('is the balance minus the points debt, never below 0', () => {
    expect(spendablePoints(customer())).toBe(500)
    expect(spendablePoints(customer({ pointsDebt: 200 }))).toBe(300)
    expect(spendablePoints(customer({ points: 200, pointsDebt: 200 }))).toBe(0)
    expect(spendablePoints(customer({ points: 100, pointsDebt: 200 }))).toBe(0)
    expect(spendablePoints(null)).toBe(0)
  })

  it('in a correction is never below what the replaced sale used', () => {
    expect(spendablePoints(customer({ points: 100, pointsDebt: 100 }), 200)).toBe(200)
    expect(spendablePoints(customer(), 200)).toBe(500)
  })

  it('gives that floor only to the customer of the replaced sale', () => {
    const draft = { reuse: { customerId: 'c1', points: 200 } }
    expect(correctionPoints(draft, 'c1')).toBe(200)
    expect(correctionPoints(draft, 'c2')).toBe(0)
    expect(correctionPoints(null, 'c1')).toBe(0)
    expect(correctionPoints({}, 'c1')).toBe(0)
  })

  it('stays with the customer of a held cart', () => {
    const held = heldOrderFromState({ ...CASHIER_INITIAL_STATE, selectedCustomer: customer({ pointsDebt: 200 }) }, { id: 'h', name: 'n', now: 0 })
    expect(spendablePoints(heldCustomerRecord(held.customer!, held.heldAt))).toBe(300)
  })
})
