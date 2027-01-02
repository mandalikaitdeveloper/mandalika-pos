import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'

const source = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')

afterEach(() => vi.unstubAllGlobals())

describe('the Backoffice client', () => {
  it('puts an English failure of a read into Indonesian and keeps the server text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'internal error (ref t1)' }), { status: 500 })))
    await expect(api.listOutlets()).rejects.toMatchObject({ message: 'Terjadi gangguan di server (ref t1).', serverMessage: 'internal error (ref t1)' })
  })
  it('gives a write without an answer the words for a write', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(api.deleteCategory('c')).rejects.toMatchObject({
      message: 'Tidak ada jawaban dari server. Cek dulu apakah perubahan sudah tersimpan sebelum mengulang.',
    })
  })
})

describe('failed requests, wiring', () => {
  it('the sign-in screen uses the sign-in words and announces them', () => {
    const src = source('./shell/LoginScreen.tsx')
    expect(src).toContain('signInErrorText(e)')
    expect(src).toContain('role="alert"')
  })
  it('both load hooks put an error made in the browser into words', () => {
    for (const path of ['./hooks/usePolledQuery.ts', './hooks/useCachedList.ts']) {
      expect(source(path)).toContain("errorText(e, 'Gagal memuat data.')")
    }
  })
  it('the reads of the Stok Masuk/Keluar form try again sooner', () => {
    expect(source('./screens/stockio/StockIoEditor.tsx').match(/retryFast: true/g)).toHaveLength(4)
  })
  it('a failed CSV apply, of either kind, gives one instruction', () => {
    expect(source('./components/ImportDialog.tsx')).toContain("type: 'applyFailed', message: applyFailedMessage(e)")
    const panel = source('./screens/stockcount/CountCsvPanel.tsx')
    expect(panel).toContain('setMessage(applyFailedMessage(e))')
    expect(panel).not.toContain('Coba lagi; kunci')
  })
  it('a count that could not be loaded reaches its screen as unknown, not as zero', () => {
    expect(source('./screens/StockCount.tsx')).toContain('count={lateSales.count} known={lateSales.known}')
    expect(source('./shell/navBadges.ts')).toContain('badgeFor(id, { review, approval, oversell, saleMarks, erp, lateSales, tablets })')
    expect(source('./screens/Reports.tsx')).toContain('oversellOpen={oversellOpen}')
  })
})
