import { useEffect, useRef } from 'react'

/** The desktop toggle can move between rows, or replace a now-hidden dialog opener after resize. */
export function useReportFilterFocus(dialogOpen: boolean, collapsed: boolean) {
  const root = useRef<HTMLDivElement>(null)
  const previous = useRef({ dialogOpen, collapsed })
  useEffect(() => {
    const changed = previous.current.dialogOpen || previous.current.collapsed !== collapsed
    previous.current = { dialogOpen, collapsed }
    if (changed && !dialogOpen && document.activeElement === document.body) {
      root.current?.querySelector<HTMLButtonElement>('button[aria-expanded]')?.focus()
    }
  }, [dialogOpen, collapsed])
  return root
}
