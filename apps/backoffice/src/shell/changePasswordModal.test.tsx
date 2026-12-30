import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { User } from '@mandalika/api'
import { ChangePasswordModal } from './ChangePasswordModal'

vi.mock('../auth', () => ({ useAuth: () => ({ currentKey: () => null }) }))

const user = { id: 'u1', displayName: 'MV Admin', role: 'admin', permissions: [] } as unknown as User

describe('ChangePasswordModal', () => {
  const html = renderToStaticMarkup(<ChangePasswordModal user={user} onClose={() => {}} />)

  it('has the three labelled fields', () => {
    for (const label of ['Kata sandi lama', 'Kata sandi baru', 'Ulangi kata sandi baru']) {
      expect(html).toContain(`>${label}</label>`)
    }
    expect(html.match(/type="password"/g)).toHaveLength(3)
  })
  it('tells a password manager which field is which', () => {
    expect(html.match(/autoComplete="current-password"/gi)).toHaveLength(1)
    expect(html.match(/autoComplete="new-password"/gi)).toHaveLength(2)
  })
  it('says who it is for and what happens to the other sessions', () => {
    expect(html).toContain('Ganti Kata Sandi')
    expect(html).toContain('MV Admin')
    expect(html).toContain('Semua sesi lain akun ini akan berakhir; Anda tetap masuk di sini.')
    expect(html).toContain('Penjualan yang belum tersinkron tetap tersimpan di tablet')
  })
})
