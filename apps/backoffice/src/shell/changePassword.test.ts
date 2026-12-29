import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, createClient } from '@mandalika/api'
import { changePasswordErrorMessage, validateChangePassword } from './changePassword'

describe('validateChangePassword', () => {
  it('asks for the old password first', () => {
    expect(validateChangePassword('', 'abcdefgh', 'abcdefgh')).toBe('Isi kata sandi lama.')
  })
  it('applies the length and confirmation rules of a password', () => {
    expect(validateChangePassword('lama-1234', 'abcdefg', 'abcdefg')).toBe('Kata sandi minimal 8 karakter.')
    expect(validateChangePassword('lama-1234', 'a'.repeat(129), 'a'.repeat(129))).toBe('Kata sandi maksimal 128 karakter.')
    expect(validateChangePassword('lama-1234', 'abcdefgh', 'abcdefgx')).toBe('Konfirmasi kata sandi tidak sama.')
  })
  it('refuses the old password as the new one', () => {
    expect(validateChangePassword('lama-1234', 'lama-1234', 'lama-1234')).toBe('Kata sandi baru harus berbeda dari kata sandi lama.')
  })
  it('accepts a new password', () => {
    expect(validateChangePassword('lama-1234', 'baru-1234', 'baru-1234')).toBeNull()
  })
})

describe('changePasswordErrorMessage', () => {
  it('names each answer of the server', () => {
    expect(changePasswordErrorMessage(400)).toBe('Kata sandi baru ditolak server. Pastikan 8-128 karakter dan berbeda dari kata sandi lama.')
    expect(changePasswordErrorMessage(409)).toBe('Sesi ini sudah berakhir. Keluar, masuk lagi, lalu ganti kata sandi.')
    expect(changePasswordErrorMessage(422)).toBe('Kata sandi lama salah.')
    expect(changePasswordErrorMessage(429)).toBe('Terlalu banyak percobaan. Tunggu 15 menit, lalu coba lagi.')
    expect(changePasswordErrorMessage(503)).toBe('Server sedang sibuk. Coba lagi sebentar.')
    expect(changePasswordErrorMessage(0)).toBe('Tidak ada jawaban dari server. Kata sandi mungkin sudah berganti: jika diminta masuk lagi, coba kata sandi baru.')
  })
  it('falls back for a server without the route and for anything else', () => {
    for (const status of [404, 500, undefined]) {
      expect(changePasswordErrorMessage(status)).toBe('Gagal mengganti kata sandi. Coba lagi.')
    }
  })
})

describe('changeOwnPassword through the client', () => {
  const input = { currentPassword: 'lama-1234', newPassword: 'baru-1234', refresh: 'R' }
  const answer = (status: number, body: unknown = {}) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const setup = (...responses: Response[]) => {
    const fetchMock = vi.fn()
    for (const r of responses) fetchMock.mockResolvedValueOnce(r)
    vi.stubGlobal('fetch', fetchMock)
    const onUnauthorized = vi.fn()
    const api = createClient({ baseUrl: 'http://x', getToken: () => 't', getRefresh: () => 'R', onUnauthorized, onTokens: () => {} })
    return { api, fetchMock, onUnauthorized }
  }
  afterEach(() => vi.unstubAllGlobals())

  it('takes a wrong old password as final: one request, no refresh, still signed in', async () => {
    const { api, fetchMock, onUnauthorized } = setup(answer(422, { error: 'current password is wrong' }))
    const err = await api.changeOwnPassword(input).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect((err as ApiError).status).toBe(422)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onUnauthorized).not.toHaveBeenCalled()
  })

  it('renews an expired access token and sends the same body again', async () => {
    const { api, fetchMock, onUnauthorized } = setup(answer(401), answer(200, { data: { access: 'a2', refresh: 'R2' } }), answer(204))
    await api.changeOwnPassword(input)
    const calls = fetchMock.mock.calls as [string, RequestInit][]
    expect(calls.map(([url]) => url)).toEqual([
      'http://x/api/v1/account/password', 'http://x/api/v1/auth/refresh', 'http://x/api/v1/account/password',
    ])
    expect(calls[2][1].body).toBe(calls[0][1].body)
    expect(onUnauthorized).not.toHaveBeenCalled()
  })
})
