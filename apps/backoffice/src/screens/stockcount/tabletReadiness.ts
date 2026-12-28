import { format, parseISO } from 'date-fns'
import { id as idLocale } from 'date-fns/locale'
import type { CountReadiness } from '@mandalika/api'

/** Always last: a recent contact does not show that a tablet has sent everything. */
export const READINESS_REMINDER = 'Server tidak bisa melihat antrean tablet. Cek di setiap tablet bahwa semua transaksi sudah terkirim.'
export const READINESS_FAILED = 'Status tablet gagal dimuat. Cek antrean di setiap tablet.'
/** The check is only advice and Mulai, Selesai and Ajukan wait for it, so it gives up early. */
export const READINESS_TIMEOUT_MS = 5000

const lastSeen = (iso: string) => format(parseISO(iso), 'dd MMM HH.mm', { locale: idLocale })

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
  return [...lines, READINESS_REMINDER]
}
