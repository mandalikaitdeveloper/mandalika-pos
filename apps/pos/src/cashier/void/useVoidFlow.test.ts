import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { VoidDraft } from './voidReplacement'

// No DOM here: the hook runs inside a server render, which re-runs the component after each state change. What it
// hands to the replacement cart is the draft under test.
const started = vi.hoisted(() => ({ drafts: [] as unknown[] }))
vi.mock('./voidCheckout', () => ({
  startVoidDraftActions: (_order: unknown, draft: unknown) => { started.drafts.push(draft); return { actions: [], notes: [] } },
  voidSlipData: () => ({}),
}))

import { useVoidFlow } from './useVoidFlow'

const sale = { id: 'o1', orderNumber: 'BSD-0001', status: 'completed', paymentMethod: 'cash', total: 100000, shiftId: 's1', items: [] }

/** "Batalkan & perbaiki" without a preview, by a user who holds `permissions`. */
function correct(permissions: string[]): VoidDraft {
  let step = 0
  const Harness = () => {
    const flow = useVoidFlow({
      engine: { enqueue: async () => undefined },
      dispatch: () => {}, cartHasItems: false, currentShift: { id: 's1', status: 'open' }, isOnline: false, draftOpen: false,
      methods: [{ id: 'cash', label: 'Tunai', isEnabled: true }], giveaway: undefined, voidedBy: 'Rina',
      getEnv: () => ({}) as never,
      getGate: () => ({ user: { role: 'cashier', permissions }, deviceId: 'd1', currentShift: { id: 's1', status: 'open' },
        queuedVoidIds: new Set(), queuedRefundIds: new Set(), syncedVoidIds: new Set(), queuedReplacementOf: new Set() }) as never,
      getPreview: async () => { throw new Error('not read offline') },
      ensureShift: () => true, offlineLock: () => null, askConfirm: () => {}, showToast: () => {}, closePanels: () => {},
      printSlip: async () => {},
    })
    if (step === 0) { step = 1; flow.openVoid(sale as never, sale as never, 'o1') }
    else if (step === 1 && flow.target) { step = 2; void flow.confirm({ choice: 'perbaiki', reason: 'salah_item', note: '', stockChoices: {} } as never) }
    return null
  }
  renderToStaticMarkup(createElement(Harness))
  return started.drafts.at(-1) as VoidDraft
}

describe('the replacement cart of a correction without a preview', () => {
  beforeEach(() => { started.drafts.length = 0 })

  it('starts locked for a user who may cancel any sale but has no cashier right over the own shift', () => {
    expect(correct(['void_any']).amountsLocked).toBe(true)
  })

  it('starts open for the cashier who may cancel sales of the own open shift', () => {
    expect(correct(['void_own_shift']).amountsLocked).toBe(false)
  })
})
