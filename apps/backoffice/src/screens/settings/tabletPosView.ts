import type { PosDevice, PosDeviceSummary } from '@mandalika/api'
import { formatCount } from '../../lib/countLabel'
import { fmtWib } from '../../lib/fmtWib'

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** The status column. An inactive tablet reads "Tidak aktif" whatever its version status. */
export function statusLabel(d: PosDevice): string {
  if (!d.active) return 'Tidak aktif'
  switch (d.status) {
    case 'up_to_date':
      return 'Terbaru'
    case 'behind':
      return d.latestVersion ? `Tertinggal (terbaru ${d.latestVersion})` : 'Tertinggal'
    case 'needs_apk':
      return 'Perlu APK baru'
    case 'unreported':
      return 'Belum dilaporkan'
  }
}

export function appVersionText(v: string | null | undefined): string {
  if (!v) return '—'
  return v === 'builtin' ? 'Bawaan APK' : v
}

/** Lines above the table: one per latest release, then the up-to-date count (merged into the line when there is one release). */
export function summaryLines(s: PosDeviceSummary): string[] {
  const count = `${s.upToDateCount} dari ${s.activeCount} tablet aktif sudah terbaru`
  const releases = s.releases.map((r) => `Versi terbaru (APK ${r.nativeVersionCode}): ${r.version}`)
  if (releases.length === 1) return [`${releases[0]} · ${count}`]
  return [...releases, count]
}

export function agoText(iso: string | null | undefined, now: Date): string {
  if (!iso) return '—'
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return '—'
  const diff = Math.max(0, now.getTime() - t)
  if (diff < MINUTE_MS) return 'baru saja'
  if (diff < HOUR_MS) return `${Math.floor(diff / MINUTE_MS)} menit lalu`
  if (diff < DAY_MS) return `${Math.floor(diff / HOUR_MS)} jam lalu`
  return `${Math.floor(diff / DAY_MS)} hari lalu`
}

export const DEVICE_FILTERS = [
  { id: 'all', label: 'Semua' },
  { id: 'needs_apk', label: 'Perlu APK baru' },
  { id: 'behind', label: 'Tertinggal' },
  { id: 'unreported', label: 'Belum dilaporkan' },
  { id: 'up_to_date', label: 'Terbaru' },
  { id: 'inactive', label: 'Tidak aktif' },
] as const

export type DeviceFilter = (typeof DEVICE_FILTERS)[number]['id']

/** The same mutually exclusive buckets drive counts and rows. Do not sort the server's priority order. */
export function groupDevices(devices: PosDevice[]) {
  const groups: Record<DeviceFilter, PosDevice[]> = {
    all: devices, needs_apk: [], behind: [], unreported: [], up_to_date: [], inactive: [],
  }
  for (const d of devices) groups[d.active ? d.status : 'inactive'].push(d)
  return groups
}

/** What "Tertinggal" alone would get wrong, for the row and the detail; null when nothing needs adding. */
export function statusNote(d: PosDevice): string | null {
  if (!d.active || d.status !== 'behind') return null
  // Behind with nothing to offer: the version it runs was withdrawn.
  if (!d.latestVersion) return 'Versi ini sudah ditarik. Belum ada pengganti.'
  return d.latestIsPilot
    ? `Rilis uji ${d.latestVersion}, khusus outlet pilot. Aplikasi lama yang belum mengirim outlet menunggu sampai rilis dibuka untuk semua.`
    : null
}

export function deviceExplanation(d: PosDevice): string {
  if (!d.active) return 'Tidak ada kontak dalam 7 hari terakhir. Tablet ini tidak masuk hitungan tablet aktif.'
  switch (d.status) {
    case 'needs_apk':
      return 'Rilis aplikasi yang lebih baru memerlukan APK baru. Periksa pemasangan APK pada tablet ini.'
    case 'behind': {
      const check = 'Periksa pembaruan di tablet ini.'
      const note = statusNote(d)
      if (!note) return `Pembaruan aplikasi tersedia untuk APK yang terpasang. ${check}`
      // With nothing to offer there is nothing to check for.
      return d.latestVersion ? `${note} ${check}` : note
    }
    case 'unreported':
      return d.appVersion != null || d.nativeVersionCode != null
        ? 'Versi yang tersimpan berasal dari laporan sebelumnya. Versi saat ini belum dapat dipastikan.'
        : 'Tablet belum melaporkan versi aplikasi dan APK secara lengkap.'
    case 'up_to_date':
      return 'Tidak ada pembaruan aplikasi yang tersedia untuk tablet ini.'
  }
}

// A tablet reports every few seconds while it is connected: after this long its report is no longer today's state.
const REPORT_OLD_MS = 15 * MINUTE_MS

const reportIsOld = (d: PosDevice, now: Date): boolean =>
  d.lastSeenAt != null && now.getTime() - Date.parse(d.lastSeenAt) > REPORT_OLD_MS

const wib = (iso: string): string => `${fmtWib(iso)} WIB`

/** Tablets in the number to look at; the server decides which (an old or closed outlet's mark is left out). */
export const countedTablets = (devices: readonly PosDevice[] | undefined): number =>
  (devices ?? []).filter((d) => d.attentionCounted === true).length

/** The warning above the table; null when no tablet is in the number. */
export function attentionNotice(devices: PosDevice[]): string | null {
  const n = countedTablets(devices)
  return n === 0 ? null : `${formatCount(n)} tablet perlu dicek. Tablet ini mungkin masih menyimpan data yang belum terkirim.`
}

/** The second line under "Terakhir terhubung"; it stays for a tablet that is no longer counted. */
export function attentionLine(d: PosDevice, now: Date): string | null {
  if (d.attention === 'silent') return 'Shift masih terbuka di server'
  if (d.attention !== 'queue') return null
  return `${formatCount(d.queueCount ?? 0)} data belum terkirim${reportIsOld(d, now) ? ' saat itu' : ''}`
}

/** "Data belum terkirim" in the detail: the tablet's last report, dated when the tablet has been away since. */
export function queueText(d: PosDevice, now: Date): string {
  if (d.queueCount == null) return 'Belum dilaporkan'
  const count = d.queueCount === 0 ? 'Tidak ada' : formatCount(d.queueCount)
  if (d.lastSeenAt && reportIsOld(d, now)) return `${count} saat terakhir terhubung (${wib(d.lastSeenAt)})`
  return d.queueCount > 0 && d.queueOldestAt ? `${count}, tertua sejak ${wib(d.queueOldestAt)}` : count
}

export function attentionExplanation(d: PosDevice, now: Date): string | null {
  if (d.attention === 'silent') {
    return 'Penjualan atau penutupan shift mungkin masih tersimpan di tablet ini. Nyalakan dan sambungkan tablet ini dulu sebelum menutup shift dari tablet lain. Jika tablet rusak, catat hitungan kasnya lalu tutup dari tablet lain.'
  }
  if (d.attention !== 'queue') return null
  const first = reportIsOld(d, now)
    ? 'Saat terakhir terhubung, ada data yang belum terkirim lebih dari 1 jam. Sambungkan tablet, buka status koneksinya'
    : 'Tablet terhubung, tetapi ada data yang belum terkirim lebih dari 1 jam. Buka status koneksi di tablet'
  return `${first} dan jangan hapus aplikasinya. Jika yang tertahan adalah tutup shift, cek juga Tinjauan Sinkron.`
}
