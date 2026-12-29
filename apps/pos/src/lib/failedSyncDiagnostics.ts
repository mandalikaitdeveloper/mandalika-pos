type DiagnosticPlatform = {
  share?: (data: ShareData) => Promise<void>
  clipboard?: { writeText: (text: string) => Promise<void> }
}

export const diagnosticExportMessages = {
  shared: 'Log dibagikan. Transaksi gagal tetap tersimpan di tablet.',
  copied: 'Log disalin. Tempel di chat untuk admin. Transaksi gagal tetap tersimpan di tablet.',
  cancelled: 'Berbagi log dibatalkan. Transaksi gagal tetap tersimpan.',
  failed: 'Log belum berhasil disalin atau dibagikan. Transaksi gagal tetap tersimpan.',
  unavailable: 'Fitur berbagi atau salin tidak tersedia. Transaksi gagal tetap tersimpan.',
} as const

/** The button names what will happen: a tablet without a share window copies the log. */
export function diagnosticExportLabel(platform: DiagnosticPlatform = typeof navigator === 'undefined' ? {} : navigator): string {
  return platform.share ? 'Bagikan log' : 'Salin log'
}

/** Delivery only receives detached text; it has no queue mutation capability. */
export async function shareFailedSyncDiagnostics(
  buildDiagnostics: () => string,
  platform: DiagnosticPlatform = typeof navigator === 'undefined' ? {} : navigator,
): Promise<keyof typeof diagnosticExportMessages> {
  try {
    const text = `Mandalika POS — Sync Log\n${new Date().toISOString()}\n\n${buildDiagnostics()}`
    if (platform.share) {
      await platform.share({ title: 'Mandalika POS Sync Log', text })
      return 'shared'
    }
    if (platform.clipboard) {
      await platform.clipboard.writeText(text)
      return 'copied'
    }
    return 'unavailable'
  } catch (error) {
    return error instanceof Error && error.name === 'AbortError' ? 'cancelled' : 'failed'
  }
}
