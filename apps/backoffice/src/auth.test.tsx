import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider } from './auth'
import { productCatalogue } from './lib/productCatalogue'
import type { SessionDeps } from './lib/session'

const given = vi.hoisted(() => ({ deps: null as unknown }))
vi.mock('./lib/session', () => ({
  createSession: (deps: unknown) => {
    given.deps = deps
    return {}
  },
}))

describe('AuthProvider', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('gives the session the product list as the cache to drop', () => {
    vi.stubGlobal('localStorage', {})
    const clear = vi.spyOn(productCatalogue, 'clear')
    renderToStaticMarkup(<AuthProvider>x</AuthProvider>)
    ;(given.deps as SessionDeps).clearCaches()
    expect(clear).toHaveBeenCalledTimes(1)
  })
})
