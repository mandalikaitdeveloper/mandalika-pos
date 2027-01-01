import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  ALL_STATUSES, canRetry, emptyTitle, kindFilterOf, kindLabel, locationText, refText, relaySummary, retryConsequence,
  showsNextAttempt, statusFilterOf, STATUS_LABEL, STATUS_ORDER,
  humanReason, statusTabs, waitingLine, waitingNotice,
} from './erpOutboxFormat'

const report = { disabled: false, claimed: 6, delivered: 3, replayed: 1, held: 2, retried: 1, dead: 4, released: 0 }

type HoldRow = { cause: string; holdReason: string; lastError: string | null; lastHttpStatus: number | null; text: string }

// The server's hold texts; the Go test asserts that it writes exactly these.
const holdReasons = JSON.parse(
  readFileSync(
    new URL('../../../../../backend/internal/integration/erp/testdata/hold_reasons.json', import.meta.url),
    'utf8',
  ),
) as HoldRow[]

describe('erpOutboxFormat', () => {
  it('labels statuses and kinds in Indonesian', () => {
    expect(STATUS_LABEL.dead).toBe('Gagal')
    expect(STATUS_LABEL.replayed).toBe('Diulang')
    expect(kindLabel('transfer_cancel')).toBe('Batal transfer')
    expect(kindLabel('write_off')).toBe('Barang keluar')
    expect(kindLabel('opening')).toBe('Stok awal')
  })
  it('formats refs with part suffix only when split', () => {
    const base = { refNumber: 'INV-1', refId: '12345678-aaaa', part: 1, partCount: 1 }
    expect(refText(base)).toBe('INV-1')
    expect(refText({ ...base, part: 2, partCount: 3 })).toBe('INV-1 (bagian 2/3)')
    expect(refText({ ...base, refNumber: null })).toBe('12345678')
  })
  it('shows the location name and falls back to type and short id when the location is gone', () => {
    const loc = { locationType: 'outlet' as const, locationId: 'abcdef12-0000' }
    expect(locationText({ ...loc, locationName: 'Outlet BSD' })).toBe('Outlet BSD')
    expect(locationText({ ...loc, locationName: null })).toBe('Outlet abcdef12')
    expect(locationText({ ...loc, locationName: '  ' })).toBe('Outlet abcdef12')
    expect(locationText({ locationType: 'warehouse', locationId: '99887766-1' })).toBe('Gudang 99887766')
  })
  it('keeps the "Semua" status distinct from the default and from junk in the URL', () => {
    expect(statusFilterOf('dead')).toBe('dead')
    expect(statusFilterOf(ALL_STATUSES)).toBeUndefined()
    expect(statusFilterOf('bogus')).toBeUndefined()
    expect(kindFilterOf('sale')).toBe('sale')
    expect(kindFilterOf('bogus')).toBe('')
  })
  it('summarises a run as three counts with no setting names', () => {
    const s = relaySummary(report)
    expect(s.disabled).toBe(false)
    expect(s.counts).toEqual([
      { label: 'Terkirim', value: 4 },
      { label: 'Ditahan', value: 2 },
      { label: 'Gagal', value: 4 },
    ])
    expect(s.headline).toBeNull()
    expect(s.technical).toContain('Dijadwalkan ulang 1')
    expect(JSON.stringify(s.counts) + (s.headline ?? '')).not.toMatch(/ERP_/)
  })
  it('keeps setting names out of the visible text when the relay is off', () => {
    const off = relaySummary({ ...report, disabled: true, reason: 'ERP_RELAY_ENABLED is off' })
    expect(off.disabled).toBe(true)
    expect(off.counts).toEqual([])
    expect(off.headline).toBe('Relay nonaktif: pengiriman ke ERP dimatikan di server.')
    expect(off.headline).not.toMatch(/ERP_/)
    expect(off.technical.join(' ')).toContain('ERP_RELAY_ENABLED')
    const bad = relaySummary({ ...report, disabled: true, reason: 'invalid ERP relay config' })
    expect(bad.headline).toContain('konfigurasi ERP di server tidak valid')
    expect(bad.headline).not.toMatch(/ERP_/)
    expect(bad.technical.join(' ')).toContain('ERP_BASE_URL')
  })
  it('surfaces why a run stopped', () => {
    const stopped = { ...report, delivered: 0, held: 0, retried: 0, released: 2, stopped: 'unauthorized' as const }
    expect(relaySummary(stopped).headline).toContain('kunci API ERP ditolak (401)')
    expect(relaySummary({ ...stopped, stopped: 'budget' as const }).headline).toContain('batas waktu run habis')
  })
  it('says a 400/422 rebuilds the document and anything else resends the same body', () => {
    expect(retryConsequence({ status: 'dead', lastHttpStatus: 422 })).toContain('dibangun ulang dari pemetaan terkini')
    expect(retryConsequence({ status: 'dead', lastHttpStatus: 400 })).toContain('dibangun ulang dari pemetaan terkini')
    expect(retryConsequence({ status: 'dead', lastHttpStatus: 503 })).toContain('Isi yang sama dikirim lagi')
    expect(retryConsequence({ status: 'held', lastHttpStatus: null })).toContain('Isi yang sama dikirim lagi')
    expect(retryConsequence({ status: 'delivered', lastHttpStatus: 200 })).toContain('sudah ditandai terkirim')
    expect(retryConsequence({ status: 'dead', lastHttpStatus: 503 })).not.toContain('sudah ditandai terkirim')
  })
  it('shows the next attempt only while it is pending or held', () => {
    expect(showsNextAttempt('pending')).toBe(true)
    expect(showsNextAttempt('held')).toBe(true)
    expect(showsNextAttempt('delivered')).toBe(false)
    expect(showsNextAttempt('dead')).toBe(false)
  })
  it('allows retry only from settled statuses', () => {
    expect(canRetry('dead')).toBe(true)
    expect(canRetry('delivered')).toBe(true)
    expect(canRetry('pending')).toBe(false)
    expect(canRetry('sending')).toBe(false)
    // A void-held row waits for the ERP reversal (Phase 5); Retry would only be refused by the server.
    expect(canRetry('held', 'void_erp_pending')).toBe(false)
    expect(canRetry('held', 'unmapped sku')).toBe(true)
  })
  it('titles empty states per filter', () => {
    expect(emptyTitle('dead')).toBe('Tidak ada dokumen gagal')
    expect(emptyTitle('')).toBe('Tidak ada dokumen')
    expect(emptyTitle('sending')).toBe('Tidak ada dokumen sedang dikirim')
  })
  it('orders the status tabs dead first and covers every status', () => {
    expect(STATUS_ORDER).toEqual(['dead', 'held', 'pending', 'sending', 'delivered', 'replayed'])
  })
})

