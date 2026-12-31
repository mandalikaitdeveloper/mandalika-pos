// An item whose other version is on the server must not look like one that simply arrived.
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { SyncReviewItem } from '@mandalika/api'

let item: SyncReviewItem

vi.mock('../../lib/router/useScreenTabs', () => ({ useScreenTabs: () => ({ tab: 'open' }) }))
vi.mock('../../lib/router/useListState', () => ({ useListState: () => [{ outlet: '', alasan: '', hal: 1, per: 25 }, () => {}] }))
vi.mock('../../hooks/usePolledQuery', () => ({
  // The outlet list is the query without dependencies.
  usePolledQuery: (_fetch: unknown, deps: unknown[]) => ({
    data: deps.length ? { data: [item], meta: { total: 1, page: 1 }, openCount: 1 } : [], error: null, loading: false, refetch: async () => {},
  }),
}))
vi.mock('../../ui/ConfirmDialog', () => ({ useConfirm: () => async () => ({ confirmed: true }), ConfirmDialog: () => null }))
vi.mock('../../lib/useUnsavedChanges', () => ({ useUnsavedChanges: () => {} }))
vi.mock('../ReviewQueueFilters', () => ({ ReviewQueueFilters: () => null }))
vi.mock('../../api', () => ({ api: {} }))

import SyncReview from './SyncReview'
import { SyncReviewDetail } from './SyncReviewDetail'
import { REASON_FILTERS, reasonLabel } from './reviewLabels'

const of = (reviewCode: string, appliedOnServer: boolean): SyncReviewItem => ({
  idempotencyKey: 'k1', outletId: 'o1', outletName: 'Outlet A', type: 'order', reviewCode, appliedOnServer,
  payload: {}, clientCreatedAt: '2026-12-01T00:00:00Z', lastReportedAt: '2026-12-01T00:00:00Z',
} as unknown as SyncReviewItem)

const views = () => ({
  list: renderToStaticMarkup(<SyncReview />),
  detail: renderToStaticMarkup(<SyncReviewDetail item={item} current={item} loadError={false} onRetry={() => {}} onClose={() => {}} onResolved={() => {}} />),
})

describe('key_conflict', () => {
  it('has a label and a filter option instead of the code', () => {
    expect(reasonLabel('key_conflict')).toBe('Nomor unik sudah dipakai transaksi lain')
    expect(REASON_FILTERS).toContainEqual({ id: 'key_conflict', label: 'Nomor unik sudah dipakai transaksi lain' })
  })

  it.each([true, false])('warns that another version is on the server (appliedOnServer %s)', (applied) => {
    item = of('key_conflict', applied)
    for (const [name, out] of Object.entries(views())) {
      expect(out, name).toContain('Versi lain sudah ada di server')
      expect(out, name).not.toContain('Sudah masuk ke server')
    }
  })

  it('keeps "Sudah masuk ke server" for another code', () => {
    item = of('rejected', true)
    for (const out of Object.values(views())) expect(out).toContain('Sudah masuk ke server')
    item = of('rejected', false)
    for (const out of Object.values(views())) expect(out).not.toMatch(/Sudah masuk ke server|Versi lain/)
  })
})
