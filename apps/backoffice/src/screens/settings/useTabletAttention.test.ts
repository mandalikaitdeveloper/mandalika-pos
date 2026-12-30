import { describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ deps: [] as unknown[][] }))

vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: (_f: unknown, deps: unknown[]) => {
    m.deps.push(deps)
    return { data: undefined }
  },
}))
vi.mock('../../api', () => ({ api: {} }))

import { useTabletAttention } from './useTabletAttention'

describe('useTabletAttention', () => {
  it('asks again when the header outlet changes, not only at the next poll', () => {
    useTabletAttention(true, 'o1')
    useTabletAttention(true, 'o2')
    expect(m.deps).toEqual([[true, 'o1'], [true, 'o2']])
  })
})
