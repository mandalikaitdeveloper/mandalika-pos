import { useState } from 'react'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'

interface ResumeScreenProps {
  onRetry: () => Promise<void>
  onLogout: () => void
}

/** Shown while a stored session cannot be checked. "Keluar" is here so that nobody is stuck. */
export function ResumeScreen({ onRetry, onLogout }: ResumeScreenProps) {
  const [busy, setBusy] = useState(false)

  const retry = async () => {
    setBusy(true)
    await onRetry()
    setBusy(false)
  }

  return (
    <main id="konten" className="flex min-h-screen items-center justify-center bg-paper-0 p-4">
      <Card className="surface-solid w-full max-w-sm space-y-4 rounded-3xl p-8 text-center">
        <div role="status" className="space-y-1">
          <h1 className="text-xl font-black text-ink-900">Belum tersambung ke server</h1>
          <p className="text-sm text-ink-700">Sesi Anda masih tersimpan. Halaman ini mencoba lagi otomatis.</p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={onLogout}>Keluar</Button>
          <Button className="flex-1" loading={busy} onClick={retry}>Coba lagi</Button>
        </div>
      </Card>
    </main>
  )
}
