import { describe, expect, it } from 'vitest'
import type { OtaRelease } from '@mandalika/api'
import {
  apkText, openQuestion, pilotQuestion, releaseActions, releaseTypeText, STATUS, withdrawQuestion,
} from './otaReleasesView'

const rel = (over: Partial<OtaRelease> = {}): OtaRelease => ({
  id: 'r1', version: '2.34.0', nativeVersionCode: 14, status: 'pilot', releaseType: 'test', size: 1, checksum: 'a'.repeat(64),
  commitSha: 'b'.repeat(40), createdAt: '2026-12-29T01:00:00Z', createdByName: 'Admin', openedAt: null, openedByName: null,
  withdrawnAt: null, withdrawnByName: null, ...over,
})

describe('otaReleasesView', () => {
  it('names every status with its own tone', () => {
    expect(Object.values(STATUS).map((s) => `${s.label}:${s.tone}`)).toEqual([
      'Uji di outlet pilot:warning', 'Semua tablet:success', 'Tergantikan:neutral', 'Ditarik:danger',
    ])
  })

  it('offers open and withdraw on a pilot release, withdraw only on an open one, nothing else', () => {
    expect(releaseActions('pilot')).toEqual(['open', 'withdraw'])
    expect(releaseActions('open')).toEqual(['withdraw'])
    expect(releaseActions('replaced')).toEqual([])
    expect(releaseActions('withdrawn')).toEqual([])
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
    expect(withdrawQuestion(rel())).toEqual({
      title: 'Tarik versi 2.34.0?',
      consequence: 'Versi ini tidak ditawarkan lagi. Tablet yang sudah mengunduhnya tetap memakainya sampai rilis berikutnya. Nomor versi ini tidak bisa dipakai lagi.',
      confirmLabel: 'Tarik rilis',
    })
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
