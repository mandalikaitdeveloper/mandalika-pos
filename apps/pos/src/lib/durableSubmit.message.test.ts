import { describe, expect, it } from 'vitest'
import { notSavedMessage } from './durableSubmit'

const FULL = 'Penyimpanan tablet penuh. Hapus foto atau video, lalu coba lagi. Transaksi ini belum tersimpan.'

describe('notSavedMessage', () => {
  it.each([
    ['the Android journal', new Error('SQLiteFullException: database or disk is full (code 13 SQLITE_FULL)')],
    ['the plugin message alone', { message: 'database or disk is full' }],
    ['the web store', new DOMException('The quota has been exceeded.', 'QuotaExceededError')],
    ['the file system', new Error('write failed: ENOSPC (No space left on device)')],
  ])('names a full storage (%s) and what helps', (_, error) => {
    expect(notSavedMessage('Transaksi', error)).toBe(FULL)
  })

  it('names the action that was not saved', () => {
    expect(notSavedMessage('Refund', new Error('database or disk is full'))).toContain('Refund ini belum tersimpan.')
  })

  it('keeps the general text when the cause is not known', () => {
    for (const error of [undefined, null, new Error('journal conflict'), new Error('SQLiteDiskIOException: disk I/O error'), 'boom']) {
      expect(notSavedMessage('Transaksi', error)).toBe('Transaksi BELUM tersimpan di perangkat. Coba lagi.')
    }
  })
})
