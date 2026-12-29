import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { OtaRelease, OtaReleaseList, Outlet } from '@mandalika/api'

const m = vi.hoisted(() => ({ list: undefined as unknown, outlets: [] as unknown[] | undefined, error: null as string | null, outletsError: null as string | null }))

vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: (fetcher: () => unknown) => {
    const data = fetcher()
    const isList = data === m.list
    return { data, error: isList ? m.error : m.outletsError, loading: false, refetch: async () => {} }
  },
}))
vi.mock('../../api', () => ({ api: { listOtaReleases: () => m.list, listOutlets: () => m.outlets } }))

import { OtaReleasesSection } from './OtaReleasesSection'

const rel = (over: Partial<OtaRelease>): OtaRelease => ({
  id: 'r1', version: '2.34.0', nativeVersionCode: 14, status: 'pilot', releaseType: 'test', size: 1, checksum: 'abcdef012345'.padEnd(64, '9'),
  commitSha: '1d1896e9f581b92c5c38265dc097cf5d9ef27163', createdAt: '2026-12-29T01:00:00Z', createdByName: 'Rey', openedAt: null,
  openedByName: null, withdrawnAt: null, withdrawnByName: null, nextOpenVersion: null, nextPilotVersion: null, ...over,
})
const list = (over: Partial<OtaReleaseList> = {}): OtaReleaseList => ({
  bucket: 'b', pilotOutletId: 'o1', pilotOutletName: 'BSD', releases: [rel({})], ...over,
})
const render = () => renderToStaticMarkup(<OtaReleasesSection />)

beforeEach(() => {
  m.list = list()
  m.error = null
  m.outletsError = null
  m.outlets = [{ id: 'o1', name: 'BSD', isActive: true }, { id: 'o2', name: 'Tutup', isActive: false }] as Outlet[]
})

describe('OtaReleasesSection', () => {
  it('lists the releases with their columns in order', () => {
    const html = render()
    const heads = ['Versi', 'APK', 'Status', 'Jenis', 'Diterbitkan', 'Commit', 'Checksum', 'Aksi']
    const at = heads.map((h) => html.indexOf(`>${h}</th>`))
    expect(at.every((i) => i >= 0)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(html).toContain('Uji di outlet pilot')
    expect(html).toContain('29 Des 2026 · 08:00 WIB')
    expect(html).toContain('>Rey<')
    expect(html).toContain('>1d1896e<')
    expect(html).toContain('>abcdef012345<')
    expect(html).toContain(`title="${'abcdef012345'.padEnd(64, '9')}"`)
  })

  it('opens pilot releases and withdraws every release that is not withdrawn', () => {
    m.list = list({ releases: [
      rel({}), rel({ id: 'r2', version: '2.33.0', status: 'open' }),
      rel({ id: 'r3', version: '2.32.0', status: 'replaced' }), rel({ id: 'r4', version: '2.31.0', status: 'withdrawn' }),
      rel({ id: 'r5', version: '2.33.0', status: 'replaced' }), // goes with r2, so it has no button
    ] })
    const labels = [...render().matchAll(/aria-label="((?:Buka|Tarik)[^"]*)"/g)].map((x) => x[1])
    expect(labels).toEqual([
      'Buka untuk semua: versi 2.34.0, APK 14', 'Tarik versi 2.34.0, APK 14', 'Tarik versi 2.33.0, APK 14',
      'Tarik versi 2.32.0, APK 14',
    ])
  })

  it('says why a release is not offered, only when there is one', () => {
    expect(render()).not.toContain('Tidak ditawarkan')
    m.list = list({ releases: [rel({ status: 'unavailable' })] })
    const html = render()
    expect(html).toContain('>Tidak ditawarkan<')
    expect(html).toContain('menyimpan berkasnya di luar penyimpanan server ini')
    expect(html).not.toContain('Buka untuk semua: versi')
  })

  it('says when the outlet list cannot be loaded', () => {
    m.outlets = undefined
    m.outletsError = 'boom'
    expect(render()).toContain('Gagal memuat daftar outlet. boom')
  })

  it('offers active outlets and cannot unset a chosen pilot', () => {
    const html = render()
    expect(html).toContain('Disimpan langsung.')
    expect(html).toMatch(/<option value="" disabled="">Pilih outlet<\/option>/)
    expect(html).toContain('>BSD</option>')
    expect(html).not.toContain('Tutup</option>')
    expect(html).toContain('hanya menerima rilis yang sudah dibuka untuk semua.')
    expect(html).not.toContain('Outlet pilot belum dipilih.')
  })

  it('warns while no pilot outlet is chosen', () => {
    m.list = list({ pilotOutletId: null, pilotOutletName: null })
    expect(render()).toContain('Outlet pilot belum dipilih. Rilis baru tidak sampai ke tablet mana pun')
  })

  it('keeps a pilot outlet that is no longer active visible', () => {
    m.list = list({ pilotOutletId: 'o2', pilotOutletName: 'Tutup' })
    expect(render()).toMatch(/<option value="o2" selected="">Tutup \(nonaktif\)<\/option>/)
  })

  it('does not call the pilot outlet inactive while the outlet list is not there', () => {
    m.outlets = undefined
    const html = render()
    expect(html).toMatch(/<option value="o1" selected="">BSD<\/option>/)
    expect(html).not.toContain('nonaktif')
  })

  it('has its own empty and error states', () => {
    m.list = list({ releases: [] })
    expect(render()).toContain('Belum ada rilis aplikasi. Rilis muncul di sini setelah diterbitkan.')
    m.list = list()
    m.error = 'boom'
    expect(render()).toContain('Pembaruan gagal. Daftar masih menampilkan data terakhir. boom')
    expect(render()).toContain('2.34.0')
  })
})
