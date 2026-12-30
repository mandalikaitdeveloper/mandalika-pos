import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ErpOutboxList } from '@mandalika/api'

const m = vi.hoisted(() => ({ fetch: null as null | (() => Promise<unknown>), list: vi.fn() }))

vi.mock('../../hooks/usePolledQuery', () => ({
  usePolledQuery: (fetch: () => Promise<unknown>) => {
    m.fetch = fetch
    return { data: undefined, refetch: async () => {} }
  },
}))
vi.mock('../../api', () => ({ api: { listErpOutbox: m.list } }))

import { erpWaitingCounts, useErpWaiting } from './useErpWaiting'

const list = (over: Partial<ErpOutboxList> = {}): ErpOutboxList => ({
  items: [], meta: { total: 0, page: 1, limit: 1 },
  counts: { pending: 4, held: 2, sending: 1, delivered: 9, replayed: 0, dead: 3 },
  waiting: { overdue: true, keyRefused: false, lateCount: 2, relay: 'on' },
  ...over,
})

describe('erpWaitingCounts', () => {
  it('takes the late documents from the server, not from the waiting ones', () => {
    expect(erpWaitingCounts(list())).toEqual({ dead: 3, held: 2, late: 2, keyRefused: false })
  })
  it('counts every pending and sending document when the key is refused', () => {
    expect(erpWaitingCounts(list({ waiting: { overdue: false, keyRefused: true, lateCount: 0, relay: 'on' } })))
      .toEqual({ dead: 3, held: 2, late: 5, keyRefused: true })
  })
  it('reads an answer without the newer fields as nothing late', () => {
    expect(erpWaitingCounts(list({ waiting: { overdue: true, keyRefused: false, relay: 'on' } })).late).toBe(0)
    expect(erpWaitingCounts(list({ waiting: undefined }))).toEqual({ dead: 3, held: 2, late: 0, keyRefused: false })
    expect(erpWaitingCounts(list({ counts: undefined, waiting: undefined }))).toEqual({ dead: 0, held: 0, late: 0, keyRefused: false })
  })
})

describe('useErpWaiting', () => {
  it('asks for one row of the failed documents, which carries the counts of every status', async () => {
    m.list.mockResolvedValue(list())
    function Probe() {
      useErpWaiting(true)
      return null
    }
    renderToStaticMarkup(createElement(Probe))
    await expect(m.fetch!()).resolves.toEqual({ dead: 3, held: 2, late: 2, keyRefused: false })
    expect(m.list).toHaveBeenCalledWith({ status: 'dead', page: 1, limit: 1 })
  })
})
