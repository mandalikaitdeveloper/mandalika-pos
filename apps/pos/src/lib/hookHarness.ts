/**
 * Test support: runs one component or hook without a DOM, so effects, state changes and button handlers can be driven.
 * A test replaces React's hooks with `hooks` (vi.mock('react', …)) and calls `mount(fn)`.
 */
import type { ReactNode } from 'react'

interface Memo { deps?: readonly unknown[]; value?: unknown; cleanup?: void | (() => void) }

let slots: unknown[] = []
let cursor = 0
let dirty = false
let queued: (() => void)[] = []

const changed = (prev: Memo | undefined, deps?: readonly unknown[]): boolean =>
  !prev?.deps || !deps || deps.some((d, i) => !Object.is(d, prev.deps![i]))

function useState<T>(initial: T | (() => T)) {
  const at = cursor++
  if (!(at in slots)) slots[at] = typeof initial === 'function' ? (initial as () => T)() : initial
  const set = (next: T | ((prev: T) => T)) => {
    const value = typeof next === 'function' ? (next as (prev: T) => T)(slots[at] as T) : next
    if (Object.is(value, slots[at])) return
    slots[at] = value
    dirty = true
  }
  return [slots[at] as T, set] as const
}

function useRef<T>(initial: T) {
  const at = cursor++
  if (!(at in slots)) slots[at] = { current: initial }
  return slots[at] as { current: T }
}

function useMemo<T>(make: () => T, deps?: readonly unknown[]): T {
  const at = cursor++
  const prev = slots[at] as Memo | undefined
  if (changed(prev, deps)) slots[at] = { deps, value: make() }
  return (slots[at] as Memo).value as T
}

// A second name, so a callback is kept the same way as a memo.
const keep = useMemo
const useCallback = <T>(fn: T, deps?: readonly unknown[]): T => keep(() => fn, deps)

function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
  const at = cursor++
  const prev = slots[at] as Memo | undefined
  if (!changed(prev, deps)) return
  const next: Memo = { deps }
  slots[at] = next
  queued.push(() => { prev?.cleanup?.(); next.cleanup = effect() })
}

export const hooks = { useState, useRef, useMemo, useCallback, useEffect }

/** Renders `fn`, runs its effects, and renders again until the state is settled. `render` picks up later changes. */
export function mount<T>(fn: () => T) {
  slots = []
  queued = []
  const render = (): T => {
    for (let round = 0; round < 25; round++) {
      cursor = 0
      dirty = false
      const out = fn()
      const effects = queued
      queued = []
      effects.forEach((run) => run())
      if (!dirty) return out
    }
    throw new Error('the render never settles')
  }
  render()
  return render
}

type Props = Record<string, unknown> & { children?: ReactNode; message?: string; action?: { label: string; onClick: () => void } }
export interface Found { type: unknown; props: Props }

/** Every element of a tree. Nothing is rendered: only what the component itself returned is seen. */
export function elements(node: unknown, out: Found[] = []): Found[] {
  if (Array.isArray(node)) node.forEach((n) => elements(n, out))
  else if (node && typeof node === 'object' && 'props' in node) {
    const el = node as unknown as Found
    out.push(el)
    elements(el.props.children, out)
  }
  return out
}

/** The text of a tree, including a banner's message and action label. */
export function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (!node || typeof node !== 'object' || !('props' in node)) return ''
  const { message, action, children } = (node as unknown as Found).props
  return [message ?? '', textOf(children), action?.label ?? ''].join(' ')
}

/** Presses the banner action or button with this label. */
export function press(tree: unknown, label: string): void {
  for (const { props } of elements(tree)) {
    if (props.action?.label === label) return props.action.onClick()
    if (typeof props.onClick === 'function' && textOf(props.children).trim() === label) return (props.onClick as () => void)()
  }
  throw new Error(`no button "${label}"`)
}
