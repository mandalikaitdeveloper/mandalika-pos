// Stand-ins for testing what a screen shows when a read fails. A test names each read by a word found in its
// fetcher (the API method) and mocks usePolledQuery with `polled` and ui/Button with `Button`.
import type { ButtonHTMLAttributes, ReactNode } from 'react'

export interface Read {
  data?: unknown
  error?: string | null
  loading?: boolean
}

const reads = new Map<string, Read>()
/** The names of the reads that were asked to load again, in order. */
export const refetched: string[] = []
const buttons: Array<{ label: unknown; onClick?: () => void }> = []

/** The answers for the next render; a read that is not named is still loading. */
export function answer(next: Record<string, Read>) {
  reads.clear()
  for (const [name, read] of Object.entries(next)) reads.set(name, read)
  refetched.length = 0
  buttons.length = 0
}

export function polled(fetcher: () => unknown) {
  const source = String(fetcher)
  const name = [...reads.keys()].sort((a, b) => b.length - a.length).find((key) => source.includes(key))
  const read = name ? reads.get(name) : undefined
  return {
    data: read?.data,
    error: read?.error ?? null,
    loading: read ? (read.loading ?? false) : true,
    refetch: async () => { refetched.push(name ?? source) },
  }
}

export function Button({ children, onClick, disabled }: ButtonHTMLAttributes<HTMLButtonElement> & { children?: ReactNode; loading?: boolean }) {
  buttons.push({ label: children, onClick: onClick as (() => void) | undefined })
  return <button type="button" disabled={disabled}>{children}</button>
}

/** Presses every "Coba lagi" of the last render and returns the reads that loaded again. */
export function retry(): string[] {
  refetched.length = 0
  for (const b of buttons) if (b.label === 'Coba lagi') b.onClick?.()
  return [...refetched]
}
