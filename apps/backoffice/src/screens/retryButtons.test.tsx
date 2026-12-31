import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { answer, retry } from '../testing/loadStates'

const h = vi.hoisted(() => ({ catalogue: { data: [] as unknown[] | undefined, error: null as string | null }, reloaded: 0 }))
vi.mock('../hooks/usePolledQuery', async () => ({ usePolledQuery: (await import('../testing/loadStates')).polled }))
vi.mock('../ui/Button', async () => ({ Button: (await import('../testing/loadStates')).Button }))
vi.mock('../hooks/useCachedList', () => ({ useCachedList: () => ({ ...h.catalogue, loading: false, refetch: async () => { h.reloaded++ } }) }))
vi.mock('../api', () => ({ api: {} }))
vi.mock('../lib/productCatalogue', () => ({ productCatalogue: {}, activeProducts: () => [] }))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { id: 'me', role: 'admin' } }) }))
vi.mock('../outlet', () => ({ useOutlet: () => ({ outletId: null, activeOutletId: null, activeOutletName: null }), useOptionalOutlet: () => null }))
vi.mock('../lib/router/useListState', () => ({
  useListState: (schema: Record<string, { default: unknown }>) =>
    [Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, v.default])), () => {}],
}))
vi.mock('../ui/Toast', () => ({ useToast: () => () => {} }))

import Dashboard from './Dashboard'
import { BundleSettingsPanel } from './products/BundleSettingsPanel'
import { OutletGiveawaySection } from './inventory/OutletGiveawaySection'
import { VoidReportTab } from './reports/VoidReportTab'
import { OtaReleasesSection } from './settings/OtaReleasesSection'

beforeEach(() => {
  h.catalogue = { data: [], error: null }
  answer({})
})

describe('Ringkasan', () => {
  it('offers to try again when the sales did not load', () => {
    answer({ fetchDashboard: { error: 'gangguan', loading: false } })
    expect(renderToStaticMarkup(<Dashboard />)).toContain('Data penjualan belum dapat dimuat lengkap. gangguan')
    expect(retry()).toEqual(['fetchDashboard'])
  })
})

describe('the user list of the void report', () => {
  it('says it did not load and offers to try again', () => {
    answer({ listUsers: { error: 'gangguan' } })
    const html = renderToStaticMarkup(<VoidReportTab dateFrom="2026-12-01" dateTo="2026-12-10" outletId="" today="2026-12-10" />)
    expect(html).toContain('Daftar pengguna gagal dimuat. gangguan')
    expect(retry()).toEqual(['listUsers'])
  })
})

describe('the bundle list under the bundle prices', () => {
  const settings = { data: { revision: 1, standard: [], linePrices: [], lines: [], outlets: [], groups: [{ id: 'g', name: 'Standar', isDefault: true, outletCount: 0, standard: [], linePrices: [] }] } }

  it('says it did not load and offers to try again', () => {
    // The price form is filled from the first answer, which a single static render cannot show.
    answer({ getBundleCatalog: { error: 'gangguan' }, getBundleSettings: { data: settings } })
    const html = renderToStaticMarkup(<BundleSettingsPanel />)
    expect(html).toContain('Daftar bundle gagal dimuat. gangguan')
    expect(html).not.toContain('Memuat daftar bundle')
    expect(retry()).toEqual(['getBundleCatalog'])
  })
})

describe('the gift per sale of an outlet', () => {
  const section = () => renderToStaticMarkup(
    <OutletGiveawaySection outletId="o1" draft={null} setDraft={() => {}} busy={false} setBusy={() => {}} />,
  )

  it('says it did not load and offers to try again', () => {
    answer({ getOutletGiveaway: { error: 'gangguan' } })
    expect(section()).toContain('Hadiah per transaksi gagal dimuat. gangguan')
    expect(retry()).toEqual(['getOutletGiveaway'])
  })

  it('keeps the form when a later load fails', () => {
    answer({ getOutletGiveaway: { data: { giveaway: { configured: false }, stock: [] }, error: 'gangguan' } })
    const html = section()
    expect(html).toContain('Simpan hadiah')
    expect(html).toContain('Hadiah per transaksi gagal dimuat.')
  })
})

describe('the gift per sale without the product list', () => {
  it('loads the products again', () => {
    h.catalogue = { data: undefined, error: 'gangguan' }
    h.reloaded = 0
    answer({ getOutletGiveaway: { data: { giveaway: { configured: false }, stock: [] } } })
    renderToStaticMarkup(<OutletGiveawaySection outletId="o1" draft={null} setDraft={() => {}} busy={false} setBusy={() => {}} />)
    retry()
    expect(h.reloaded).toBe(1)
  })
})

describe('Ringkasan with numbers from an earlier load', () => {
  it('says the update failed and offers to try again', () => {
    answer({ fetchDashboard: { data: { kind: 'orders', now: new Date('2027-01-01T05:00:00Z'), sale: [], refund: [] }, error: 'gangguan' }, listPromotions: { data: [] } })
    expect(renderToStaticMarkup(<Dashboard />)).toContain('Pembaruan gagal.')
    expect(retry()).toEqual(['fetchDashboard'])
  })
})

describe('the outlet list of the pilot choice of tablet updates', () => {
  it('can be tried again when it did not load', () => {
    answer({ listOtaReleases: { data: { releases: [] } }, listOutlets: { error: 'gangguan' } })
    expect(renderToStaticMarkup(<OtaReleasesSection />)).toContain('Gagal memuat daftar outlet. gangguan')
    expect(retry()).toEqual(['listOutlets'])
  })
})
