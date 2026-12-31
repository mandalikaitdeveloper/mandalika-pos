import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { SyncReviewItem } from '@mandalika/api'

const list = vi.hoisted(() => ({ rows: [] as unknown[] }))
vi.mock('../../api', () => ({ api: {}, catalogueSignal: {} }))
vi.mock('../../lib/router/useScreenTabs', () => ({ useScreenTabs: () => ({ tab: 'open' }) }))
vi.mock('../../lib/router/useListState', () => ({ useListState: () => [{ outlet: '', alasan: '', hal: 1, per: 25 }, () => {}] }))
vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: (_load: unknown, deps: unknown[]) => ({
    data: deps.length ? { data: list.rows, meta: { total: list.rows.length, page: 1 }, openCount: list.rows.length } : [],
    loading: false, error: null, refetch: () => {},
  }),
}))

import SyncReview from './SyncReview'

// Reported long ago, so that only a tablet that should still report it is called silent.
const render = (extra: Partial<SyncReviewItem>): string => {
  list.rows = [{
    idempotencyKey: 'k', outletId: 'o', outletName: 'BSD', type: 'order', reviewCode: 'rejected', payload: {},
    clientCreatedAt: '2026-10-01T03:00:00Z', firstReportedAt: '2026-10-01T03:00:00Z',
    lastReportedAt: '2026-10-01T03:00:00Z', appliedOnServer: false, ...extra,
  }]
  return renderToStaticMarkup(<SyncReview />)
}

const OTHER = 'Versi lain sudah ada di server'
const STORED = 'Sudah masuk ke server'
const SILENT = 'Lebih dari 3 hari'

describe('the badges of a review entry in the list', () => {
  it('says another version is stored for a used key, never that the entry is', () => {
    const html = render({ reviewCode: 'key_conflict', appliedOnServer: true })
    expect(html).toContain(OTHER)
    expect(html).not.toContain(STORED)
  })
  it('says the same for a sale the server compared and found different', () => {
    const html = render({ otherVersionOnServer: true })
    expect(html).toContain(OTHER)
    expect(html).not.toContain(STORED)
  })
  it('says stored only for what is stored', () => {
    expect(render({ appliedOnServer: true })).toContain(STORED)
    const unknown = render({})
    expect(unknown).not.toContain(STORED)
    expect(unknown).not.toContain(OTHER)
  })
  it('does not call the tablet silent about an entry the server wrote itself', () => {
    expect(render({ reviewCode: 'key_conflict' })).not.toContain(SILENT)
    expect(render({})).toContain(SILENT)
  })
})
