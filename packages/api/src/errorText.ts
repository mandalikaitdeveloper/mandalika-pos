import { ApiError } from './client'

/*
 * The words a user reads for a failed request. Only English texts are replaced: an Indonesian text (from the server
 * or from our own checks) passes unchanged, whatever the status. The raw text stays on the error for comparisons.
 */

const ENGLISH = new Set(('the is are must not no required requires invalid missing cannot could already unknown failed error ' +
  'unauthorized unauthenticated forbidden conflict conflicts exist exists exceed exceeds exceeded too only with before after ' +
  'permission permitted expired revoked denied insufficient retry unavailable disabled duplicate unexpected down malformed').split(' '))
const INDONESIAN = new Set(('tidak belum sudah harus wajib gagal jangan bukan sedang coba pilih isi di ke dari untuk dan atau yang ' +
  'dengan ini itu melebihi maksimal maks minimal tanpa hanya masih oleh terlalu kosong salah lebih perlu butuh bisa berubah ' +
  'kurang setelah sebelum lagi dobel ganda memerlukan duplikat dalam produk kedaluwarsa diubah diperlukan membutuhkan ketik semua').split(' '))

/** An English marker word and no Indonesian one. */
function isEnglish(text: string): boolean {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? []
  if (words.some((w) => INDONESIAN.has(w))) return false
  return words.some((w) => ENGLISH.has(w)) || /\btimed out\b/i.test(text)
}

const SERVER_TIMEOUT = 'request timed out, retry'
const NO_ANSWER = 'Tidak ada jawaban dari server. Periksa koneksi internet.'
const NO_ANSWER_WRITE = 'Tidak ada jawaban dari server. Cek dulu apakah perubahan sudah tersimpan sebelum mengulang.'
const SLOW_READ = 'Server terlalu lama memproses permintaan ini. Persempit tanggal atau filter, atau coba lagi nanti.'
const SLOW_WRITE = 'Server terlalu lama memproses permintaan ini. Cek dulu apakah perubahan sudah tersimpan sebelum mengulang.'
const SERVER_FAULT = 'Terjadi gangguan di server.'
const BROWSER_ERRORS = [TypeError, RangeError, ReferenceError, SyntaxError]

function statusText(status: number, raw: string): string {
  const ref = /^internal error \(ref (.+)\)$/.exec(raw)
  if (ref) return `Terjadi gangguan di server (ref ${ref[1]}).`
  if (status >= 500) return SERVER_FAULT
  if (status === 409 || raw === 'the change conflicts with existing data') return 'Bentrok dengan data yang sudah ada.'
  switch (status) {
    case 401: return 'Sesi Anda perlu diperbarui.'
    case 403: return 'Akun Anda tidak punya izin untuk ini.'
    case 404: return 'Data tidak ditemukan. Periksa outlet yang dipilih, atau muat ulang halaman.'
    case 413: return 'Data yang dikirim terlalu besar.'
    case 429: return 'Terlalu banyak permintaan. Tunggu sebentar.'
    default: return 'Data ditolak server. Periksa isian.'
  }
}

function describe(e: unknown, fallback: string, isWrite: boolean): string {
  if (!(e instanceof Error) || e.message.trim() === '') return fallback
  if (BROWSER_ERRORS.some((type) => e instanceof type)) return fallback
  // Our own checks throw a plain Error with its final text; a translated ApiError already has one.
  if (!(e instanceof ApiError) || e.serverMessage !== undefined) return e.message
  const raw = e.message
  if (e.kind === 'network') return isWrite ? NO_ANSWER_WRITE : NO_ANSWER
  if (e.kind === 'invalid_response') return SERVER_FAULT
  if (raw === SERVER_TIMEOUT) return isWrite ? SLOW_WRITE : SLOW_READ
  // Not an answer of our own server: a proxy, or a route an older server does not have.
  if (raw === 'request failed (404)') return SERVER_FAULT
  if (!isEnglish(raw)) return raw
  if (raw === 'outlet not permitted') return 'Akun Anda tidak punya akses ke outlet ini.'
  if (raw === 'no active outlet') return 'Pilih outlet dulu.'
  if (raw === 'ERP_RELAY_ENABLED is off') return 'Pengiriman ke ERP dimatikan di server.'
  return statusText(e.status, raw)
}

/** For a read, a preview or an export. */
export function errorText(e: unknown, fallback: string): string {
  return describe(e, fallback, false)
}

/** For a write: without an answer, the change may or may not have been saved. */
export function saveErrorText(e: unknown, fallback: string): string {
  return describe(e, fallback, true)
}

/** For a sign-in screen. Reads the server's own text, so the words for a write never show there. */
export function signInErrorText(e: unknown): string {
  const fallback = 'Masuk gagal. Coba lagi.'
  if (!(e instanceof ApiError)) return errorText(e, fallback)
  if (e.status === 401) return 'Email atau kata sandi salah.'
  if (e.status === 429) {
    if (e.retryAfterMs === undefined) return 'Terlalu banyak percobaan. Tunggu beberapa menit, lalu coba lagi.'
    return `Terlalu banyak percobaan. Coba lagi dalam ${Math.max(1, Math.ceil(e.retryAfterMs / 60_000))} menit.`
  }
  const raw = e.serverMessage ?? e.message
  if (e.kind === 'timeout' || raw === SERVER_TIMEOUT) return 'Server tidak menjawab tepat waktu, coba lagi.'
  return errorText(new ApiError(e.status, raw, e.kind), fallback)
}