describe('humanReason', () => {
  const base = { status: 'pending' as const, holdReason: null, lastError: null, lastHttpStatus: null }
  it('says nothing when there is no reason', () => {
    expect(humanReason(base)).toBeNull()
  })
  it('says in plain words why each kind of hold waits', () => {
    expect(holdReasons.map((r) => r.cause).sort()).toEqual(['erp_location', 'outlet', 'product', 'warehouse'])
    for (const row of holdReasons) {
      expect(humanReason({ ...row, status: 'held' }), row.cause).toBe(row.text)
    }
  })
  it('reads our own hold text before an older ERP answer', () => {
    const product = holdReasons.find((r) => r.cause === 'product')!
    expect(humanReason({ status: 'held', holdReason: product.holdReason, lastError: 'an older refusal', lastHttpStatus: 422 })).toBe(product.text)
  })
  it('knows an ERP location hold whose answer could not be stored', () => {
    const lost = 'ERP response could not be stored'
    expect(humanReason({ status: 'held', holdReason: lost, lastError: lost, lastHttpStatus: 422 })).toBe('Outlet belum dikenal atau belum diatur di ERP')
  })
  it('blames the ERP location only for a 422 whose message is the hold reason itself', () => {
    const unknown = 'Ditahan, sebabnya ada di Detail teknis'
    const held = { status: 'held' as const, holdReason: 'sebab baru' }
    expect(humanReason({ ...held, lastError: 'an older refusal', lastHttpStatus: 422 })).toBe(unknown)
    expect(humanReason({ ...held, lastError: 'sebab baru', lastHttpStatus: null })).toBe(unknown)
  })
  it('puts a held document in plain words, never the raw reason', () => {
    expect(humanReason({ ...base, holdReason: 'unmapped sku X-1' })).toBe('Ditahan, sebabnya ada di Detail teknis')
    expect(humanReason({ ...base, holdReason: 'void_erp_pending' })).toMatch(/^Menunggu integrasi pembatalan ke ERP/)
  })
  it('names who is at fault by HTTP class', () => {
    expect(humanReason({ ...base, lastHttpStatus: 503, lastError: 'ERP down' })).toBe('ERP sedang bermasalah (HTTP 503)')
    expect(humanReason({ ...base, lastHttpStatus: 422, lastError: '{"detail":"x"}' })).toBe('ERP menolak dokumen (HTTP 422)')
  })
  it('access and busy statuses are not blamed on the document', () => {
    expect(humanReason({ ...base, lastHttpStatus: 403, lastError: 'x' })).toBe('ERP menolak akses (HTTP 403), periksa kredensial')
    expect(humanReason({ ...base, lastHttpStatus: 429, lastError: 'x' })).toBe('ERP sibuk, akan dicoba lagi (HTTP 429)')
  })
  it('does not promise automatic retries after exhausting attempts', () => {
    expect(humanReason({ ...base, status: 'dead', lastHttpStatus: 429 })).toBe('ERP sibuk (HTTP 429)')
    expect(humanReason({ ...base, status: 'dead', lastHttpStatus: 408 })).toBe('ERP sibuk (HTTP 408)')
  })
  it('a failure with no HTTP status is a generic send failure', () => {
    expect(humanReason({ ...base, lastError: 'ECONNRESET' })).toBe('Gagal mengirim ke ERP')
  })
})

