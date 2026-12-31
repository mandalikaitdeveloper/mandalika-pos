import { describe, expect, it } from 'vitest'
import { ApiError, errorText, saveErrorText, signInErrorText } from '@mandalika/api'

const FB = 'Gagal memuat data.'
const NO_ANSWER = 'Tidak ada jawaban dari server. Periksa koneksi internet.'
const NO_ANSWER_WRITE = 'Tidak ada jawaban dari server. Cek dulu apakah perubahan sudah tersimpan sebelum mengulang.'
const SERVER = 'Terjadi gangguan di server.'
const api = (status: number, message: string, kind: ApiError['kind'] = 'http') => new ApiError(status, message, kind)

const ROWS: [string, unknown, string][] = [
  ['not an error', 'boom', FB],
  ['empty message', new Error('  '), FB],
  ['browser TypeError', new TypeError("Cannot read properties of null (reading 'data')"), FB],
  ['SyntaxError', new SyntaxError('Unexpected token'), FB],
  ['own plain Error, unchanged', new Error('A error'), 'A error'],
  ['no answer', api(0, 'Failed to fetch', 'network'), NO_ANSWER],
  ['unreadable answer', api(503, 'respons server tidak valid (503)', 'invalid_response'), SERVER],
  ['server deadline', api(503, 'request timed out, retry'), 'Server terlalu lama memproses permintaan ini. Persempit tanggal atau filter, atau coba lagi nanti.'],
  ['proxy 404', api(404, 'request failed (404)'), SERVER],
  ['outlet not permitted', api(403, 'outlet not permitted'), 'Akun Anda tidak punya akses ke outlet ini.'],
  ['no active outlet', api(400, 'no active outlet'), 'Pilih outlet dulu.'],
  ['relay off', api(409, 'ERP_RELAY_ENABLED is off'), 'Pengiriman ke ERP dimatikan di server.'],
  ['internal error keeps the ref', api(500, 'internal error (ref t1)'), 'Terjadi gangguan di server (ref t1).'],
  ['other 5xx', api(502, 'bad gateway: upstream unavailable'), SERVER],
  ['401', api(401, 'unauthorized'), 'Sesi Anda perlu diperbarui.'],
  ['403', api(403, 'missing permission: manage_stock'), 'Akun Anda tidak punya izin untuk ini.'],
  ['404', api(404, 'not found'), 'Data tidak ditemukan. Periksa outlet yang dipilih, atau muat ulang halaman.'],
  ['409', api(409, 'SKU already exists'), 'Bentrok dengan data yang sudah ada.'],
  ['data conflict on 400', api(400, 'the change conflicts with existing data'), 'Bentrok dengan data yang sudah ada.'],
  ['413', api(413, 'request body too large'), 'Data yang dikirim terlalu besar.'],
  ['429', api(429, 'rate limit exceeded'), 'Terlalu banyak permintaan. Tunggu sebentar.'],
  ['other', api(400, 'invalid input'), 'Data ditolak server. Periksa isian.'],
  ['proxy 400', api(400, 'request failed (400)'), 'Data ditolak server. Periksa isian.'],
]

