import { Modal } from '../../ui/Modal'
import { type ReactNode, useContext, useState } from 'react'
import { ChevronRight, Package, ReceiptText, Users, Wallet } from 'lucide-react'
import { BRAND } from '../../lib/brand'
import { formatCount } from '../../lib/countLabel'
import { Link } from '../../lib/router/Link'
import { NavBadgeContext } from '../../shell/navBadges'
import { Badge } from '../../ui/Badge'
import { Card } from '../../ui/Card'
import { DeltaPill } from './components'
import type { DashboardView } from './dashboardView'
import type { overview } from './overview'

const money = BRAND.currency.format

export function SalesKpis({ v, compare }: { v: DashboardView; compare: string }) {
  const metrics = [
    { label: v.net ? 'Omzet' : 'Penjualan', icon: Wallet, value: money(v.revenue), delta: v.deltaRevenue },
    { label: 'Transaksi', icon: ReceiptText, value: formatCount(v.orders), delta: v.deltaOrders },
    { label: 'Produk terjual', icon: Package, value: formatCount(v.itemsSold), delta: v.deltaItems },
    { label: 'Pelanggan teridentifikasi', icon: Users, value: formatCount(v.customers), delta: v.deltaCustomers },
  ]
  return (
    <div className="overview-kpis">
      {metrics.map(({ label, value, icon: Icon, delta }) => (
        <Card key={label} className="overview-kpi">
          <h2 className="flex items-center justify-between gap-1 text-sm font-medium text-ink-700">
            {label}
            <Icon className="size-4 shrink-0 text-brand" aria-hidden="true" />
          </h2>
          <p data-kpi={label} className="font-semibold tracking-tight tabular-nums text-ink-900 wrap-anywhere">{value}</p>
          {compare && !v.trendEmpty && <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-500">
            {delta == null ? 'Belum ada pembanding' : <><DeltaPill deltaPct={delta} /><span className="overview-compare">vs {compare}</span></>}
          </div>}
        </Card>
      ))}
      {compare && !v.trendEmpty && <p className="overview-comparison text-xs text-ink-500">
        Dibandingkan dengan {compare}
      </p>}
    </div>
  )
}

export function DashboardActions({ model }: { model: ReturnType<typeof overview> }) {
  const badgeOf = useContext(NavBadgeContext)
  return (
    <Card className="overview-actions flex flex-col">
      <h2 className="mb-2 text-base font-semibold tracking-tight">{model.actionTitle}</h2>
      <ul className="flex flex-col flex-1 divide-y divide-paper-2">
        {model.actions.map(({ key, id, icon: Icon, title, detail, to }) => {
          // The Laporan number also counts the marked sales, so the Stok Minus card asks for its own.
          const badge = key === 'oversell' ? badgeOf('oversell') : id === 'reports' ? null : badgeOf(id)
          return (
            <li className="flex flex-1" key={to}>
              <Link className="flex w-full items-center gap-2 py-2 hover:bg-paper-1 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand" to={to}>
                <Icon aria-hidden="true" className="size-4 shrink-0 text-brand" />
                <span className="min-w-0 flex-1 text-[13px] font-medium">{title}
                  <span className="mt-0.5 block text-xs font-normal text-ink-500">{detail}</span>
                </span>
                {badge && <Badge tone={badge.tone === 'warn' ? 'warning' : badge.tone}>{badge.count ?? 'Belum diketahui'}</Badge>}
                <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-brand" />
              </Link>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}

export function SalesDetails({ v }: { v: DashboardView }) {
  const rows = [
    ['Transaksi selesai', formatCount(v.orders)],
    ['Rata-rata per transaksi', money(Math.round(v.aov))],
    ['Jenis produk terjual', formatCount(v.distinctProducts)],
  ]
  return (
    <Card className="overview-details">
      <h2 className="text-base font-semibold tracking-tight">Rincian penjualan</h2>
      <dl className="mt-3 divide-y divide-paper-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-1 py-3">
            <dt className="text-ink-700">{label}</dt>
            <dd className="font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  )
}

export function CashierTable({ v, supervisor = false, salesWarning }: { v: DashboardView; supervisor?: boolean; salesWarning?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const rows = v.cashiers
  const preview = supervisor ? rows : rows.slice(0, 3)
  const table = (cashiers: DashboardView['cashiers']) => (
    <table aria-label="Performa kasir" className="overview-table w-full text-right text-[13px] tabular-nums max-sm:text-xs">
      <thead className="bg-paper-1 text-ink-700"><tr>
        <th scope="col" className="text-left font-medium p-2">Kasir</th>
        <th scope="col" className="font-medium p-2">Transaksi</th>
        <th scope="col" className="font-medium p-2">Penjualan</th>
      </tr></thead>
      <tbody>{cashiers.map(c => (
        <tr key={c.id} className="border-t border-paper-2">
          <th scope="row" className="px-2 py-1.5 text-left font-normal wrap-anywhere">{c.name}</th>
          <td className="px-2">{formatCount(c.transactions)}<span className="overview-unit"> transaksi</span></td>
          <td className="px-2 font-medium wrap-anywhere">{money(c.revenue)}</td>
        </tr>
      ))}</tbody>
    </table>
  )
  return (
    <Card className="overview-wide overview-cashiers">
      <h2 className="mb-3 text-base font-semibold tracking-tight">Performa kasir</h2>
      {supervisor && <p className="mb-2 text-xs text-ink-500">Hingga 8 kasir dengan transaksi selesai terbanyak</p>}
      {rows.length ? table(preview) : <p className="text-sm text-ink-500">Belum ada transaksi selesai</p>}
      {rows.length > preview.length && <>
        <button className="overview-link mt-2" type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          Lihat {formatCount(rows.length)} kasir<ChevronRight aria-hidden="true" size={16} />
        </button>
        <Modal open={open} title="Performa kasir" subtitle="Hingga 8 kasir dengan transaksi selesai terbanyak" onClose={() => setOpen(false)}>
          {salesWarning}
          {table(rows)}
        </Modal>
      </>}
    </Card>
  )
}
