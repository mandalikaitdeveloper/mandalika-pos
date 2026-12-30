export const CASH_NO_SHIFT = 'Buka shift dulu, lalu catat kas masuk/keluar.'

// The server's largest amount for one entry.
const MAX_CASH_ENTRY = 999_999_999_999

/** Why a cash entry cannot be saved now, or null. A shift opening still in the queue counts as an open shift. */
export function cashEntryRefusal(i: { hasShift: boolean; amount: number; description: string }): string | null {
  if (!i.hasShift) return CASH_NO_SHIFT
  if (!Number.isFinite(i.amount) || i.amount < 1 || i.amount > MAX_CASH_ENTRY) return 'Masukkan jumlah yang valid'
  if (!i.description.trim()) return 'Deskripsi wajib diisi'
  return null
}
