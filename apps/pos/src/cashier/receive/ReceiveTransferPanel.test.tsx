import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ReceiveForm, ReceiveTransferPanel, offlineReceiveNotice } from './ReceiveTransferPanel'
import type { Transfer } from './receiveTypes'

const transfer = {
  id: 't1', transferNo: 'TRF-2026-00001', status: 'in_transit', source: { kind: 'warehouse', id: 'w', name: 'Gudang' },
  dest: { kind: 'outlet', id: 'o', name: 'Gerai' }, createdAt: '2026-01-01T00:00:00Z',
  items: [{ productId: 'p', productName: 'Alpha', variantSize: 'M', sentQty: 5 }],
} as unknown as Transfer

const panel = (online: boolean, connection: 'online' | 'no_internet' | 'server_problem') =>
  renderToStaticMarkup(createElement(ReceiveTransferPanel, { transfers: [transfer], online, connection, onClose: vi.fn(), onConfirm: vi.fn() }))
const form = (online: boolean) =>
  renderToStaticMarkup(createElement(ReceiveForm, { transfer, notice: offlineReceiveNotice(online, 'no_internet'), draft: undefined, onDraft: vi.fn(), onBack: vi.fn(), onConfirm: vi.fn() }))

describe('receiving without the server', () => {
  it('says so before anything is counted, in the list and in the form', () => {
    const text = 'Persetujuan penerimaan butuh internet. Sambungkan tablet dulu. Angka yang sudah diisi tetap ada di layar ini.'
    expect(panel(false, 'no_internet')).toContain(text)
    expect(form(false)).toContain(text)
    expect(panel(true, 'online')).not.toContain('Persetujuan penerimaan butuh')
    expect(form(true)).not.toContain('Persetujuan penerimaan butuh')
  })

  it('does not blame the tablet internet when the server has the problem', () => {
    const out = panel(false, 'server_problem')
    expect(out).toContain('Server sedang bermasalah')
    expect(out).not.toContain('Sambungkan tablet dulu')
  })

  it('keeps the confirm button usable and shows the counted numbers it is given', () => {
    const out = renderToStaticMarkup(createElement(ReceiveForm, {
      transfer, notice: offlineReceiveNotice(false, 'no_internet'), draft: { qty: { 'p|M': '3' }, reason: 'pecah' },
      onDraft: vi.fn(), onBack: vi.fn(), onConfirm: vi.fn(),
    }))
    expect(out).toContain('value="3"')
    expect(out).toContain('pecah')
    expect(out).not.toMatch(/disabled=""[^>]*>\s*Konfirmasi Penerimaan/)
  })
})

describe('the receiving form stays open for the approval', () => {
  const screen = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'CashierScreen.tsx'), 'utf8')

  it('is not closed when the count is confirmed', () => {
    const onConfirm = screen.slice(screen.indexOf('<ReceiveTransferPanel'), screen.indexOf('onReprintTandaTerima={(t)'))
    expect(onConfirm).toContain('setPendingReceive({')
    expect(onConfirm.slice(onConfirm.indexOf('onConfirm='))).not.toContain('setShowReceive(false)')
  })

  it('closes with the approval window once the receipt is stored', () => {
    const approved = screen.slice(screen.indexOf('const handleReceiveApproved'), screen.indexOf('// Apply font size'))
    expect(approved.indexOf('throw outcome.error')).toBeLessThan(approved.lastIndexOf('setShowReceive(false)'))
    expect(approved).toContain('setPendingReceive(null)')
  })
})

describe('a transfer whose receipt is on the tablet', () => {
  const list = (queued: { transferId: string; parked: boolean }[]) => renderToStaticMarkup(createElement(ReceiveTransferPanel, {
    transfers: [transfer], queued, online: true, connection: 'online', onClose: vi.fn(), onConfirm: vi.fn(),
  }))
  const row = /<button(?:(?!<\/button>).)*TRF-2026-00001/

  it('cannot be opened again while the receipt waits to be sent', () => {
    const out = list([{ transferId: 't1', parked: false }])
    expect(out).toContain('Menunggu dikirim')
    expect(out).toContain('Sudah dihitung di tablet ini. Terkirim otomatis saat ada internet.')
    expect(out).not.toMatch(row)
  })

  it('can be received again when the receipt is held for review', () => {
    const out = list([{ transferId: 't1', parked: true }])
    expect(out).toContain('Perlu ditinjau')
    expect(out).toMatch(row)
  })

  it('counts a live receipt before a held one', () => {
    const out = list([{ transferId: 't1', parked: true }, { transferId: 't1', parked: false }])
    expect(out).toContain('Menunggu dikirim')
    expect(out).not.toMatch(row)
  })

  it('is left out of the menu count and refused a second receipt by the screen', () => {
    const screen = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'CashierScreen.tsx'), 'utf8')
    expect(screen).toContain('inboundCount={inbound.filter((t) => !waitingReceipt(t.id)).length}')
    const approved = screen.slice(screen.indexOf('const handleReceiveApproved'), screen.indexOf('// Apply font size'))
    expect(approved.indexOf('waitingReceipt(pendingReceive.transferId)')).toBeGreaterThan(-1)
    expect(approved.indexOf('waitingReceipt(pendingReceive.transferId)')).toBeLessThan(approved.indexOf('engine.enqueueTransferReceive'))
  })
})
