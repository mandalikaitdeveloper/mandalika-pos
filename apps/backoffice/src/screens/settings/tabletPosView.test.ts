import { describe, it, expect } from 'vitest'
import type { PosDevice, PosDeviceSummary } from '@mandalika/api'
import {
  agoText, appVersionText, attentionExplanation, attentionLine, attentionNotice, deviceExplanation, groupDevices, queueText, statusLabel,
  statusNote, summaryLines,
} from './tabletPosView'

const device = (over: Partial<PosDevice> = {}): PosDevice => ({
  deviceId: 'd1', outletId: 'o1', outletName: 'Outlet Satu', code: 'T1', appVersion: '2.29.0', nativeVersionCode: 14,
  lastSeenAt: null, versionSeenAt: null, status: 'up_to_date', latestVersion: '2.29.0', active: true, lastUserName: null,
  ...over,
})

describe('statusLabel', () => {
  it('names the latest version for a tablet that is behind', () => {
    expect(statusLabel(device({ status: 'behind', latestVersion: '2.29.0' }))).toBe('Tertinggal (terbaru 2.29.0)')
  })
  it('labels the other statuses', () => {
    expect(statusLabel(device({ status: 'up_to_date' }))).toBe('Terbaru')
    expect(statusLabel(device({ status: 'needs_apk' }))).toBe('Perlu APK baru')
    expect(statusLabel(device({ status: 'unreported' }))).toBe('Belum dilaporkan')
  })
  it('reads Tidak aktif for an inactive tablet whatever the status', () => {
    expect(statusLabel(device({ active: false, status: 'behind' }))).toBe('Tidak aktif')
    expect(statusLabel(device({ active: false, status: 'up_to_date' }))).toBe('Tidak aktif')
  })
})

describe('statusNote', () => {
  const withdrawn = device({ status: 'behind', appVersion: '99.0.0', latestVersion: null })
  const pilot = device({ status: 'behind', latestVersion: '2.34.0', latestIsPilot: true })
  it('says a withdrawn version has no replacement instead of promising an update', () => {
    expect(statusNote(withdrawn)).toBe('Versi ini sudah ditarik. Belum ada pengganti.')
    expect(deviceExplanation(withdrawn)).toBe('Versi ini sudah ditarik. Belum ada pengganti.')
  })
  it('names a release that is still in the pilot', () => {
    expect(statusNote(pilot)).toBe('Rilis uji 2.34.0, khusus outlet pilot. Aplikasi lama yang belum mengirim outlet menunggu sampai rilis dibuka untuk semua.')
    expect(deviceExplanation(pilot)).toBe(`${statusNote(pilot)} Periksa pembaruan di tablet ini.`)
  })
  it('adds nothing for an open release, another status or an inactive tablet', () => {
    expect(statusNote(device({ status: 'behind', latestVersion: '2.34.0' }))).toBeNull()
    expect(statusNote(device({ status: 'up_to_date' }))).toBeNull()
    expect(statusNote({ ...pilot, active: false })).toBeNull()
    expect(deviceExplanation(device({ status: 'behind' }))).toContain('Pembaruan aplikasi tersedia')
  })
})

describe('appVersionText', () => {
  it('maps builtin and null', () => {
    expect(appVersionText('builtin')).toBe('Bawaan APK')
    expect(appVersionText(null)).toBe('—')
    expect(appVersionText(undefined)).toBe('—')
    expect(appVersionText('2.29.0')).toBe('2.29.0')
  })
})

describe('summaryLines', () => {
  const r14 = { nativeVersionCode: 14, version: '2.29.0' }
  const r13 = { nativeVersionCode: 13, version: '2.27.1' }
  const s = (releases: PosDeviceSummary['releases']): PosDeviceSummary => ({ releases, activeCount: 6, upToDateCount: 5 })
  it('joins the single release and the count on one line', () => {
    expect(summaryLines(s([r14]))).toEqual(['Versi terbaru (APK 14): 2.29.0 · 5 dari 6 tablet aktif sudah terbaru'])
  })
  it('gives each release its own line, then the count', () => {
    expect(summaryLines(s([r14, r13]))).toEqual([
      'Versi terbaru (APK 14): 2.29.0',
      'Versi terbaru (APK 13): 2.27.1',
      '5 dari 6 tablet aktif sudah terbaru',
    ])
  })
  it('gives only the count with no release', () => {
    expect(summaryLines(s([]))).toEqual(['5 dari 6 tablet aktif sudah terbaru'])
  })
})

describe('agoText', () => {
  const now = new Date('2026-12-05T12:00:00Z')
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()
  it('counts minutes, hours and days', () => {
    expect(agoText(ago(3 * 60_000), now)).toBe('3 menit lalu')
    expect(agoText(ago(2 * 3_600_000), now)).toBe('2 jam lalu')
    expect(agoText(ago(3 * 86_400_000), now)).toBe('3 hari lalu')
  })
  it('says baru saja under a minute and a dash for nothing', () => {
    expect(agoText(ago(20_000), now)).toBe('baru saja')
    expect(agoText(null, now)).toBe('—')
    expect(agoText(undefined, now)).toBe('—')
  })
})