describe('errorText', () => {
  it.each(ROWS)('%s', (_name, e, want) => {
    expect(errorText(e, FB)).toBe(want)
  })

  it.each([
    'kunci idempotensi sudah dipakai untuk operasi lain', 'kunci idempotensi ini sudah dipakai untuk file lain',
    'Coba kembali', 'Gudang tidak merespons', 'stok tidak cukup', 'persetujuan wajib', 'terjadi konflik data, coba lagi',
    'Nomor telepon tidak valid', 'Format email tidak valid', 'harga tidak valid', 'sudah ada', 'receipt tidak ditemukan, silakan coba lagi',
    'aksi tidak diizinkan dari status \'cancelled\'', 'stok awal tidak bisa diisi saat membuat produk; catat lewat Penerimaan Barang (varian 30ml)',
    'barcode sudah dipakai varian lain: NO 12', 'SKU duplikat dalam produk: NO 12', 'barcode duplikat dalam produk: NO 12',
    'kas awal tidak boleh negatif', 'Lini tidak dikenal: all', 'Template ini sudah diubah di tempat lain. Muat ulang lalu ulangi.',
    'Tata letak ini sudah diubah di tempat lain. Muat ulang lalu ulangi.', 'Server tidak menjawab tepat waktu, coba lagi',
    'sesi diperbarui, coba lagi', 'pelanggan tidak ditemukan',
  ])('passes the Indonesian text through on any status: %s', (text) => {
    for (const status of [400, 409, 503]) expect(errorText(api(status, text), FB)).toBe(text)
  })

  it('gives the same words when its own result passes through again', () => {
    for (const [, e] of ROWS.filter(([name]) => !name.startsWith('own plain'))) {
      const first = errorText(e, FB)
      expect(errorText(new Error(first), FB)).toBe(first)
      expect(errorText(api(400, first), FB)).toBe(first)
    }
  })

  it('leaves a text the client already translated alone, also for a write', () => {
    const e = api(0, NO_ANSWER_WRITE, 'network')
    e.serverMessage = 'Failed to fetch'
    expect(errorText(e, FB)).toBe(NO_ANSWER_WRITE)
  })
})

describe('saveErrorText', () => {
  it('tells the user to check before repeating when a write got no answer', () => {
    expect(saveErrorText(api(0, 'Failed to fetch', 'network'), 'x')).toBe(NO_ANSWER_WRITE)
    expect(saveErrorText(api(503, 'request timed out, retry'), 'x'))
      .toBe('Server terlalu lama memproses permintaan ini. Cek dulu apakah perubahan sudah tersimpan sebelum mengulang.')
  })
  it('reads like errorText otherwise', () => {
    expect(saveErrorText(api(400, 'invalid input'), 'x')).toBe('Data ditolak server. Periksa isian.')
    expect(saveErrorText('boom', 'Gagal menyimpan.')).toBe('Gagal menyimpan.')
  })
})

describe('signInErrorText', () => {
  const translated = (message: string, raw: string, status: number, kind: ApiError['kind'] = 'http') => {
    const e = api(status, message, kind)
    e.serverMessage = raw
    return e
  }
  it('says the email or password is wrong on 401', () => {
    expect(signInErrorText(translated('Sesi Anda perlu diperbarui.', 'unauthorized', 401))).toBe('Email atau kata sandi salah.')
  })
  it('names the wait on 429, rounded up to minutes', () => {
    expect(signInErrorText(new ApiError(429, 'too many attempts, try later', 'http', undefined, 61_000)))
      .toBe('Terlalu banyak percobaan. Coba lagi dalam 2 menit.')
    expect(signInErrorText(new ApiError(429, 'x', 'http', undefined, 0))).toBe('Terlalu banyak percobaan. Coba lagi dalam 1 menit.')
    expect(signInErrorText(api(429, 'rate limit exceeded'))).toBe('Terlalu banyak percobaan. Tunggu beberapa menit, lalu coba lagi.')
  })
  it('never speaks of saved changes or of filters', () => {
    expect(signInErrorText(translated(NO_ANSWER_WRITE, 'Failed to fetch', 0, 'network'))).toBe(NO_ANSWER)
    const late = 'Server tidak menjawab tepat waktu, coba lagi.'
    expect(signInErrorText(api(0, 'Server tidak menjawab tepat waktu. Cek dulu apakah perubahan sudah tersimpan sebelum mengulang.', 'timeout'))).toBe(late)
    expect(signInErrorText(translated('x', 'request timed out, retry', 503))).toBe(late)
  })
  it('falls back for something that is no error', () => {
    expect(signInErrorText(null)).toBe('Masuk gagal. Coba lagi.')
    expect(signInErrorText(translated(SERVER, 'internal error', 500))).toBe(SERVER)
  })
})
