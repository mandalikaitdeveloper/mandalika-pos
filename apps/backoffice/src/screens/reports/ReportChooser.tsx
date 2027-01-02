import { useRef } from 'react'
import {
  Ban, CalendarDays, ChartNoAxesColumn, ChevronRight, Clock3, ChartPie, Gift, GitCompareArrows, History,
  PackageMinus, PackageOpen, ReceiptText, RotateCcw, SearchX, TicketPercent, UsersRound, type LucideIcon,
} from 'lucide-react'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { ListSearch } from '../../ui/Field'
import { Card } from '../../ui/Card'
import { PageHeader } from '../../ui/PageHeader'
import { cn } from '../../ui/cn'
import { buildHash } from '../../lib/router/hash'
import { Link } from '../../lib/router/Link'
import { useRoute } from '../../lib/router/useRoute'
import { useListState } from '../../lib/router/useListState'
import type { RouteTab } from '../../lib/router/routes'
import { carriedDays } from './reportFilters'
import { chooserGroups, chooserLabel, reportDescriptions } from './chooserGroups'
import { focusOnReportClick, useFocusTitle } from './focusTitle'

const icons: Record<string, LucideIcon> = {
  orders: ReceiptText, export: ChartPie, shifts: Clock3, refund: RotateCcw, voids: Ban,
  grants: Gift, codeReport: TicketPercent, bundles: PackageOpen, oversell: PackageMinus,
  weekly: CalendarDays, sales: UsersRound, peak: ChartNoAxesColumn, compare: GitCompareArrows,
}

interface ReportChooserProps {
  /** The reports this user may open, in route order. */
  tabs: readonly RouteTab[]
  /** The screen's first path segment ("laporan"). */
  base: string
  /** The report opened last in this session; its link is the highlighted one. */
  lastKey: string | null
  oversellOpen: number | null
  /** Sales with an unchecked price or gift mark. */
  marksOpen: number | null
}

const SEARCH_SCHEMA = { search: { key: 'cari', default: '' } }

/** "#/laporan" with no report named: three grouped cards of links to the reports. */
export function ReportChooser({ tabs, base, lastKey, oversellOpen, marksOpen }: ReportChooserProps) {
  const [{ search }, update] = useListState(SEARCH_SCHEMA)
  const setSearch = (search: string) => update({ search }, { replace: true })
  const groups = chooserGroups(tabs, search)
  const count = groups.reduce((total, group) => total + group.tabs.length, 0)
  const { query } = useRoute()
  const root = useRef<HTMLDivElement>(null)
  useFocusTitle(root)
  return (
    <div ref={root} className="report-directory">
      <PageHeader
        title="Pilih laporan"
        className="report-title max-sm:[&>div]:w-full"
        count={<span role="status" className="font-normal text-ink-500">({count})<span className="sr-only"> laporan</span></span>}
        actions={
          <div className="w-full sm:w-80 2xl:w-84">
            <ListSearch label="Cari laporan" value={search} onChange={setSearch} />
          </div>
        }
      />
      {count === 0 && <EmptyState icon={<SearchX />} title="Laporan tidak ditemukan"
        subtitle="Coba nama laporan atau kata kunci lain."
        action={<Button variant="secondary" onClick={() => {
          setSearch('')
          root.current?.querySelector<HTMLInputElement>('input[type=search]')?.focus()
        }}>Hapus pencarian</Button>} />}
      <div className="report-groups">
        {groups.map((g) => (
          <Card key={g.title} className="report-group overflow-hidden" role="group" aria-label={g.title}>
            <div className="group-heading flex min-h-14 items-center gap-2 px-4">
              <h2 className="text-base font-semibold tracking-tight text-ink-900">{g.title}</h2>
              <span className="shrink-0 text-xs text-ink-500">({g.tabs.length})</span>
            </div>
            <div className="border-t border-paper-2 divide-y divide-paper-2">
              {g.tabs.map((t) => {
                const on = t.key === lastKey
                const Icon = icons[t.key] ?? ReceiptText
                return (
                  <Link
                    key={t.key}
                    // With marks open, Transaksi opens on all of them: every date, not today's.
                    to={buildHash([base, t.slug], t.key === 'orders' && marksOpen !== 0
                      ? { tanda: 'open', semua: true }
                      : carriedDays(query, 'export', t.key))}
                    data-tab-key={t.key}
                    onClick={focusOnReportClick}
                    className={cn('report-entry', on && 'report-recent')}
                  >
                    <Icon size={20} strokeWidth={1.7} aria-hidden="true" className="text-brand" />
                    <span className="min-w-0">
                      <span className="report-name font-semibold">
                        {t.key === 'oversell' && oversellOpen
                          ? <>{t.label} <span className="pending-stock">{oversellOpen} belum dicek</span></>
                          : chooserLabel(t, { oversell: oversellOpen, saleMarks: marksOpen })}
                      </span>
                      <span className="mt-1 block text-[13px] leading-5 text-ink-500">{reportDescriptions[t.key]}</span>
                      {on && (
                        <span className="report-history mt-1 flex items-center gap-1 text-xs font-medium text-brand-strong">
                          <History size={13} aria-hidden="true" /> Terakhir dibuka
                        </span>
                      )}
                    </span>
                    <ChevronRight size={16} aria-hidden="true" className="text-brand" />
                  </Link>
                )
              })}
            </div>
          </Card>
        ))}
      </div>
    </div>
  )
}
