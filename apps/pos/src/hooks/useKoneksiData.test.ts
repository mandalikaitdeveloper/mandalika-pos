import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SyncContext } from '../cashier/SyncProvider'
import { useKoneksiData } from './useKoneksiData'

describe('useKoneksiData', () => {
  it('names the queued sales with the configured payment names', () => {
    const engine = {
      heldItems: () => [],
      localReceipts: () => [{ state: 'queued', idempotencyKey: 'k', orderNumber: 'BSD-AA0001', paymentMethod: 'bca', quotedTotal: 1000, capturedAt: '2026-10-20T03:00:00.000Z' }],
      getSnapshot: () => ({ appSettings: { paymentMethods: [{ id: 'bca', label: 'BCA' }] } }),
      lastPulledAt: () => null,
    }
    function Probe() {
      return createElement('p', null, useKoneksiData(true, 1).queued.map((q) => q.methodLabel).join())
    }
    const html = renderToStaticMarkup(createElement(SyncContext, { value: engine as never }, createElement(Probe)))
    expect(html).toBe('<p>BCA</p>')
  })
})
