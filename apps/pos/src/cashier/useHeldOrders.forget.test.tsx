import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { getKV } from '@mandalika/sync'
import { getHeldOrders, heldOrdersKey, type HeldOrder } from './heldOrders'
import { CASHIER_INITIAL_STATE, type CashierState } from './state/cashierReducer'
import { useHeldOrders } from './useHeldOrders'

// Saving and resuming after head office deleted a customer. The hook is rendered once and then driven from outside.

const stored = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v), removeItem: (k: string) => void stored.delete(k),
})

const sari = { id: 'c-gone', name: 'Sari Dewi', phone: '081234567890', points: 7 }
const line = { productId: 'p1', productName: 'Parfum', variantSize: '30ml', price: 1000, quantity: 1, subtotal: 1000 }
const products = [{ id: 'p1', name: 'Parfum', isActive: true, variants: [{ size: '30ml', price: 1000, stock: 9 }] }]

function hook(outletId: string, state: CashierState, deletedCustomerIds?: string[]) {
  const dispatch = vi.fn()
  const showToast = vi.fn()
  let api!: ReturnType<typeof useHeldOrders>
  const Probe = () => {
    api = useHeldOrders({
      outletId, state, dispatch, deletedCustomerIds, showToast, ensureShift: () => true, offlineLock: () => null, askConfirm: (c) => c.run(),
      getEnv: () => ({ products: products as never, promotions: [], discountCodes: [], ctx: { now: new Date(), outletId } }),
    })
    return null
  }
  renderToStaticMarkup(<Probe />)
  return { api, dispatch, showToast }
}

const selling = { ...CASHIER_INITIAL_STATE, cart: [line], selectedCustomer: { ...sari, totalSpent: 0, visitCount: 0, createdAt: '' } } as CashierState

describe('useHeldOrders after a customer was deleted', () => {
  it('saves the order without the person and never writes them to the tablet', () => {
    const { api, dispatch, showToast } = hook('save-deleted', selling, [sari.id])
    const set = vi.spyOn(getKV(), 'set')
    api.save(sari.name)
    const written = set.mock.calls.map(([, v]) => v).join()
    set.mockRestore()
    expect(written).toContain('p1')
    expect(written).not.toContain(sari.phone)
    expect(written).not.toContain(sari.name)
    expect(showToast.mock.calls[0][0]).toMatch(/^Pesanan "Pesanan \d\d:\d\d" tersimpan/)
    expect(dispatch.mock.calls).toEqual([[{ type: 'CART_CLEAR' }]])
  })

  it('keeps a customer who was not deleted', () => {
    const { api } = hook('save-living', selling, ['someone-else'])
    api.save(sari.name)
    expect(getHeldOrders('save-living').list()[0]).toMatchObject({ name: sari.name, customer: sari })
  })

  it('resumes the stored copy, not the one still on screen', () => {
    const outletId = 'resume-stale'
    const stale: HeldOrder = {
      v: 1, id: 'a', name: sari.name, heldAt: Date.now(), lines: [line], customer: { ...sari }, salesman: null, notes: '',
      discount: { value: 0, type: 'fixed' }, surcharge: { value: 0, type: 'fixed' }, stagedDiscountType: 'fixed',
      promotions: [], codes: [], rewardPicks: {}, loyaltyDropped: false,
    }
    getKV().set(heldOrdersKey(outletId), JSON.stringify([{ ...stale, name: 'Pesanan 09:00', customer: null }]))
    const { api, dispatch } = hook(outletId, CASHIER_INITIAL_STATE)
    api.resume(stale)
    const types = dispatch.mock.calls.map(([a]) => (a as { type: string }).type)
    expect(types).toContain('CART_ADD_ITEM')
    expect(types).not.toContain('SET_CUSTOMER')
  })
})