describe('tablet status filters', () => {
  it('keeps server order and never includes an inactive tablet in an active status', () => {
    const devices = [
      device({ code: 'C', status: 'behind' }), device({ code: 'A', status: 'behind' }),
      device({ code: 'B', status: 'unreported' }), device({ code: 'D', status: 'behind', active: false }),
      device({ code: 'E', active: false }),
    ]
    const groups = groupDevices(devices)
    expect(groups.all).toEqual(devices)
    expect(groups.behind.map(d => d.code)).toEqual(['C', 'A'])
    expect(groups.inactive.map(d => d.code)).toEqual(['D', 'E'])
    expect(groups.unreported).toHaveLength(1)
    expect(groups.up_to_date).toHaveLength(0)
    expect(groups.needs_apk).toHaveLength(0)
  })

  it('distinguishes stored reports, missing versions and inactive devices', () => {
    const unreported = device({ status: 'unreported', appVersion: null, nativeVersionCode: null })
    expect(deviceExplanation(unreported)).toContain('belum melaporkan')
    expect(deviceExplanation({ ...unreported, nativeVersionCode: 14 })).toContain('laporan sebelumnya')
    expect(deviceExplanation({ ...unreported, active: false })).toContain('7 hari')
  })
})

describe('tablets to look at', () => {
  const now = new Date('2026-05-10T08:00:00Z')
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString()

  it('counts the number above the table by the server flag, not by the attention', () => {
    expect(attentionNotice([
      device({ attention: 'silent', attentionCounted: true }), device({ attention: 'queue' }), device({ attention: 'queue', attentionCounted: true }),
      device(),
    ])).toBe('2 tablet perlu dicek. Tablet ini mungkin masih menyimpan data yang belum terkirim.')
    expect(attentionNotice([device({ attention: 'queue' }), device()])).toBeNull()
  })

  it('names the reason in the row, also for a tablet that is not counted', () => {
    expect(attentionLine(device({ attention: 'silent', lastSeenAt: ago(300) }), now)).toBe('Shift masih terbuka di server')
    expect(attentionLine(device({ attention: 'queue', queueCount: 3, lastSeenAt: ago(1) }), now)).toBe('3 data belum terkirim')
    expect(attentionLine(device({ attention: 'queue', queueCount: 3, lastSeenAt: ago(300) }), now)).toBe('3 data belum terkirim saat itu')
    expect(attentionLine(device({ attention: null, queueCount: 3 }), now)).toBeNull()
    expect(attentionLine(device({ queueCount: 3 }), now)).toBeNull()
  })

  it('shows a report as current only when the last contact is at most 15 minutes old', () => {
    expect(queueText(device({ queueCount: 0, lastSeenAt: ago(0) }), now)).toBe('Tidak ada')
    expect(queueText(device({ queueCount: 0, lastSeenAt: ago(15) }), now)).toBe('Tidak ada')
    expect(queueText(device({ queueCount: 0, lastSeenAt: ago(16) }), now)).toMatch(/^Tidak ada saat terakhir terhubung \(.+ WIB\)$/)
    expect(queueText(device({ queueCount: 0, lastSeenAt: ago(300) }), now)).toContain('saat terakhir terhubung')
    expect(queueText(device({ queueCount: 2, queueOldestAt: ago(90), lastSeenAt: ago(1) }), now)).toMatch(/^2, tertua sejak .+ WIB$/)
    expect(queueText(device({ queueCount: 2, queueOldestAt: ago(400), lastSeenAt: ago(300) }), now))
      .toMatch(/^2 saat terakhir terhubung \(.+ WIB\)$/)
    expect(queueText(device({ queueCount: null, lastSeenAt: ago(1) }), now)).toBe('Belum dilaporkan')
    expect(queueText(device(), now)).toBe('Belum dilaporkan')
  })

  it('says what to do, without claiming that an absent tablet is connected', () => {
    expect(attentionExplanation(device({ attention: 'silent', lastSeenAt: ago(300) }), now)).toBe(
      'Penjualan atau penutupan shift mungkin masih tersimpan di tablet ini. Nyalakan dan sambungkan tablet ini dulu sebelum menutup shift dari tablet lain. Jika tablet rusak, catat hitungan kasnya lalu tutup dari tablet lain.')
    expect(attentionExplanation(device({ attention: 'queue', lastSeenAt: ago(1) }), now)).toBe(
      'Tablet terhubung, tetapi ada data yang belum terkirim lebih dari 1 jam. Buka status koneksi di tablet dan jangan hapus aplikasinya. Jika yang tertahan adalah tutup shift, cek juga Tinjauan Sinkron.')
    const gone = attentionExplanation(device({ attention: 'queue', lastSeenAt: ago(300) }), now)
    expect(gone).not.toContain('Tablet terhubung')
    expect(gone).toBe(
      'Saat terakhir terhubung, ada data yang belum terkirim lebih dari 1 jam. Sambungkan tablet, buka status koneksinya dan jangan hapus aplikasinya. Jika yang tertahan adalah tutup shift, cek juga Tinjauan Sinkron.')
    expect(attentionExplanation(device(), now)).toBeNull()
  })
})
