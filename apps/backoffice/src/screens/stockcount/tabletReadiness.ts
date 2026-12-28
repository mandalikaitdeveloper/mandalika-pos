import { format, parseISO } from 'date-fns'
import { id as idLocale } from 'date-fns/locale'
import { ApiError, type CountReadiness } from '@mandalika/api'

/** Always last: a recent contact does not show that a tablet has sent everything. */
export const READINESS_REMINDER = 'Server tidak bisa melihat antrean tablet. Cek di setiap tablet bahwa semua transaksi sudah terkirim.'
export const READINESS_FAILED = 'Status tablet gagal dimuat. Cek antrean di setiap tablet.'
/** The check is only advice and Mulai, Selesai and Ajukan wait for it, so it gives up early. */
export const READINESS_TIMEOUT_MS = 5000
export const WAITING_CHECK_FAILED = 'Status penerimaan transfer gagal dimuat. Cek Persetujuan Stok.'

const lastSeen = (iso: string) => format(parseISO(iso), 'dd MMM HH.mm', { locale: idLocale })

/** A receipt that waits for approval has its bottles on the shelf, so counting them now books them twice. */
const waitingLines = (n: number | undefined): string[] =>
  n && n > 0 ? [`${n} transfer menunggu persetujuan. Barangnya sudah di rak, tetapi belum masuk stok.`] : []

/** A warehouse sells from no tablet: only the waiting receipts concern it. An answer without them says nothing. */
export const warehouseReadinessLines = (r: CountReadiness | null | undefined): string[] => waitingLines(r?.waitingReceipts)

/** A server that cannot answer for a warehouse refuses with 400 when no outlet is active: nothing to say then. */
export const warehouseFailedLines = (e: unknown): string[] =>
  e instanceof ApiError && e.status === 400 ? [] : [WAITING_CHECK_FAILED]

/** What to check before counting an outlet; advisory only. null or an unexpected answer: not loaded. */
export function readinessLines(r: CountReadiness | null | undefined): string[] {
  if (!r || !Array.isArray(r.tablets)) return [READINESS_FAILED]
  const lines: string[] = []
  const quiet = r.tablets.filter((t) => t.quiet)
  if (quiet.length > 0) {
    const names = quiet.map((t) => `${t.code} terakhir ${lastSeen(t.lastSeenAt)}`).join(', ')
    lines.push(`${quiet.length} tablet belum terhubung lebih dari 15 menit (${names}) dan mungkin masih menyimpan penjualan.`)
  }
  if (r.waitingReviewSales > 0) lines.push(`${r.waitingReviewSales} penjualan masih menunggu di Tinjauan Sinkron.`)
  return [...lines, ...waitingLines(r.waitingReceipts), READINESS_REMINDER]
}
