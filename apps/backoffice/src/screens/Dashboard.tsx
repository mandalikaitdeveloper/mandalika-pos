import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { Promotion } from '@mandalika/api'
import { api } from '../api'
import { useAuth } from '../auth'
import { useOutlet } from '../outlet'
import { usePolledQuery } from '../hooks/usePolledQuery'
import { useCachedList } from '../hooks/useCachedList'
import { productCatalogue } from '../lib/productCatalogue'
import { BRAND } from '../lib/brand'
import { Card } from '../ui/Card'
import { PageHeader } from '../ui/PageHeader'
import { Tabs } from '../ui/Tabs'
import { MessageStrip } from '../ui/MessageStrip'
import { Button } from '../ui/Button'
import { CHART_PRIMARY } from '../ui/chartColors'
import { canSeeNav } from '../lib/navAccess'
import { canSeeTab, tabsOf } from '../lib/router/routes'
import { overview } from './dashboard/overview'
import { SalesKpis, DashboardActions, CashierTable, SalesDetails } from './dashboard/OverviewCards'
import { CARD_TITLE, CardLink, PromoCard, StockCard } from './dashboard/RingkasanCards'
import { ProductRanking } from './dashboard/ProductRanking'
import { canOpenTransactions, emptySalesMessage, periodRangeLabel, periodUnit, paymentShareRows, transactionsLink, trendTicks } from './dashboard/ringkasanView'
import { useListState } from '../lib/router/useListState'
import { DASHBOARD_SCHEMA, periodFromSlug, periodSlug } from './dashboard/periodRoute'
import { type Period, PERIOD_TABS, dashboardFetchWindow } from './dashboard/metrics'
import { DASHBOARD_POLL_MS, dashboardView, fetchDashboard, forgetLast30Days, type DashboardData } from './dashboard/fetchDashboard'

import './dashboard/dashboard.css'

const snapshotTime = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
})

const COMPARE_TEXT: Record<Period, string> = {
  today: 'kemarin',
  '7d': '7 hari sebelumnya',
  '30d': '30 hari sebelumnya',
  all: '',
}

// recharts is code-split out of the dashboard's initial bundle; the chart bodies
// live in ./dashboard/Charts and load on first render behind a sized fallback.
const TrendChart = lazy(() =>
  import('./dashboard/Charts').then((m) => ({ default: m.TrendChart })),
)

/** Height-reserving placeholder so lazy chart loading does not shift layout. */
function ChartFallback({ height }: { height: number }) {
  return <div className="animate-pulse bg-gray-50 rounded-xl" style={{ height }} />
}

/** The low-stock card reads the shared product list, at most this stale (it used to be re-read every 12 s). */
const DASHBOARD_CATALOGUE_MAX_AGE_MS = 60_000
const DASHBOARD_PROMO_POLL_MS = 60_000

