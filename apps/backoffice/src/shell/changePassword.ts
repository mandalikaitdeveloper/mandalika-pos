// Pure helpers for "Ganti Kata Sandi" (kept DOM-free for node tests).
import { validateResetPassword } from '../screens/users/resetPassword'

export const EMPTY_CURRENT_PASSWORD = 'Isi kata sandi lama.'

/** Returns an Indonesian error message, or null when the input is acceptable. */
export function validateChangePassword(current: string, next: string, confirm: string): string | null {
  if (!current) return EMPTY_CURRENT_PASSWORD
  const error = validateResetPassword(next, confirm)
  if (error) return error
  if (next === current) return 'Kata sandi baru harus berbeda dari kata sandi lama.'
  return null
}

/** Maps a failed change to a user-facing message (never echoes raw server text). 0 is "no answer". */
export function changePasswordErrorMessage(status: number | undefined): string {
  switch (status) {
    case 400:
      return 'Kata sandi baru ditolak server. Pastikan 8-128 karakter dan berbeda dari kata sandi lama.'
    case 409:
      return 'Sesi ini sudah berakhir. Keluar, masuk lagi, lalu ganti kata sandi.'
    case 422:
      return 'Kata sandi lama salah.'
    case 429:
      return 'Terlalu banyak percobaan. Tunggu 15 menit, lalu coba lagi.'
    case 503:
      return 'Server sedang sibuk. Coba lagi sebentar.'
    case 0:
      return 'Tidak ada jawaban dari server. Kata sandi mungkin sudah berganti: jika diminta masuk lagi, coba kata sandi baru.'
    default:
      return 'Gagal mengganti kata sandi. Coba lagi.'
  }
}