describe('statusTabs', () => {
  it('lists Semua first, then every status with its own count', () => {
    const tabs = statusTabs({ dead: 0, held: 0, pending: 1250, sending: 0, delivered: 3, replayed: 0 })
    expect(tabs[0]).toEqual({ id: ALL_STATUSES, label: 'Semua' })
    expect(tabs.map((t) => t.label)).toEqual(['Semua', 'Gagal (0)', 'Ditahan (0)', 'Menunggu (1.250)', 'Mengirim (0)', 'Terkirim (3)', 'Diulang (0)'])
  })
  it('shows plain status names until the counts arrive', () => {
    expect(statusTabs(undefined).map((t) => t.label)).toContain('Gagal')
  })
})

describe('waiting documents', () => {
  const counts = (pending: number, held = 0, sending = 0) => ({ pending, held, sending, delivered: 9, replayed: 0, dead: 2 })
  const waiting = (over: Partial<NonNullable<Parameters<typeof waitingNotice>[1]>> = {}) =>
    ({ overdue: false, keyRefused: false, lateCount: 0, relay: 'on' as const, ...over })
  const all = { overdue: true, keyRefused: true, lateCount: 3 }

  it('names invalid settings before everything else', () => {
    expect(waitingNotice(counts(3), waiting({ ...all, relay: 'invalid' }))).toEqual({
      tone: 'error', title: 'Pengaturan ERP di server tidak valid',
      text: '3 dokumen menunggu. Dokumen terkirim sendiri setelah pengaturan diperbaiki.', show: 'pending',
    })
  })
  it('then a relay that is switched off', () => {
    expect(waitingNotice(counts(2, 1, 1), waiting({ ...all, relay: 'off' }))).toEqual({
      tone: 'warning', title: 'Pengiriman ke ERP dimatikan di server',
      text: '3 dokumen menunggu. Dokumen terkirim sendiri setelah pengiriman dinyalakan. 1 dokumen lain ditahan dan perlu dicek.', show: 'pending',
    })
  })
  it('then a refused key', () => {
    expect(waitingNotice(counts(3, 2), waiting(all))).toEqual({
      tone: 'error', title: 'ERP menolak kunci akses',
      text: '3 dokumen menunggu. Dokumen terkirim sendiri setelah kunci atau izinnya diperbaiki. 2 dokumen lain ditahan dan perlu dicek.', show: 'pending',
    })
  })
  it('promises nothing for held documents when only they wait', () => {
    for (const over of [{ relay: 'invalid' as const }, { relay: 'off' as const }, { keyRefused: true }]) {
      expect(waitingNotice(counts(0, 2), waiting(over))).toMatchObject({ text: '2 dokumen ditahan dan perlu dicek.', show: 'held' })
    }
  })
  it('then documents that wait longer than an hour', () => {
    expect(waitingNotice(counts(3, 2), waiting({ overdue: true, lateCount: 3 }))).toEqual({
      tone: 'warning', title: 'Dokumen ERP menunggu lebih dari 1 jam',
      text: '5 dokumen menunggu. Cek alasannya di daftar Menunggu dan Ditahan.', show: 'pending',
    })
  })
  it('points at the held documents when nothing else is late', () => {
    expect(waitingNotice(counts(1, 2), waiting({ overdue: true }))?.show).toBe('held')
    expect(waitingNotice(counts(0, 2), waiting({ overdue: true }))?.show).toBe('held')
    expect(waitingNotice(counts(1, 2), waiting({ overdue: true, lateCount: undefined }))?.show).toBe('held')
    expect(waitingNotice(counts(1, 2), waiting({ keyRefused: true }))?.show).toBe('pending')
    expect(waitingNotice(counts(1, 2), waiting({ relay: 'off' }))?.show).toBe('pending')
    expect(waitingNotice(counts(0, 0, 1), waiting({ overdue: true }))?.show).toBe('pending')
  })
  it('says nothing without a reason, without documents or without an answer', () => {
    expect(waitingNotice(counts(3, 2), waiting())).toBeNull()
    expect(waitingNotice(counts(0), waiting(all))).toBeNull()
    expect(waitingNotice(counts(3), null)).toBeNull()
    expect(waitingNotice(counts(3), undefined)).toBeNull()
    expect(waitingNotice(undefined, waiting(all))).toBeNull()
  })
  it('writes one line about the oldest waiting document', () => {
    const now = new Date('2026-05-10T08:00:00Z')
    const oldestAt = '2026-05-10T05:00:00Z'
    expect(waitingLine(counts(1), waiting({ oldestAt }), now)).toMatch(/^Dokumen tertua menunggu sejak .+ \(3 jam lalu\)\.$/)
    expect(waitingLine(counts(0), waiting({ oldestAt: null }), now)).toBe('Tidak ada dokumen yang menunggu.')
    // Only documents that were delivered before and are sent again: they have no age, but they do wait.
    expect(waitingLine(counts(2), waiting({ oldestAt: null }), now)).toBe('2 dokumen yang dikirim ulang masih menunggu.')
    expect(waitingLine(counts(2), null, now)).toBeNull()
    expect(waitingLine(undefined, waiting(), now)).toBeNull()
  })
})
