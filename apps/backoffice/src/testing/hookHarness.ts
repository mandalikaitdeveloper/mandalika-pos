// A small stand-in for React's state and effect hooks, so that what a component does between two renders can be
// tested without a DOM. A test mocks 'react' with `hooks` and renders through `mount`.

interface Slot {
  value?: unknown
  deps?: readonly unknown[]
  cleanup?: unknown
}

let slots: Slot[] = []
let cursor = 0
let effects: Array<() => void> = []
let isDirty = false

const changed = (a?: readonly unknown[], b?: readonly unknown[]) =>
  !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]))

const slot = (init: () => Slot): Slot => (slots[cursor++] ??= init())

const memo = <T>(make: () => T, deps?: readonly unknown[]): T => {
  const s = slot(() => ({}))
  if (changed(s.deps, deps)) {
    s.value = make()
    s.deps = deps
  }
  return s.value as T
}

export const hooks = {
  useState: (init: unknown) => {
    const s = slot(() => ({ value: typeof init === 'function' ? (init as () => unknown)() : init }))
    const set = (next: unknown) => {
      const value = typeof next === 'function' ? (next as (v: unknown) => unknown)(s.value) : next
      if (Object.is(value, s.value)) return
      s.value = value
      isDirty = true
    }
    return [s.value, set]
  },
  useReducer: (reducer: (state: unknown, action: unknown) => unknown, init: unknown) => {
    const s = slot(() => ({ value: init }))
    const dispatch = (action: unknown) => {
      const value = reducer(s.value, action)
      if (Object.is(value, s.value)) return
      s.value = value
      isDirty = true
    }
    return [s.value, dispatch]
  },
  useRef: (init: unknown) => slot(() => ({ value: { current: init } })).value,
  useMemo: memo,
  useCallback: <T>(fn: T, deps?: readonly unknown[]) => memo(() => fn, deps),
  useEffect: (effect: () => unknown, deps?: readonly unknown[]) => {
    const s = slot(() => ({}))
    if (!changed(s.deps, deps)) return
    effects.push(() => {
      if (typeof s.cleanup === 'function') s.cleanup()
      s.deps = deps
      s.cleanup = effect()
    })
  },
}

/** A fresh component: each call of the returned function renders it until its state holds still. */
export function mount<T>(component: () => T): () => T {
  slots = []
  const render = (): T => {
    for (let i = 0; i < 20; i++) {
      cursor = 0
      effects = []
      isDirty = false
      const out = component()
      if (isDirty) continue
      effects.forEach((run) => run())
      if (!isDirty) return out
    }
    throw new Error('the component never settled')
  }
  return render
}

interface Node {
  type: unknown
  props: Record<string, unknown>
}

/** The first element of this type in what a component returned (children and element props are searched). */
export function find(tree: unknown, type: unknown): Node | undefined {
  if (Array.isArray(tree)) return tree.map((t) => find(t, type)).find(Boolean)
  if (!tree || typeof tree !== 'object' || !('props' in tree)) return undefined
  const node = tree as Node
  return node.type === type ? node : find(Object.values(node.props), type)
}
