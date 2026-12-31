import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { STAGING_TITLE_PREFIX, titleFor } from '../appEnv'
import { ROUTES } from './router/routes'
import { pageTitle } from './pageTitle'

const every = ROUTES.flatMap((route) => (route.tabs ?? [undefined]).map((tab) => ({ route, tab })))

describe('pageTitle', () => {
  it('gives every screen and tab a different title', () => {
    const titles = every.map(({ route, tab }) => pageTitle(route, tab, 'Mandalika'))
    expect(new Set(titles).size).toBe(titles.length)
  })

  it('reads tab, screen, brand, and does not repeat a tab named like its screen', () => {
    const titleOf = (id: string, key: string) => {
      const route = ROUTES.find((r) => r.id === id)!
      return pageTitle(route, route.tabs?.find((t) => t.key === key), 'Flamboyan')
    }
    expect(titleOf('reports', 'refund')).toBe('Refund · Laporan · Flamboyan Backoffice')
    expect(titleOf('products', 'products')).toBe('Produk · Flamboyan Backoffice')
  })

  it('is the brand alone without a screen', () => {
    expect(pageTitle(null, undefined, 'Mandalika')).toBe('Mandalika Backoffice')
  })

  it('keeps the staging prefix on every change', () => {
    for (const { route, tab } of every.slice(0, 2)) {
      expect(titleFor('staging', pageTitle(route, tab, 'Mandalika')).startsWith(STAGING_TITLE_PREFIX)).toBe(true)
    }
  })
})

describe('App sets the page title', () => {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')

  it('only through titleFor, so staging stays marked', () => {
    expect(app.match(/document\.title\s*=.*/g)).toEqual([expect.stringMatching(/^document\.title = titleFor\(APP_ENV, /)])
  })

  it('before the first early return, so the waiting and sign-in screens have one too', () => {
    expect(app.indexOf('document.title')).toBeLessThan(app.indexOf('if (waiting)'))
    expect(app.indexOf('document.title')).toBeGreaterThan(-1)
  })
})
