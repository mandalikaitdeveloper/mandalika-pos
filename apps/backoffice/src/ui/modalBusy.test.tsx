import type { ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'

// No DOM here: the modal body runs on a minimal stand-in for React's hooks, and its handlers are called by hand.
const h = vi.hoisted(() => ({ escape: () => {}, asked: [] as boolean[], dirty: { current: false } }))
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  useId: () => 'id',
  useRef: (v: unknown) => (v === false ? h.dirty : { current: v }),
  useState: (v: unknown) => [v, (next: boolean) => h.asked.push(next)],
}))
vi.mock('./overlayStack', () => ({
  useOverlayLayer: (_: boolean, onEscape: () => void) => {
    h.escape = onEscape
    return 'layer'
  },
}))
vi.mock('./focus', () => ({ useFocusTrap: () => {} }))

import { Modal } from './Modal'

type El = ReactElement<{ children?: unknown; 'aria-label'?: string; onClick?: () => void; disabled?: boolean }>

function all(node: unknown, pred: (el: El) => boolean): El[] {
  if (Array.isArray(node)) return node.flatMap((n) => all(n, pred))
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [...(pred(el) ? [el] : []), ...all(el.props.children, pred)]
}

/** The backdrop and the x of an open modal, in that order. */
function open(props: { busy?: boolean; dirty: boolean }) {
  const onClose = vi.fn()
  h.asked = []
  h.dirty.current = props.dirty
  const outer = Modal({ open: true, onClose, title: 'Judul', busy: props.busy, children: null }) as ReactElement
  const tree = (outer.type as (p: unknown) => unknown)(outer.props)
  const [backdrop, x] = all(tree, (el) => el.type === 'button' && el.props['aria-label'] === 'Tutup')
  return { onClose, backdrop, x, escape: h.escape }
}

describe('a modal while its write is running', () => {
  it.each([false, true])('ignores the backdrop, x and Escape (unsaved input: %s)', (dirty) => {
    const m = open({ busy: true, dirty })
    m.backdrop.props.onClick!()
    m.x.props.onClick!()
    m.escape()
    expect(m.onClose).not.toHaveBeenCalled()
    expect(h.asked).toEqual([])
    expect(m.x.props.disabled).toBe(true)
  })

  it('closes as before when it is not busy', () => {
    const m = open({ dirty: false })
    m.backdrop.props.onClick!()
    m.x.props.onClick!()
    m.escape()
    expect(m.onClose).toHaveBeenCalledTimes(3)
    expect(m.x.props.disabled).toBeFalsy()
  })

  it('asks before it drops unsaved input when it is not busy', () => {
    const m = open({ dirty: true })
    m.x.props.onClick!()
    expect(m.onClose).not.toHaveBeenCalled()
    expect(h.asked).toEqual([true])
  })
})
