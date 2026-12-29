import type { OtaRelease } from '@mandalika/api'

export const STATUS = {
  pilot: { label: 'Uji di outlet pilot', tone: 'warning' },
  open: { label: 'Semua tablet', tone: 'success' },
  replaced: { label: 'Tergantikan', tone: 'neutral' },
  withdrawn: { label: 'Ditarik', tone: 'danger' },
  unavailable: { label: 'Tidak ditawarkan', tone: 'neutral' },
} as const satisfies Record<OtaRelease['status'], { label: string; tone: string }>

export type ReleaseAction = 'open' | 'withdraw'

/** Every release that is not withdrawn can be: a replaced one comes back when a newer one goes. A very
 *  old one without an APK build never does. Withdrawing takes every row of the version and APK build
 *  along, so another row of one that is still offered has no button of its own. */
export function releaseActions(r: OtaRelease, all: OtaRelease[]): ReleaseAction[] {
  if (r.status === 'pilot') return ['open', 'withdraw']
  if (r.status === 'open') return ['withdraw']
  const offeredToo = all.some((o) => (o.status === 'open' || o.status === 'pilot')
    && o.version === r.version && o.nativeVersionCode === r.nativeVersionCode)
  return r.status === 'withdrawn' || r.nativeVersionCode == null || offeredToo ? [] : ['withdraw']
}

export function releaseTypeText(type: string | null): string {
  if (type === 'test') return 'Uji'
  return type === 'production' ? 'Produksi' : '—'
}

export const apkText = (code: number | null): string => (code == null ? '—' : String(code))

export interface Question {
  title: string
  consequence: string
  confirmLabel: string
}

export function openQuestion(r: OtaRelease, pilotName: string | null): Question {
  const who = `Semua tablet dengan APK ${apkText(r.nativeVersionCode)} akan ditawari versi ini.`
  return {
    title: `Buka versi ${r.version} untuk semua tablet?`,
    consequence: pilotName ? `${who} Pastikan tablet di ${pilotName} sudah memakainya tanpa masalah.` : who,
    confirmLabel: 'Buka untuk semua',
  }
}

/** What the tablets without this version are offered in its place: withdrawing can bring an earlier
 *  version back at once. */
function insteadText(r: OtaRelease, pilotName: string | null): string {
  if (r.status === 'open') {
    const build = `dengan APK ${apkText(r.nativeVersionCode)}`
    const everyone = r.nextOpenVersion
      ? `Tablet lain ${build} ditawari versi ${r.nextOpenVersion} sebagai gantinya.`
      : `Tidak ada rilis pengganti untuk tablet lain ${build}.`
    return pilotName && r.nextPilotVersion && r.nextPilotVersion !== r.nextOpenVersion
      ? `${everyone} Tablet lain di ${pilotName} ditawari versi ${r.nextPilotVersion}.`
      : everyone
  }
  if (!pilotName) return 'Outlet pilot belum dipilih, jadi tawaran ke tablet tidak berubah.'
  return r.nextPilotVersion
    ? `Tablet lain di ${pilotName} ditawari versi ${r.nextPilotVersion} sebagai gantinya.`
    : `Tidak ada rilis pengganti untuk tablet lain di ${pilotName}.`
}

export function withdrawQuestion(r: OtaRelease, pilotName: string | null): Question {
  const kept = 'Tablet yang sudah mengunduhnya tetap memakainya sampai rilis berikutnya.'
  const change = r.status === 'open' || r.status === 'pilot'
    ? `Versi ini tidak ditawarkan lagi. ${kept} ${insteadText(r, pilotName)}`
    : `Versi ini sedang tidak ditawarkan. Setelah ditarik, versi ini juga tidak bisa kembali sebagai pengganti. ${kept}`
  return {
    title: `Tarik versi ${r.version}?`,
    consequence: `${change} Nomor versi ini tidak bisa dipakai lagi.`,
    confirmLabel: 'Tarik rilis',
  }
}

/** Asked while releases are in the pilot: another outlet gets them at once. */
export function pilotQuestion(running: OtaRelease[], outletName: string, hasPilot: boolean): Question {
  const versions = running.map((r) => r.version).join(' dan ')
  return {
    title: hasPilot ? `Pindahkan outlet pilot ke ${outletName}?` : `Jadikan ${outletName} outlet pilot?`,
    consequence: `Versi ${versions} yang sedang diuji langsung ditawarkan ke tablet di ${outletName}.`,
    confirmLabel: hasPilot ? 'Pindahkan' : 'Jadikan pilot',
  }
}
