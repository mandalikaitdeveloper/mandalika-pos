import { useEffect, useMemo, useRef, useState } from 'react'
import { APP_ENV, titleFor } from './appEnv'
import { useAuth } from './auth'
import { useOutlet } from './outlet'
import { BRAND } from './lib/brand'
import { confirmLeave } from './lib/navGuard'
import { pageTitle } from './lib/pageTitle'
import { policyReports } from './lib/policyReports'
import { navigate } from './lib/router/navigate'
import { groupBySection, resolveLocation, tabForPath, visibleRoutes } from './lib/router/routes'
import { useRoute } from './lib/router/useRoute'
import { ChangePasswordModal } from './shell/ChangePasswordModal'
import { Header } from './shell/Header'
import { LoginScreen } from './shell/LoginScreen'
import { ResumeScreen } from './shell/ResumeScreen'
import { AccessDenied, LoadingFill, ScreenHost } from './shell/ScreenHost'
import { Sidebar } from './shell/Sidebar'
import { NavBadgeContext, useNavBadges } from './shell/navBadges'
import { useScrollRestore } from './shell/useScrollRestore'

export default function App() {
  const { user, ready, waiting, retry, logout } = useAuth()
  const { outletId, outletsReady } = useOutlet()
  const loc = useRoute()
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const [compact, setCompact] = useState(false)
  // Held here: inside the header or the sidebar the dialog would be clipped.
  const [passwordOpen, setPasswordOpen] = useState(false)
  const mainRef = useRef<HTMLElement>(null)

  const visible = useMemo(() => visibleRoutes(user), [user])
  const groups = useMemo(() => groupBySection(visible), [visible])
  const resolution = useMemo(() => resolveLocation(loc, visible), [loc, visible])
  const badgeOf = useNavBadges(visible, user, outletId)

  const shown = resolution.kind === 'screen' ? resolution.route : null
  const activeId = shown?.id ?? null

  useEffect(() => {
    if (!user) return
    const focusSearch = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k' || event.altKey || event.shiftKey) return
      if (document.querySelector('[aria-modal="true"]')) return
      event.preventDefault()
      if (window.matchMedia('(min-width: 1024px)').matches) setCompact(false)
      else setSidebarOpen(true)
      requestAnimationFrame(() => document.getElementById('menu-search')?.focus())
    }
    document.addEventListener('keydown', focusSearch)
    return () => document.removeEventListener('keydown', focusSearch)
  }, [user])

  // An empty or unknown hash opens the first menu item the user can see, replacing the entry (no dead Back step).
  useEffect(() => {
    if (user && resolution.kind === 'redirect') void navigate(resolution.to, { replace: true })
  }, [user, resolution])

  // The bar spans the column but stops at <main>'s scrollbar, so the track (arrows, thumb) stays clickable.
  useEffect(() => {
    const main = mainRef.current
    const column = main?.parentElement
    if (!main || !column) return
    const sync = () => column.style.setProperty('--bo-sb', `${main.offsetWidth - main.clientWidth}px`)
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(main)
    return () => ro.disconnect()
  }, [user])

  // A sign-out closes the dialog, so it does not open again after the next sign-in.
  useEffect(() => {
    if (!user) setPasswordOpen(false)
  }, [user])

  // Browser policy reports from before the sign-in, or that could not arrive, go out at sign-in and each session renewal.
  useEffect(() => {
    if (user) policyReports.flush()
  }, [user])

  // main is the scroll box: a new place starts at the top, Back/Forward restores where the entry was.
  useScrollRestore(mainRef)

  const title = pageTitle(shown, shown ? tabForPath(shown, loc.path, user) : undefined, BRAND.name)
  useEffect(() => {
    document.title = titleFor(APP_ENV, title)
  }, [title])

  if (waiting) return <ResumeScreen onRetry={retry} onLogout={logout} />
  if (!ready) return <div className="flex min-h-screen items-center justify-center bg-paper-0 text-ink-500">Memuat…</div>
  if (!user) return <LoginScreen />

  const logoutIfAllowed = async () => {
    if (await confirmLeave()) logout()
  }

  const openPassword = () => {
    setSidebarOpen(false)
    setPasswordOpen(true)
  }

  let body
  if (!outletsReady || resolution.kind === 'redirect') body = <LoadingFill />
  else if (shown) {
    body = <ScreenHost route={shown} />
  }
  else body = <AccessDenied />

  return (
    // No background here: the page ground is the body paper plus the fixed ambient layer (index.css, main.tsx).
    <div className="flex h-dvh overflow-clip">
      {/* First focusable element. A button, not a #link: the hash is the router's. */}
      <button
        type="button"
        onClick={() => mainRef.current?.focus()}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-xl focus:bg-brand-strong focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-on-brand focus:outline-none focus:ring-2 focus:ring-ink-900"
      >
        Lewati ke konten
      </button>
      <Sidebar
        groups={groups}
        onLogout={logoutIfAllowed}
        onChangePassword={openPassword}
        activeId={activeId}
        badgeOf={badgeOf}
        user={user}
        compact={compact}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
      />
      {/* Keep the sticky table headers immediately below the one blurred toolbar. */}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        <Header compact={compact} onToggle={() => setCompact(v => !v)} route={shown} user={user} onOpenMenu={() => setSidebarOpen(true)} onLogout={logoutIfAllowed} onChangePassword={openPassword} />
        <main
          id="konten"
          ref={mainRef}
          tabIndex={-1}
          className="relative h-full flex-1 scroll-pt-(--bo-topbar-h) overflow-y-auto pt-(--bo-topbar-h) focus:outline-none [scrollbar-gutter:stable]"
        >
          <NavBadgeContext.Provider value={badgeOf}>{body}</NavBadgeContext.Provider>
        </main>
      </div>
      {passwordOpen && <ChangePasswordModal user={user} onClose={() => setPasswordOpen(false)} />}
    </div>
  )
}
