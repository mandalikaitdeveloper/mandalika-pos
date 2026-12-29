import type { OtaRelease } from '@mandalika/api'

export const STATUS = {
  pilot: { label: 'Uji di outlet pilot', tone: 'warning' },
  open: { label: 'Semua tablet', tone: 'success' },
  replaced: { label: 'Tergantikan', tone: 'neutral' },
  withdrawn: { label: 'Ditarik', tone: 'danger' },
} as const satisfies Record<OtaRelease['status'], { label: string; tone: string }>

export type ReleaseAction = 'open' | 'withdraw'

/** A replaced or withdrawn release is offered to nobody, so nothing can be done with it. */
export function releaseActions(status: OtaRelease['status']): ReleaseAction[] {
  if (status === 'pilot') return ['open', 'withdraw']
  return status === 'open' ? ['withdraw'] : []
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

export function withdrawQuestion(r: OtaRelease): Question {
  return {
    title: `Tarik versi ${r.version}?`,
    consequence: 'Versi ini tidak ditawarkan lagi. Tablet yang sudah mengunduhnya tetap memakainya sampai rilis berikutnya. Nomor versi ini tidak bisa dipakai lagi.',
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
