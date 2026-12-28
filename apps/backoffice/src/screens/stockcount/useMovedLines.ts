import { useRef, useState } from 'react'
import type { MovedEntries, MovedEntry } from './movedLines'

/**
 * The moved-line questions of typed counts, by "count|line", and the lines whose number was thrown away for a
 * new count. The ref mirrors the questions so a save that runs later reads the latest answer.
 */
export function useMovedLines() {
  const [entries, setEntries] = useState<MovedEntries>({})
  const ref = useRef<MovedEntries>({})
  const [recounts, setRecounts] = useState<Record<string, true>>({})

  const publish = (next: MovedEntries) => {
    ref.current = next
    setEntries(next)
  }
  const without = <T,>(rows: Record<string, T>, gone: (key: string) => boolean): Record<string, T> =>
    Object.fromEntries(Object.entries(rows).filter(([k]) => !gone(k)))

  return {
    entries,
    ref,
    recounts,
    set: (key: string, entry: MovedEntry) => publish({ ...ref.current, [key]: entry }),
    /** Forget the question of one line; recount marks it as to be counted again. */
    drop: (key: string, recount = false) => {
      if (key in ref.current) publish(without(ref.current, (k) => k === key))
      setRecounts((r) => (recount ? { ...r, [key]: true } : without(r, (k) => k === key)))
    },
    dropCount: (countId: string) => {
      const ofCount = (k: string) => k.startsWith(`${countId}|`)
      publish(without(ref.current, ofCount))
      setRecounts((r) => without(r, ofCount))
    },
  }
}
