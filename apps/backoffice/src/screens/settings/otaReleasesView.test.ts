import { describe, expect, it } from 'vitest'
import type { OtaRelease } from '@mandalika/api'
import {
  apkText, openQuestion, pilotQuestion, releaseActions, releaseTypeText, STATUS, withdrawQuestion,
} from './otaReleasesView'

const rel = (over: Partial<OtaRelease> = {}): OtaRelease => ({
  id: 'r1', version: '2.34.0', nativeVersionCode: 14, status: 'pilot', releaseType: 'test', size: 1, checksum: 'a'.repeat(64),
  commitSha: 'b'.repeat(40), createdAt: '2026-12-29T01:00:00Z', createdByName: 'Admin', openedAt: null, openedByName: null,
  withdrawnAt: null, withdrawnByName: null, nextOpenVersion: null, nextPilotVersion: null, ...over,
})

describe('otaReleasesView', () => {
  it('names every status with its own tone', () => {
    expect(Object.values(STATUS).map((s) => `${s.label}:${s.tone}`)).toEqual([
      'Uji di outlet pilot:warning', 'Semua tablet:success', 'Tergantikan:neutral', 'Ditarik:danger', 'Tidak ditawarkan:neutral',
    ])
  })

  it('offers open and withdraw on a pilot release, withdraw on every other one that is not withdrawn', () => {
    expect(releaseActions(rel({ status: 'pilot' }), [])).toEqual(['open', 'withdraw'])
    expect(releaseActions(rel({ status: 'open' }), [])).toEqual(['withdraw'])
    expect(releaseActions(rel({ status: 'replaced' }), [])).toEqual(['withdraw'])
    expect(releaseActions(rel({ status: 'unavailable' }), [])).toEqual(['withdraw'])
    expect(releaseActions(rel({ status: 'withdrawn' }), [])).toEqual([])
  })

  it('has no withdraw on a second row of a version that is still offered, which would go with it', () => {
    for (const offered of ['open', 'pilot'] as const) {
      const all = [rel({ status: offered }), rel({ id: 'r2', status: 'replaced' }), rel({ id: 'r3', status: 'unavailable' })]
      expect(releaseActions(all[1], all)).toEqual([])
      expect(releaseActions(all[2], all)).toEqual([])
      expect(releaseActions(all[0], all)).toContain('withdraw')
      for (const other of [{ version: '2.33.0' }, { nativeVersionCode: 15 }]) {
        expect(releaseActions(rel({ id: 'r4', status: 'replaced', ...other }), all)).toEqual(['withdraw'])
      }
    }
  })

  it('has no withdraw on a very old release without an APK build, which can never come back', () => {
    expect(releaseActions(rel({ status: 'replaced', nativeVersionCode: null }), [])).toEqual([])
    expect(releaseActions(rel({ status: 'unavailable', nativeVersionCode: null }), [])).toEqual([])
  })

  it('writes the type and the APK build', () => {
    expect([releaseTypeText('test'), releaseTypeText('production'), releaseTypeText(null)]).toEqual(['Uji', 'Produksi', '—'])
    expect([apkText(14), apkText(null)]).toEqual(['14', '—'])
  })

  it('asks before opening and names the pilot outlet only when there is one', () => {
    expect(openQuestion(rel(), 'BSD')).toEqual({
      title: 'Buka versi 2.34.0 untuk semua tablet?',
      consequence: 'Semua tablet dengan APK 14 akan ditawari versi ini. Pastikan tablet di BSD sudah memakainya tanpa masalah.',
      confirmLabel: 'Buka untuk semua',
    })
    expect(openQuestion(rel(), null).consequence).toBe('Semua tablet dengan APK 14 akan ditawari versi ini.')
  })

  it('says what withdrawing does not do', () => {
    expect(withdrawQuestion(rel({ nextPilotVersion: '2.33.0' }), 'BSD')).toEqual({
      title: 'Tarik versi 2.34.0?',
      consequence: 'Versi ini tidak ditawarkan lagi. Tablet yang sudah mengunduhnya tetap memakainya sampai rilis berikutnya. Tablet lain di BSD ditawari versi 2.33.0 sebagai gantinya. Nomor versi ini tidak bisa dipakai lagi.',
      confirmLabel: 'Tarik rilis',
    })
  })

  it('names what tablets are offered in place of the withdrawn release', () => {
    const said = (over: Partial<OtaRelease>, pilot: string | null = 'BSD') => withdrawQuestion(rel(over), pilot).consequence
    const open = { status: 'open' as const, nextOpenVersion: '2.32.0', nextPilotVersion: '2.32.0' }
    expect(said(open)).toContain('Tablet lain dengan APK 14 ditawari versi 2.32.0 sebagai gantinya.')
    expect(said(open)).not.toContain('di BSD')
    expect(said({ ...open, nextPilotVersion: '2.33.0' })).toContain('versi 2.32.0 sebagai gantinya. Tablet lain di BSD ditawari versi 2.33.0.')
    expect(said({ ...open, nextPilotVersion: '2.33.0' }, null)).not.toContain('2.33.0')
    expect(said({ status: 'open' })).toContain('Tidak ada rilis pengganti untuk tablet lain dengan APK 14.')
    expect(said({})).toContain('Tidak ada rilis pengganti untuk tablet lain di BSD.')
    expect(said({ nextPilotVersion: '2.33.0' }, null)).toContain('Outlet pilot belum dipilih, jadi tawaran ke tablet tidak berubah.')
    for (const status of ['replaced', 'unavailable'] as const) {
      expect(said({ status, nextOpenVersion: '2.35.0', nextPilotVersion: '2.35.0' })).toBe(
        'Versi ini sedang tidak ditawarkan. Setelah ditarik, versi ini juga tidak bisa kembali sebagai pengganti. Tablet yang sudah mengunduhnya tetap memakainya sampai rilis berikutnya. Nomor versi ini tidak bisa dipakai lagi.')
    }
  })

  it('asks before a running pilot reaches another outlet, naming every pilot version', () => {
    const q = pilotQuestion([rel(), rel({ id: 'r2', version: '3.0.0', nativeVersionCode: 15 })], 'LWB', true)
    expect(q).toEqual({
      title: 'Pindahkan outlet pilot ke LWB?',
      consequence: 'Versi 2.34.0 dan 3.0.0 yang sedang diuji langsung ditawarkan ke tablet di LWB.',
      confirmLabel: 'Pindahkan',
    })
    expect(pilotQuestion([rel()], 'LWB', false)).toEqual({
      title: 'Jadikan LWB outlet pilot?',
      consequence: 'Versi 2.34.0 yang sedang diuji langsung ditawarkan ke tablet di LWB.',
      confirmLabel: 'Jadikan pilot',
    })
  })
})
