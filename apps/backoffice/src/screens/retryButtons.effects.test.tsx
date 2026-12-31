import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'

// No DOM here: each screen's state and effects run on a small stand-in for React's hooks.
const h = vi.hoisted(() => {
  const state = { calls: [] as string[], fail: true, category: '' }
  const read = (name: string, data: unknown) => () => {
    state.calls.push(name)
    return state.fail ? Promise.reject(new Error('gangguan')) : Promise.resolve(data)
  }
  return Object.assign(state, { read })
})
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  ...(await import('../testing/hookHarness')).hooks,
}))
vi.mock('../api', () => ({
  api: {
    getVoidPreview: h.read('getVoidPreview', { eligible: true, lines: [] }),
    getDupCandidate: h.read('getDupCandidate', null),
    listIngredientCategories: h.read('listIngredientCategories', []),
  },
}))
vi.mock('../auth', () => ({ useAuth: () => ({ user: { role: 'admin' } }) }))
vi.mock('../hooks/usePolledQuery', () => ({ usePolledQuery: () => ({ data: undefined, error: null, loading: true, refetch: async () => {} }) }))
vi.mock('../lib/router/useListState', () => ({
  useListState: () => [{ q: '', kategori: h.category, hal: 1, per: 25 }, () => {}],
}))
vi.mock('../ui/Toast', () => ({ useToast: () => () => {} }))

import { Button } from '../ui/Button'
import { MessageStrip } from '../ui/MessageStrip'
import { mount } from '../testing/hookHarness'
import MergeReview from './customers/MergeReview'
import DaftarTab from './ingredients/DaftarTab'
import { FilterBar } from '../ui/FilterBar'
import { VoidOrderForm } from './orders/VoidOrderForm'

type El = ReactElement<{ children?: unknown; onClick?: () => void }>
const all = (node: unknown, type: unknown): El[] => {
  if (Array.isArray(node)) return node.flatMap((n) => all(n, type))
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const el = node as El
  return [...(el.type === type ? [el] : []), ...all(el.props.children, type)]
}
const text = (node: unknown): string => {
  if (Array.isArray(node)) return node.map(text).join('')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return node && typeof node === 'object' && 'props' in node ? text((node as El).props.children) : ''
}
const settled = () => new Promise((done) => setTimeout(done))

/** Opens a screen with its read failing, then presses the strip's "Coba lagi" with the server back. */
async function failThenRetry(screen: () => unknown) {
  const render = mount(screen)
  render()
  await settled()
  const strips = () => all(render(), MessageStrip)
  const shown = strips().map(text)
  h.fail = false
  h.calls = []
  const [button] = all(strips(), Button).filter((b) => b.props.children === 'Coba lagi')
  button.props.onClick!()
  await settled()
  return { shown, calls: h.calls, after: strips().map(text) }
}

beforeEach(() => {
  h.calls = []
  h.fail = true
})

describe('a read that happens once, when the screen opens', () => {
  it.each([
    ['the void preview', () => VoidOrderForm({ order: { id: 'o1', status: 'completed', items: [], total: 0, createdAt: '2026-12-01T00:00:00Z' } as never, guard: {} as never, onBack: () => {}, onDone: () => {} }), 'getVoidPreview', 'Pratinjau pembatalan gagal dimuat. gangguan'],
    ['the duplicate under review', () => MergeReview({ candidateId: 'd1', onBack: () => {} }), 'getDupCandidate', 'Data duplikat gagal dimuat. gangguan'],
    ['the ingredient categories', () => DaftarTab(), 'listIngredientCategories', 'Daftar kategori gagal dimuat: gangguan'],
  ])('can be tried again: %s', async (_, screen, call, message) => {
    const result = await failThenRetry(screen)
    expect(result.shown).toEqual([expect.stringContaining(message)])
    expect(result.calls).toEqual([call])
    expect(result.after).toEqual([])
  })
})

describe('the category filter of the ingredient list without its categories', () => {
  it('does not read as all categories while one is in the address', async () => {
    h.category = '00000000-0000-4000-8000-00000000000a'
    const render = mount(() => DaftarTab())
    render()
    await settled()
    const options = all(render(), FilterBar.Select)[0].props as unknown as { options: { value: string; label: string }[] }
    expect(options.options).toContainEqual({ value: h.category, label: 'Kategori terpilih' })
    h.category = ''
  })
})
