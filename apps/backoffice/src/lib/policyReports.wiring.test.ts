import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The live instance of policyReports.ts: what it sends, where to, and that the app starts and flushes it.
const h = vi.hoisted(() => ({
  request: vi.fn(async (_method: string, _path: string, _body: unknown) => undefined),
  authStore: { access: null as string | null },
}))
vi.mock('../api', () => ({ api: { request: h.request }, authStore: h.authStore }))

/** A fresh module for each test (it remembers what it has seen), with the installed listener. */
async function install() {
  vi.resetModules()
  const { installPolicyReports, policyReports } = await import('./policyReports')
  const addEventListener = vi.fn()
  installPolicyReports({ addEventListener })
  const [type, listener] = addEventListener.mock.calls[0]!
  expect(type).toBe('securitypolicyviolation')
  const violate = () =>
    listener({
      blockedURI: 'https://x.example/a.png',
      effectiveDirective: 'img-src',
      disposition: 'report',
      sourceFile: 'https://bo.example/assets/index.js',
      lineNumber: 1,
    })
  return { violate, policyReports }
}

const EXPECTED = [
  'POST',
  '/api/v1/error-logs',
  {
    items: [
      expect.objectContaining({
        message: 'Di luar aturan browser: img-src https://x.example',
        action: '#/pelanggan',
        payload: { disposition: 'report', sourceFile: '/assets/index.js', line: 1 },
      }),
    ],
  },
]

describe('the installed policy reports', () => {
  beforeEach(() => {
    h.request.mockClear()
    h.authStore.access = null
    vi.stubGlobal('location', { hash: '#/pelanggan?q=Budi', origin: 'https://bo.example' })
    return () => vi.unstubAllGlobals()
  })

  it('sends a violation to the error log, with the screen but none of its filters', async () => {
    h.authStore.access = 'token'
    const { violate } = await install()
    violate()
    expect(h.request.mock.calls).toEqual([EXPECTED])
    expect(JSON.stringify(h.request.mock.calls)).not.toContain('Budi')
  })

  it('holds it back until there is a sign-in', async () => {
    const { violate, policyReports } = await install()
    violate()
    expect(h.request).not.toHaveBeenCalled()
    h.authStore.access = 'token'
    policyReports.flush()
    expect(h.request.mock.calls).toEqual([EXPECTED])
  })
})

describe('the app starts and flushes the policy reports', () => {
  const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

  it('installs the listener at start', () => {
    expect(source('../main.tsx')).toMatch(/^installPolicyReports\(\)/m)
  })

  it('flushes at sign-in and at each session renewal', () => {
    expect(source('../App.tsx')).toMatch(
      /^\s*useEffect\(\(\) => \{\s*if \(user\) policyReports\.flush\(\)\s*\}, \[user\]\)/m,
    )
  })
})
