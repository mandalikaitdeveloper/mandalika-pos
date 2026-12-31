import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, createClient, errorText, saveErrorText } from '@mandalika/api'

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

// The same wiring as the Backoffice client.
const describeError = (e: ApiError, isWrite: boolean) =>
  isWrite ? saveErrorText(e, 'Permintaan gagal.') : errorText(e, 'Gagal memuat data.')

function client(extra: Partial<Parameters<typeof createClient>[0]> = {}) {
  return createClient({ baseUrl: 'http://x', getToken: () => 't', getRefresh: () => 'r', describeError, ...extra })
}

async function failure(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p
  } catch (e) {
    return e as ApiError
  }
  throw new Error('expected the request to fail')
}

const WRITE_NO_ANSWER = 'Tidak ada jawaban dari server. Cek dulu apakah perubahan sudah tersimpan sebelum mengulang.'
const READ_NO_ANSWER = 'Tidak ada jawaban dari server. Periksa koneksi internet.'

beforeEach(() => { vi.stubGlobal('fetch', vi.fn()) })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('api client with describeError', () => {
  it('translates a 500 and keeps the status, kind, body, pause and server text', async () => {
    vi.mocked(fetch).mockResolvedValue(json(503, { error: 'internal error (ref a1)' }, { 'Retry-After': '7' }))
    const e = await failure(client().listOutlets())
    expect(e).toBeInstanceOf(ApiError)
    expect(e).toMatchObject({
      status: 503, kind: 'http', retryAfterMs: 7000, body: { error: 'internal error (ref a1)' },
      message: 'Terjadi gangguan di server (ref a1).', serverMessage: 'internal error (ref a1)',
    })
  })

  it('translates a 404 and a lost connection, for reads and for writes', async () => {
    vi.mocked(fetch).mockResolvedValue(json(404, { error: 'not found' }))
    expect(await failure(client().getProduct('p'))).toMatchObject({ status: 404, serverMessage: 'not found' })
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))
    expect((await failure(client().listOutlets())).message).toBe(READ_NO_ANSWER)
    expect((await failure(client().deleteProduct('p'))).message).toBe(WRITE_NO_ANSWER)
  })

  it('translates a CSV download too', async () => {
    vi.mocked(fetch).mockResolvedValue(json(500, { error: 'internal error' }))
    expect(await failure(client().exportStockCount('c'))).toMatchObject({ message: 'Terjadi gangguan di server.', serverMessage: 'internal error' })
  })

  it.each([
    ['import preview', () => client().importCsv('products', { csv: '', fileName: 'a', dryRun: true }), READ_NO_ANSWER],
    ['import apply', () => client().importCsv('products', { csv: '', fileName: 'a', dryRun: false }, 'k'), WRITE_NO_ANSWER],
    ['count preview', () => client().importStockCount('c', { csv: '', dryRun: true }), READ_NO_ANSWER],
    ['count import', () => client().importStockCount('c', { csv: '', dryRun: false }, 'k'), WRITE_NO_ANSWER],
    ['receipt page preview', () => client().previewReceiptPage({} as never, false), READ_NO_ANSWER],
  ])('%s gets the words for what it is', async (_name, call, want) => {
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))
    expect((await failure(call())).message).toBe(want)
  })

  it('does not speak of saved changes when a preview times out', async () => {
    vi.useFakeTimers()
    vi.mocked(fetch).mockImplementation((_u, init) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
    }))
    const p = failure(createClient({ baseUrl: 'http://x', getToken: () => 't' }).previewReceiptPage({} as never, false))
    await vi.advanceTimersByTimeAsync(35_000)
    expect(await p).toMatchObject({ kind: 'timeout', message: 'Server tidak menjawab tepat waktu, coba lagi' })
  })

  it('never changes the refresh error that several requests share', async () => {
    const seen: ApiError[] = []
    vi.mocked(fetch).mockImplementation(async (url) =>
      String(url).endsWith('/auth/refresh') ? json(503, {}) : json(401, { error: 'unauthorized' }))
    const api = client({ describeError: (e) => { seen.push(e); return 'lain' } })
    const [a, b] = await Promise.all([failure(api.listOutlets()), failure(api.listCategories())])
    expect(a).not.toBe(b)
    expect(seen[0]).toBe(seen[1])
    expect(seen[0].message).toBe('pembaruan sesi belum tersedia (503)')
    expect(a.serverMessage).toBe('pembaruan sesi belum tersedia (503)')
  })

  it('leaves the text alone without the option (the tablet)', async () => {
    vi.mocked(fetch).mockResolvedValue(json(500, { error: 'internal error' }))
    const e = await failure(createClient({ baseUrl: 'http://x', getToken: () => 't' }).listOutlets())
    expect(e.message).toBe('internal error')
    expect(e.serverMessage).toBeUndefined()
  })

  it('types an empty 200 answer as an unreadable one', async () => {
    vi.mocked(fetch).mockImplementation(async () => new Response('', { status: 200 }))
    expect(await failure(createClient({ baseUrl: 'http://x', getToken: () => 't' }).listOutlets()))
      .toMatchObject({ kind: 'invalid_response', status: 200 })
    expect((await failure(client().listOutlets())).message).toBe('Terjadi gangguan di server.')
  })
})
