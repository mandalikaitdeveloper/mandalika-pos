import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { components } from '@mandalika/api'

// No DOM here: the windows are rendered with a stand-in Sheet that keeps their Escape handler.
const seen = vi.hoisted(() => ({ busy: false, escape: undefined as (() => void) | undefined }))
vi.mock('../components/ui/Sheet', () => ({
  Sheet: (p: { onEscape?: () => void; onClose?: () => void; children?: ReactNode }) => {
    seen.escape = p.onEscape ?? p.onClose
    return p.children ?? null
  },
}))
// The approval and handover windows keep "busy" in their own state: every flag that starts false starts true instead.
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>()
  return { ...react, useState: (init?: unknown) => react.useState(seen.busy && init === false ? true : init) }
})
vi.mock('../printer', () => ({ usePrinter: () => ({ isPaired: true }) }))

import { RefundDialog } from './RefundDialog'
import { BatalkanSheet } from './void/BatalkanSheet'
import { ReceiveApprovalModal } from './receive/ReceiveApprovalModal'
import { TandaTerimaPrompt } from './transfers/TandaTerimaPrompt'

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
