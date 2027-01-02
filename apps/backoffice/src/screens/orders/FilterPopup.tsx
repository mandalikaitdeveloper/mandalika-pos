import { useLayoutEffect, useRef, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { SlideOver } from '../../ui/SlideOver'
import { useOverlayLayer } from '../../ui/overlayStack'

const compact = '(max-width: 599px)'
function subscribe(update: () => void) {
  const media = window.matchMedia(compact)
  media.addEventListener('change', update)
  return () => media.removeEventListener('change', update)
}

interface Props {
  anchor: RefObject<HTMLElement | null>
  title: string
  children: ReactNode
  footer: ReactNode
  onClose: (restoreFocus: boolean) => void
}

/** Keep the draft in the parent across resizes. Only the full-screen version is modal. */
export function FilterPopup({ anchor, title, children, footer, onClose }: Props) {
  const phone = useSyncExternalStore(subscribe, () => window.matchMedia(compact).matches, () => false)
  const popup = useRef<HTMLDivElement>(null)
  useOverlayLayer(!phone, () => onClose(true))

  useLayoutEffect(() => {
    const trigger = anchor.current
    const panel = popup.current
    if (!trigger || !panel) return

    function place() {
      if (!trigger || !panel) return
      const rect = trigger.getBoundingClientRect()
      const below = window.innerHeight - rect.bottom - 20
      const above = rect.top - 20
      const up = below < panel.scrollHeight && above > below
      const left = Math.max(12, Math.min(window.innerWidth - panel.offsetWidth - 12, rect.right - panel.offsetWidth))
      const point = Math.min(panel.offsetWidth - 20, Math.max(20, rect.left + rect.width / 2 - left))
      panel.style.setProperty('--point', point + 'px')
      panel.style.left = left + 'px'
      panel.style.maxHeight = Math.max(120, up ? above : below) + 'px'
      panel.style.top = up ? 'auto' : rect.bottom + 10 + 'px'
      panel.style.bottom = up ? window.innerHeight - rect.top + 10 + 'px' : 'auto'
      panel.classList.toggle('above', up)
    }

    place()
    panel.querySelector<HTMLElement>('select,input')?.focus({ preventScroll: true })
    const watch = new ResizeObserver(place)
    watch.observe(trigger)
    watch.observe(panel)
    if (trigger.parentElement) watch.observe(trigger.parentElement)
    window.addEventListener('resize', place)
    document.addEventListener('scroll', place, true)
    return () => {
      watch.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('scroll', place, true)
    }
  }, [anchor, phone])

  useLayoutEffect(() => {
    if (phone) return
    const away = ({ target }: Event) => {
      if (target instanceof Node && !popup.current?.contains(target) && !anchor.current?.contains(target)) onClose(false)
    }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('focusin', away, true)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      document.removeEventListener('focusin', away, true)
    }
  }, [anchor, onClose, phone])

  if (phone) return createPortal(
    <SlideOver open docked dirty={false} onClose={() => onClose(true)} title={title} footer={footer}>
      {children}
    </SlideOver>, document.body,
  )
  return (
    <div ref={popup} className="report-popover" role="dialog" aria-label={title}>
      <div className="popover-fields">{children}</div>
      {footer}
    </div>
  )
}
