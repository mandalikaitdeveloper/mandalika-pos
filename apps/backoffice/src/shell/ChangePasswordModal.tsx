import { useState } from 'react'
import { ApiError, type User } from '@mandalika/api'
import { api } from '../api'
import { useAuth } from '../auth'
import { Button } from '../ui/Button'
import { Input } from '../ui/Field'
import { Modal } from '../ui/Modal'
import { useToast } from '../ui/Toast'
import { changePasswordErrorMessage, EMPTY_CURRENT_PASSWORD, validateChangePassword } from './changePassword'

interface ChangePasswordModalProps {
  user: User
  onClose: () => void
}

/** The signed-in user sets their own new password. Mount only while open (state resets per opening). */
export function ChangePasswordModal({ user, onClose }: ChangePasswordModalProps) {
  const toast = useToast()
  const { currentKey } = useAuth()
  const [current, setCurrent] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [touched, setTouched] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ status: number | undefined } | null>(null)

  const validationError = validateChangePassword(current, password, confirm)
  const shownError = failure ? changePasswordErrorMessage(failure.status) : touched ? validationError : null
  // What is wrong with the old password shows under it, everything else under the last field.
  const onCurrent = failure ? failure.status === 422 : shownError === EMPTY_CURRENT_PASSWORD

  const edit = (set: (value: string) => void) => (e: { target: { value: string } }) => {
    set(e.target.value)
    setFailure(null)
  }

  const submit = async () => {
    setTouched(true)
    if (validationError || busy) return
    setBusy(true)
    setFailure(null)
    try {
      await api.changeOwnPassword({ currentPassword: current, newPassword: password, refresh: currentKey() ?? '' })
      toast({ message: 'Kata sandi diganti. Sesi lain sudah diakhiri.', tone: 'ok' })
      onClose()
    } catch (e) {
      setFailure({ status: e instanceof ApiError ? e.status : undefined })
      setBusy(false)
    }
  }

  return (
    <Modal
      open
      onClose={busy ? () => {} : onClose}
      title="Ganti Kata Sandi"
      subtitle={user.displayName}
      footer={
        <>
          <Button variant="secondary" className="flex-1" onClick={onClose} disabled={busy}>Batal</Button>
          <Button className="flex-1" loading={busy} onClick={submit}>{busy ? 'Mengganti...' : 'Ganti Kata Sandi'}</Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <p className="text-sm text-warn-strong bg-warn-bg border border-paper-2 rounded-xl px-3 py-2.5">
          Semua sesi lain akun ini akan berakhir; Anda tetap masuk di sini. Tablet POS yang memakai akun ini keluar otomatis saat
          online. Penjualan yang belum tersinkron tetap tersimpan di tablet dan dikirim setelah ada yang login kembali.
        </p>
        <Input
          label="Kata sandi lama"
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={edit(setCurrent)}
          error={onCurrent ? shownError : null}
        />
        <Input
          label="Kata sandi baru"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={edit(setPassword)}
          hint="8-128 karakter"
        />
        <Input
          label="Ulangi kata sandi baru"
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={edit(setConfirm)}
          error={onCurrent ? null : shownError}
        />
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  )
}
