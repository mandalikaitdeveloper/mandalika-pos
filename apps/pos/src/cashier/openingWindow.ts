import { useEffect, useRef } from 'react'
import type { components } from '@mandalika/api'
import { layerDepth } from '../components/ui/sheetLayers'
import { openedElsewhereMessage } from '../hooks/shiftView'
import type { ShiftState } from '../hooks/useShift'

type Shift = components['schemas']['Shift']

// The opening window that appears by itself (app_settings.autoOpenShift): when it may show, and what is said when
// another tablet opened the shift first.

export interface OpeningWindowInput {
  /** The automatic opening asked for the window and it has not been shown yet. */
  asked: boolean
  hasShift: boolean
  canOpen: boolean
  /** Windows and panels open right now. */
  layers: number
  /** A reward or bundle picker, which is not one of those layers. */
  pickerOpen: boolean
}

/** It never covers another window or a payment: it waits. A shift that shows up meanwhile ends the question. */
export function openingWindowStep(i: OpeningWindowInput): 'show' | 'wait' | 'drop' {
  if (!i.asked) return 'wait'
  if (i.hasShift) return 'drop'
  return i.canOpen && i.layers === 0 && !i.pickerOpen ? 'show' : 'wait'
}

/** How often a waiting question looks for a free screen: panels close without telling this screen. */
const LOOK_EVERY_MS = 300

export function useOpeningWindow({ shift, pickerOpen, show, showToast }: {
  shift: Pick<ShiftState, 'openAsked' | 'takeOpenAsked' | 'currentShift' | 'canOpenShift' | 'openedElsewhere' | 'clearOpenedElsewhere'>
  pickerOpen: boolean
  show: () => void
  showToast: (message: string) => void
}) {
  /** Android Back closes the window (returns true when it did). */
  const backRef = useRef<(() => boolean) | null>(null)
  const latest = useRef({ shift, pickerOpen, show, showToast })
  useEffect(() => {
    latest.current = { shift, pickerOpen, show, showToast }
  })
  const onOpenedElsewhere = (other: Shift) => latest.current.showToast(openedElsewhereMessage(other))

  useEffect(() => {
    if (!shift.openAsked) return
    const timer = setInterval(() => {
      const { shift: now, pickerOpen: picking, show: open } = latest.current
      const step = openingWindowStep({
        asked: now.openAsked, hasShift: now.currentShift !== null, canOpen: now.canOpenShift, layers: layerDepth(), pickerOpen: picking,
      })
      if (step === 'wait') return
      clearInterval(timer)
      now.takeOpenAsked()
      if (step === 'show') open()
    }, LOOK_EVERY_MS)
    return () => clearInterval(timer)
  }, [shift.openAsked])

  // An opening that found another tablet's shift says so, from the window and from the recap card alike.
  useEffect(() => {
    const other = latest.current.shift.openedElsewhere
    if (!other) return
    latest.current.showToast(openedElsewhereMessage(other))
    latest.current.shift.clearOpenedElsewhere()
  }, [shift.openedElsewhere])

  return { backRef, onOpenedElsewhere }
}
