import { useEffect, type MouseEvent, type RefObject } from 'react'

// Set by the report and chooser links: the page that opens next moves focus to its title
// (a first page load or a reload does not).
let pending = false
export const focusOnReportClick = (event: MouseEvent<HTMLAnchorElement>): void => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  pending = true
}

/** On mount, when the move came from a report link, focus the page title inside `root`. */
export function useFocusTitle(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!pending) return
    pending = false
    const h = root.current?.querySelector('h1')
    if (!h) return
    h.setAttribute('tabindex', '-1')
    h.focus()
  }, [root])
}
