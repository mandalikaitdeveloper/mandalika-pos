import { OFFLINE_CAP_MS, type OfflineCapState } from '@mandalika/sync'

/** A05: after 12 h without an online contact, new sales, refunds and cash in/out lock until the
 *  tablet reconnects. Shift close stays allowed and recorded work is never touched. */
export const OFFLINE_LOCKED_MESSAGE =
  'Tablet offline lebih dari 12 jam. Penjualan, refund, dan kas masuk/keluar dikunci sampai online. Transaksi yang ada tetap aman.'

const HOUR_MS = 3_600_000

/** Whole hours offline, for the chip and the warning. */
export function offlineHours(state: Pick<OfflineCapState, 'offlineMs'>): number {
  return Math.floor((state.offlineMs ?? 0) / HOUR_MS)
}

/** The refusal text when the tablet is locked, else null (proceed). */
export function offlineLockMessage(state: OfflineCapState): string | null {
  return state.level === 'locked' ? OFFLINE_LOCKED_MESSAGE : null
}

/** The main-screen warning from 10 h: the time left before selling stops, rounded down; else null. */
export function offlineLockSoonMessage(state: OfflineCapState): string | null {
  if (state.level !== 'warn' || state.offlineMs === null) return null
  const minutes = Math.floor((OFFLINE_CAP_MS - state.offlineMs) / 60_000)
  const hours = Math.floor(minutes / 60)
  const left = minutes < 1 ? 'kurang dari 1 mnt' : [hours > 0 ? `${hours} jam` : '', minutes % 60 > 0 ? `${minutes % 60} mnt` : ''].filter(Boolean).join(' ')
  return `Sisa ${left}: penjualan berhenti setelah 12 jam tanpa koneksi.`
}

/** The nudge shown from 10 h, else null. */
export function offlineWarnMessage(state: OfflineCapState): string | null {
  return state.level === 'warn'
    ? 'Offline hampir 12 jam. Sambungkan internet agar penjualan tidak terkunci.'
    : null
}
