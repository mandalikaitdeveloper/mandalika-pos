import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { answer, retry } from '../../testing/loadStates'
import type { Customer } from '@mandalika/api'

vi.mock('../../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../../testing/loadStates')).polled }))
vi.mock('../../ui/Button', async () => ({ Button: (await import('../../testing/loadStates')).Button }))
vi.mock('../../api', () => ({ api: {} }))
vi.mock('../../lib/productCatalogue', () => ({ productCatalogue: {}, activeProducts: () => [] }))

import { ProfileCard, PurchaseHistoryCard } from './CustomerDetailSections'
import { CustomerFilters } from './CustomerFilters'
import { RatingsList } from '../reports/SalesRatingsPanel'

beforeEach(() => answer({}))

const customer = { id: 'c1', name: 'Dewi', phone: '08' } as Customer
const profile = (over: Partial<Parameters<typeof ProfileCard>[0]>) => renderToStaticMarkup(
  <ProfileCard customer={customer} allTags={undefined} cTags={[]} tagBusy={false} toggleTag={() => {}} onManageTags={() => {}}
    tagsError={null} onRetryTags={() => {}} {...over} />,
)

describe('the tags on a customer', () => {
  it('say they did not load instead of saying there is none, and offer to try again', () => {
    let again = 0
    const html = profile({ tagsError: 'gangguan', onRetryTags: () => { again++ } })
    expect(html).toContain('Daftar tag gagal dimuat. gangguan')
    expect(html).not.toContain('Belum ada tag.')
    retry()
    expect(again).toBe(1)
  })

  it('say nothing about being empty before the list has answered', () => {
    expect(profile({})).not.toContain('Belum ada tag.')
  })

  it('still say empty when there is none', () => {
    expect(profile({ allTags: [] })).toContain('Belum ada tag.')
  })
})

describe('the purchases of a customer kept after a failed load', () => {
  it('stay under the message', () => {
    const order = { id: 'o1', orderNumber: 'TRX-9', status: 'completed', total: 1000, createdAt: '2026-12-01T00:00:00Z', items: [], paymentMethod: 'cash' }
    const html = renderToStaticMarkup(<PurchaseHistoryCard orders={[order as never]} total={1} error="gangguan" loading={false}
      onRetry={() => {}} expanded={null} setExpanded={() => {}} />)
    expect(html).toContain('Riwayat pembelian gagal dimuat.')
    expect(html).toContain('TRX-9')
  })
})

describe('the chosen tag and segment while their lists did not load', () => {
  const filters = (tags: never[] | undefined) => renderToStaticMarkup(
    <CustomerFilters search="" value={{ tag: 't1', segmen: 's1', urut: 'belanja' }} tags={tags} segments={tags} onChange={() => {}} />,
  )

  it('are not called unavailable', () => {
    const html = filters(undefined)
    expect(html).not.toContain('tidak tersedia')
    expect(html).toContain('Tag terpilih')
    expect(html).toContain('Segmen terpilih')
  })

  it('are called unavailable once the lists are there without them', () => {
    expect(filters([])).toContain('Tag tidak tersedia')
  })
})

describe('the ratings of a salesperson kept after a failed load', () => {
  it('stay under the message', () => {
    const rating = { id: 'r1', stars: 4, orderNumber: 'ORD-7', businessDate: '2026-12-01', tags: [] }
    const html = renderToStaticMarkup(<RatingsList rows={[rating as never]} loading={false} error="gangguan" onRetry={() => {}} />)
    expect(html).toContain('Gagal memuat penilaian. gangguan')
    expect(html).toContain('ORD-7')
  })

  it('show no empty text without rows', () => {
    expect(renderToStaticMarkup(<RatingsList rows={[]} loading={false} error="gangguan" />)).not.toContain('Belum ada penilaian')
  })
})
