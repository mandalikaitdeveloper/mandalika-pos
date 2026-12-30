import {
  createContext,
  use,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { User } from '@mandalika/api'
import { api, authStore } from './api'
import { productCatalogue } from './lib/productCatalogue'
import { localDay } from './lib/businessDay'
import { createSession, type SessionPhase } from './lib/session'

interface AuthState {
  user: User | null
  ready: boolean
  /** A stored session that the server has not judged yet: no network, or the server cannot answer. */
  waiting: boolean
  retry: () => Promise<void>
  /** This tab's refresh token, as renewed by any tab of this user. */
  currentKey: () => string | null
  login: (email: string, password: string) => Promise<void>
  logout: () => void
}

const AuthCtx = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [phase, setPhase] = useState<SessionPhase>('loading')
  // The rules of the session (shared between tabs, day-bound) live in lib/session.
  const [session] = useState(() =>
    createSession({
      store: authStore,
      api,
      storage: localStorage,
      today: () => localDay(),
      setUser,
      setPhase,
      clearCaches: () => productCatalogue.clear(),
    }),
  )

  useEffect(() => {
    const stop = session.start()
    // A tab that stays open across midnight, or slept through a sign-out, checks when it is looked at again.
    window.addEventListener('focus', session.check)
    document.addEventListener('visibilitychange', session.check)
    window.addEventListener('pageshow', session.check)
    window.addEventListener('storage', session.onStorage)
    window.addEventListener('online', session.onOnline)
    return () => {
      window.removeEventListener('focus', session.check)
      document.removeEventListener('visibilitychange', session.check)
      window.removeEventListener('pageshow', session.check)
      window.removeEventListener('storage', session.onStorage)
      window.removeEventListener('online', session.onOnline)
      stop()
    }
  }, [session])

  const value = useMemo<AuthState>(
    () => ({
      user,
      ready: phase === 'ready',
      waiting: phase === 'waiting',
      retry: session.resume,
      currentKey: session.currentKey,
      login: session.login,
      logout: session.logout,
    }),
    [user, phase, session],
  )
  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>
}

export function useAuth(): AuthState {
  const ctx = use(AuthCtx)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