export default function Dashboard() {
  const controls = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<'chart' | 'table'>('chart')
  const { user } = useAuth()
  const { outletId, activeOutletId, activeOutletName, canSwitch, outlets } = useOutlet()
  // The period is in the URL (#/ringkasan?periode=30h); the default stays out of it.
  const [query, setQuery] = useListState(DASHBOARD_SCHEMA)
  const period = periodFromSlug(query.periode)
  const setPeriod = (p: Period) => setQuery({ periode: periodSlug(p) })

  // One poll = one request: the server aggregate of the period (+ previous period for deltas) computed from the
  // same windows the client math used. A backend without the route (404/405) falls back to today's computation over
  // the full order lists (see fetchDashboard); the window deps below keep the poll sliding past midnight.
  const win = dashboardFetchWindow(period)
  // Above the poll: effects run in order, so this is done before the first request of a visit.
  useEffect(() => forgetLast30Days(), [])
  const oq = usePolledQuery<DashboardData>(
    () => fetchDashboard(api, period, Date.now(), `${user?.id ?? ''}|${outletId ?? ''}`),
    [user?.id, outletId, period, win.dateFrom, win.dateTo],
    DASHBOARD_POLL_MS,
  )
  // Only the low-stock card and the promo names read these: the shared product list (served for up to a minute, then
  // refreshed while the tab stays open) and the promotion list on a minute poll, so the order polls above stay the
  // only 12 s traffic. The order numbers do not depend on either. Everyone who can open Ringkasan sees both cards;
  // only their links follow a permission (the link lands on the Stok tab, so it follows that tab's permission).
  const stokTab = tabsOf('warehouses').find((t) => t.slug === 'stok')
  const canInventory = !!stokTab && canSeeTab(stokTab, user)
  const canPromotions = canSeeNav('promotions', 'manage_promotions', user)

  const pq = useCachedList(productCatalogue, { maxAgeMs: DASHBOARD_CATALOGUE_MAX_AGE_MS })
  const prq = usePolledQuery<Promotion[]>(() => api.listPromotions(), [outletId], DASHBOARD_PROMO_POLL_MS)

  const now = oq.data?.now ?? new Date()
  const outletLabel = activeOutletId ? (activeOutletName ?? 'Outlet terpilih') : null
  const model = overview(user, period, now)
  const header = (
    <PageHeader
      title={model.title}
      className="overview-header"
      meta={<>
        {periodRangeLabel(period, now, 'short')}
        <span className={canSwitch && outlets.length ? 'sr-only' : undefined}> · {outletLabel ?? 'Semua outlet'}</span>
        {oq.data && ` · Diperbarui ${snapshotTime.format(now)} WIB`}
      </>}
      actions={<div ref={controls}>
        <Tabs className="overview-tabs" label="Periode penjualan" value={period} onChange={setPeriod} tabs={PERIOD_TABS} />
      </div>}
    />
  )
  // Keep the same header mounted while the new period loads, including its keyboard focus.
  if (!oq.data) {
    return (
      <div className="overview">
        {header}
        {oq.loading ? (
          <div className="overview-kpis" role="status" aria-label="Memuat penjualan">
            {Array.from({ length: 4 }, (_, i) => <Card key={i} className="animate-pulse h-28" />)}
          </div>
        ) : (
          <MessageStrip tone="error">
            Data penjualan belum dapat dimuat lengkap. {oq.error}{' '}
            <Button variant="secondary" size="sm" onClick={() => void oq.refetch()}>Coba lagi</Button>
          </MessageStrip>
        )}
      </div>
    )
  }

  // null (count every discount label) only when the promotion list failed; while it loads the card shows no numbers.
  const v = dashboardView(oq.data, period, prq.data ?? (prq.error ? null : []))
  const net = v.net
  const { trend, trendEmpty, pay, promo } = v
  const payRows = paymentShareRows(pay)
  const compare = COMPARE_TEXT[period]
  const canTransactions = canOpenTransactions(user)
  const trendCard = (
    <Card className={model.actions.length || model.supervisor ? 'overview-wide' : 'overview-full'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={CARD_TITLE}>{net ? 'Tren omzet' : 'Tren penjualan'}<span className="sr-only"> · {periodUnit(period)}</span></h2>
        <Tabs className="overview-tabs overview-mode" label="Tampilan tren" value={mode} onChange={setMode}
          tabs={[{ id: 'chart', label: 'Grafik' }, { id: 'table', label: 'Tabel' }]} />
      </div>
      <div className="my-3">
        {mode === 'chart' ? (
          <Suspense fallback={<ChartFallback height={180} />}>
            <TrendChart label={net ? 'Omzet' : 'Penjualan'} trend={trend} ticks={trendTicks(period, trend)} />
          </Suspense>
        ) : (
          <div className="min-h-45 max-h-72 overflow-auto" tabIndex={0} role="region" aria-label="Rincian tren">
            <table className="w-full text-right text-sm tabular-nums">
              <thead className="sticky top-0 bg-paper-1"><tr>
                <th className="p-2 text-left">{period === 'today' ? 'Jam' : period === 'all' ? 'Bulan' : 'Hari'}</th>
                <th className="p-2">{net ? 'Omzet' : 'Penjualan'}</th>
              </tr></thead>
              <tbody>{trend.map(row => (
                <tr className="border-b border-paper-2" key={row.label}>
                  <th scope="row" className="p-2 text-left font-medium">{row.label}</th>
                  <td className="p-2">{BRAND.currency.format(row.revenue)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </div>
      <div className="overview-foot">
        {net && <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span>Refund <b className="text-ink-900">{BRAND.currency.format(net.refunds)}</b></span>
          <span>Penjualan setelah refund <b className="text-ink-900">{BRAND.currency.format(net.net)}</b></span>
        </div>}
        {canTransactions && <CardLink to={transactionsLink(period, now)}>Lihat transaksi</CardLink>}
      </div>
    </Card>
  )

  const paymentCard = (
    <Card className="overview-payments">
      <h2 className={`${CARD_TITLE} mb-4`}>Metode pembayaran</h2>
      {payRows.length === 0 ? (
        <p className="text-ink-500 text-sm">Belum ada pembayaran</p>
      ) : (
        <ul className="space-y-4">
          {payRows.map((p) => (
            <li key={p.method}>
              <div className="flex flex-wrap items-baseline justify-between gap-1 text-[13px]">
                <span className="min-w-0 wrap-anywhere text-ink-700">{p.label}</span>
                <span className="tabular-nums">
                  <span className="font-bold text-ink-900">{BRAND.currency.format(p.amount)}</span>
                  <span className="ml-2 inline-block w-10 text-right text-ink-500">{p.percent}%</span>
                </span>
              </div>
              <div className="mt-1 h-1.5 rounded-full bg-paper-1" aria-hidden="true">
                <div className="h-1.5 rounded-full" style={{ width: `${p.barPercent}%`, background: CHART_PRIMARY }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )

  const salesWarning = oq.error && (
    <MessageStrip tone="warning">
      Pembaruan gagal. Angka terakhir yang berhasil dimuat masih ditampilkan.{' '}
      <Button variant="secondary" size="sm" onClick={() => void oq.refetch()}>Coba lagi</Button>
    </MessageStrip>
  )
  const cashierCard = <CashierTable salesWarning={salesWarning} v={v} supervisor={model.supervisor} />
  const actions = model.actions.length > 0 && <DashboardActions model={model} />
  const stock = <StockCard canOpenInventory={canInventory} products={pq.data} loading={pq.loading}
    error={!!pq.error} onRetry={() => void pq.refetch()} />
  const promotions = <PromoCard salesWarning={salesWarning} canOpenPromotions={canPromotions} promo={promo} error={!!prq.error && !prq.data}
    refreshFailed={!!prq.error && !!prq.data} loading={prq.loading && !prq.data} onRetry={() => void prq.refetch()} />

  return (
    <div className="overview">
      {header}
      {/* A change of outlet or period clears the data, so numbers still on screen next to an error belong to this scope. */}
      {salesWarning}
      {!net && <MessageStrip tone="info">Data refund belum tersedia. Penjualan menampilkan transaksi selesai.</MessageStrip>}

      <SalesKpis v={v} compare={compare} />
      {trendEmpty && (
        <MessageStrip tone="info" className="items-center border border-paper-2 rounded-md">
          <div className="flex flex-wrap justify-between items-center gap-2">
            <div>
              <p className="font-semibold">{emptySalesMessage(period, !!net)}</p>
              {period !== 'all' && <p>Pilih periode lain untuk melihat penjualan.</p>}
            </div>
            {period === 'today' && <Button variant="secondary" onClick={() => {
              setPeriod('7d')
              controls.current?.querySelector<HTMLButtonElement>('[data-tab-key="7d"]')?.focus()
            }}>Lihat 7 hari terakhir</Button>}
          </div>
        </MessageStrip>
      )}
      {/* Keep the stock search mounted when the first sale arrives during a poll. */}
      <div className={trendEmpty ? 'overview-grid overview-empty' : 'overview-grid'}>
        {!trendEmpty && <>
          {model.supervisor ? cashierCard : trendCard}
          {actions}
          {model.supervisor && trendCard}
          {paymentCard}
          <ProductRanking top={v.top} bottom={v.bottom} wide={model.supervisor} salesWarning={salesWarning} />
          {(model.supervisor || model.analyst) && <SalesDetails v={v} />}
        </>}
        {stock}
        {trendEmpty && actions}
        {promotions}
        {!trendEmpty && !model.supervisor && cashierCard}
      </div>
    </div>
  )
}
