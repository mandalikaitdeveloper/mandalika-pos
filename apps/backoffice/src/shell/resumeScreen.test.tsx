import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ResumeScreen } from './ResumeScreen'

// There is no DOM here: the buttons hand over their click handlers while they are rendered.
const clicks = vi.hoisted(() => new Map<unknown, () => unknown>())
vi.mock('../ui/Button', () => ({
  Button: ({ children, onClick }: { children: ReactNode; onClick: () => unknown }) => {
    clicks.set(children, onClick)
    return <button>{children}</button>
  },
}))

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
  it('connects each button to its own action', async () => {
    const onRetry = vi.fn(async () => {})
    const onLogout = vi.fn()
    renderToStaticMarkup(<ResumeScreen onRetry={onRetry} onLogout={onLogout} />)
    await clicks.get('Coba lagi')!()
    expect([onRetry.mock.calls.length, onLogout.mock.calls.length]).toEqual([1, 0])
    clicks.get('Keluar')!()
    expect([onRetry.mock.calls.length, onLogout.mock.calls.length]).toEqual([1, 1])
  })
})
