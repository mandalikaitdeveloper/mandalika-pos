import { ArrowLeft } from 'lucide-react'
import { buildHash } from '../../lib/router/hash'
import { Link } from '../../lib/router/Link'
import { useRoute } from '../../lib/router/useRoute'
import { focusOnReportClick } from './focusTitle'
import { carriedDays } from './reportFilters'

/** The same parent destination from a deep link, a filtered report or the weekly page. */
export function ReportListLink({ tab, breadcrumb = false }: { tab: string; breadcrumb?: boolean }) {
  const { path, query } = useRoute()
  return (
    <Link
      to={buildHash([path[0]], carriedDays(query, tab, 'export'))}
      onClick={focusOnReportClick}
      className={breadcrumb
        ? 'inline-flex min-h-9 items-center text-brand-strong underline-offset-4 hover:underline'
        : 'inline-flex min-h-11 items-center gap-2 rounded-md px-2 text-sm font-semibold text-brand-strong hover:bg-paper-1 lg:min-h-9'}
    >
      {!breadcrumb && <ArrowLeft size={17} aria-hidden="true" />}
      {breadcrumb ? 'Laporan' : 'Daftar laporan'}
    </Link>
  )
}
