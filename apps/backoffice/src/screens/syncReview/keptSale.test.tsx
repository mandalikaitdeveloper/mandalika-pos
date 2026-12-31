import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { SyncReviewItem } from '@mandalika/api'

vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../lib/useUnsavedChanges', () => ({ useUnsavedChanges: () => {} }))
vi.mock('../../ui/ConfirmDialog', () => ({ ConfirmDialog: () => null, useConfirm: () => async () => ({ confirmed: true }) }))

import { SyncReviewDetail } from './SyncReviewDetail'
import { REASON_FILTERS, keptByServer, reasonLabel, resolveEffect } from './reviewLabels'

const item = (extra: Partial<SyncReviewItem>): SyncReviewItem => ({
  idempotencyKey: 'dev:order:0123456789ab', outletId: 'o', outletName: 'BSD', type: 'order', reviewCode: 'key_conflict',
  reviewReason: 'alasan', payload: {}, clientCreatedAt: '2026-10-01T03:00:00Z', firstReportedAt: '2026-10-01T03:00:00Z',
  lastReportedAt: '2026-10-01T03:00:00Z', appliedOnServer: false, ...extra,
}) as SyncReviewItem

const detail = (it: SyncReviewItem) => renderToStaticMarkup(
  <SyncReviewDetail item={it} current={it} loadError={false} onRetry={() => {}} onClose={() => {}} onResolved={() => {}} />,
)

describe('a sale the server kept for head office', () => {
  it('names the reason and offers it as a filter', () => {
    const label = 'Nomor unik sudah dipakai transaksi lain'
    expect(reasonLabel('key_conflict')).toBe(label)
    expect(REASON_FILTERS).toContainEqual({ id: 'key_conflict', label })
  })
  it('is only a sale with that code', () => {
    expect(keptByServer(item({}))).toBe(true)
    expect(keptByServer(item({ type: 'refund' }))).toBe(false)
    expect(keptByServer(item({ reviewCode: 'rejected' }))).toBe(false)
  })
  it('says what resolving does: the tablet holds nothing to remove', () => {
    expect(resolveEffect(item({}))).toBe('Tablet sudah menandai penjualan ini terkirim. Perbaikan transaksi dilakukan terpisah.')
    expect(resolveEffect(item({ type: 'refund' }))).toBe('Item akan dihapus dari antrean tablet saat terhubung kembali. Perbaikan transaksi dilakukan terpisah.')
  })
  it('does not call the tablet silent, and never shows the green badge for a used key', () => {
    const kept = detail(item({ appliedOnServer: true }))
    expect(kept).toContain('Versi lain sudah ada di server')
    expect(kept).not.toContain('Sudah masuk ke server')
    expect(kept).not.toContain('lebih dari 3 hari')
    const parked = detail(item({ type: 'refund', reviewCode: 'rejected', appliedOnServer: true }))
    expect(parked).toContain('Sudah masuk ke server')
    expect(parked).toContain('lebih dari 3 hari')
    expect(parked).not.toContain('Versi lain')
  })
  it('says another version is stored when the server compared the contents and they differ', () => {
    const other = detail(item({ reviewCode: 'rejected', otherVersionOnServer: true }))
    expect(other).toContain('Versi lain sudah ada di server')
    expect(other).not.toContain('Sudah masuk ke server')
  })
})
