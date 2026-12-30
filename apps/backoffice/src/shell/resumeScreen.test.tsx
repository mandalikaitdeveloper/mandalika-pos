import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ResumeScreen } from './ResumeScreen'

describe('ResumeScreen', () => {
  const html = renderToStaticMarkup(<ResumeScreen onRetry={async () => {}} onLogout={() => {}} />)

  it('says that the session is still there and is tried again', () => {
    expect(html).toMatch(/<h1[^>]*>Belum tersambung ke server<\/h1>/)
    expect(html).toContain('Sesi Anda masih tersimpan. Halaman ini mencoba lagi otomatis.')
    expect(html).toContain('role="status"')
  })
  it('offers a retry and a sign-out', () => {
    expect(html).toContain('Coba lagi')
    expect(html).toContain('Keluar')
  })
})
