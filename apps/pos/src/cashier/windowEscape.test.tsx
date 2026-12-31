import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { components } from '@mandalika/api'

// No DOM here: the windows are rendered with a stand-in Sheet that keeps their Escape handler.
const seen = vi.hoisted(() => ({ busy: false, escape: undefined as (() => void) | undefined, sets: [] as unknown[] }))
vi.mock('../components/ui/Sheet', () => ({
  Sheet: (p: { onEscape?: () => void; onClose?: () => void; children?: ReactNode }) => {
    seen.escape = p.onEscape ?? p.onClose
    return p.children ?? null
  },
}))
// The approval and handover windows keep "busy" in their own state: every flag that starts false starts true instead.
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  return {
    ...react,
    useState: (init?: unknown) => {
      const [value, set] = react.useState(seen.busy && init === false ? true : init)
      return [value, (next: unknown) => { seen.sets.push(next); set(next as never) }]
    },
  }
})
vi.mock('../printer', () => ({ usePrinter: () => ({ isPaired: true }) }))

import { RefundDialog } from './RefundDialog'
import { BatalkanSheet } from './void/BatalkanSheet'
import { ReceiveApprovalModal } from './receive/ReceiveApprovalModal'
import { TandaTerimaPrompt } from './transfers/TandaTerimaPrompt'
import { ShiftBar } from './ShiftBar'
import { SettingsScreen } from '../screens/SettingsScreen'

const order = {
  id: 'o1', orderNumber: 'BSD-00398', status: 'completed', paymentMethod: 'cash', total: 350000, subtotal: 350000,
  discountAmount: 0, taxAmount: 0, createdAt: '2026-11-06T09:42:00Z', items: [],
} as unknown as components['schemas']['Order']
const transfer = { tandaTerimaNo: 'TT-1', source: { id: 'w', name: 'Gudang' } } as unknown as components['schemas']['Transfer']

const windows: [string, (close: () => void) => ReactNode][] = [
  ['refund', (close) => createElement(RefundDialog, { order, isProcessing: seen.busy, onConfirm: () => {}, onClose: close })],
  ['void', (close) => createElement(BatalkanSheet, { order, preview: null, isProcessing: seen.busy, onConfirm: () => {}, onClose: close })],
  ['receive approval', (close) => createElement(ReceiveApprovalModal, {
    receiptKey: 'k', transferId: 't', items: [], reason: '', isOnline: () => true,
    listApprovers: async () => [], requestApproval: async () => ({ approvalGrantId: 'g' }), onCancel: close, onApproved: () => {},
  })],
  ['tanda terima', (close) => createElement(TandaTerimaPrompt, { transfer, receivedByName: 'Rina', receiptSettings: {} as never, onClose: close })],
]

describe('Escape on a window that a tap outside does not close', () => {
  beforeEach(() => { seen.busy = false; seen.escape = undefined })

  it.each(windows)('%s: closes, like its own Batal', (_, make) => {
    const close = vi.fn()
    renderToStaticMarkup(make(close) as never)
    seen.escape?.()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it.each(windows)('%s: does nothing while busy', (_, make) => {
    seen.busy = true
    const close = vi.fn()
    renderToStaticMarkup(make(close) as never)
    expect(seen.escape).toBeTypeOf('function')
    seen.escape?.()
    expect(close).not.toHaveBeenCalled()
  })
})

// The new-shift window keeps "open" in its own state, so every flag starts true to show it; `isOpening` is the busy one.
describe('Escape on Buka Shift Baru', () => {
  beforeEach(() => { seen.busy = true; seen.escape = undefined })
  const bar = (isOpening: boolean) => createElement(ShiftBar, {
    currentShift: null, isLoading: false, isOpening, isOnline: true, canOpen: true,
    onOpenShift: async () => true, onRequestClose: () => {},
  })

  it.each([[false, [false]], [true, []]] as const)('while opening is %s', (isOpening, closes) => {
    renderToStaticMarkup(bar(isOpening))
    expect(seen.escape).toBeTypeOf('function')
    seen.sets.length = 0
    seen.escape?.()
    expect(seen.sets).toEqual(closes)
  })
})

describe('Escape on the cash in and out window', () => {
  beforeEach(() => { seen.escape = undefined })

  it.each([[false, 1], [true, 0]] as const)('while saving is %s', (saving, closes) => {
    seen.busy = saving
    const close = vi.fn()
    renderToStaticMarkup(createElement(SettingsScreen, {
      section: 'cashflow', settings: { paymentMethods: [] } as never, currentShift: null, layoutName: '',
      blindCount: false, onBlindCountChange: () => {}, onClose: close,
    }))
    seen.escape?.()
    expect(close).toHaveBeenCalledTimes(closes)
  })
})
