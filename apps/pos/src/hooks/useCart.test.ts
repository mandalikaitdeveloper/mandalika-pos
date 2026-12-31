import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { components } from '@mandalika/api'
import { CASHIER_INITIAL_STATE, type CashierState } from '../cashier/state/cashierReducer'
import { useCart, type CartDerived } from './useCart'

type AppSettings = components['schemas']['AppSettings']
type LoyaltySettings = components['schemas']['LoyaltySettings']

const settings = { taxEnabled: false, taxRate: 0, roundingEnabled: false, roundingType: 'none' } as AppSettings
const loyalty = { enabled: true, pointsPerThousand: 1, redemptionRate: 100 } as LoyaltySettings
const state: CashierState = {
  ...CASHIER_INITIAL_STATE,
  cart: [{ productId: 'p', productName: 'P', variantSize: '120ml', price: 100000, quantity: 1, subtotal: 100000 }],
  selectedCustomer: { id: 'c', name: 'Budi', phone: '0812', points: 500 } as CashierState['selectedCustomer'],
  pointsToRedeem: 200,
}

function derivedFor(isOnline?: boolean, from: CashierState = state): CartDerived {
  let out: CartDerived | undefined
  const Probe = () => {
    out = useCart({ state: from, dispatch: () => {}, settings, loyalty, ...(isOnline === undefined ? {} : { pointsAllowed: isOnline }) }).derived
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  return out!
}

describe('A21: an offline sale never carries redeemed points', () => {
  it('online: the entered points are redeemed', () => {
    const d = derivedFor(true)
    expect(d.redeemedPoints).toBe(200)
    expect(d.redeemAmount).toBe(20000)
    expect(d.total).toBe(80000)
  })

  it('offline: the redeem drops to 0 and the total is the full price', () => {
    const d = derivedFor(false)
    expect(d.redeemedPoints).toBe(0)
    expect(d.redeemAmount).toBe(0)
    expect(d.total).toBe(100000)
  })

  it('isOnline omitted keeps today\'s behaviour (online)', () => {
    expect(derivedFor().redeemedPoints).toBe(200)
  })
})

describe('the points debt is settled first', () => {
  const inDebt: CashierState = { ...state, selectedCustomer: { ...state.selectedCustomer!, pointsDebt: 450 } }

  it('redeems no more than the balance minus the debt', () => {
    expect(derivedFor(true, inDebt).redeemedPoints).toBe(50)
  })

  it('a correction may still use what the replaced sale used, for that customer only', () => {
    const correcting = (customerId: string): CashierState => ({ ...inDebt, voidDraft: { reuse: { customerId, points: 200 } } as CashierState['voidDraft'] })
    expect(derivedFor(true, correcting('c')).redeemedPoints).toBe(200)
    expect(derivedFor(true, correcting('other')).redeemedPoints).toBe(50)
  })
})
