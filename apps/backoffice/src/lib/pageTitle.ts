import type { RouteDef, RouteTab } from './router/routes'

/** The browser tab's name: the tab on show, its screen, then the brand, so that two open tabs can be told apart. */
export function pageTitle(route: RouteDef | null, tab: RouteTab | undefined, brand: string): string {
  const names = route ? [tab && tab.label !== route.label ? tab.label : '', route.label] : []
  return [...names, `${brand} Backoffice`].filter(Boolean).join(' · ')
}
