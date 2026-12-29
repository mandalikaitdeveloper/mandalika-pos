/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The payment names and the app version reach the places that show them. The screen has no DOM test harness.
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
const screen = read('./CashierScreen.tsx')
/** The text from `start` to the next `end`, so that each pin looks at its own block only. */
const block = (start: string, end: string) => {
  const from = screen.indexOf(start)
  expect(from, start).toBeGreaterThan(-1)
  return screen.slice(from, screen.indexOf(end, from))
}

describe('payment names', () => {
  it('are on the printed receipt and on the reprint from the history', () => {
    expect(screen).toContain('paymentLabel: methodLabel(plan.paymentMethod),')
    expect(screen).toContain('paymentLabel: methodLabel(o.paymentMethod),')
  })

  it('reach the success view and the customer profile', () => {
    expect(block('<ReceiptPreview', '/>')).toContain('methods={settings.paymentMethods}')
    expect(block('<CustomerProfileSheet', '/>')).toContain('paymentMethods={settings.paymentMethods}')
  })
})

describe('menu', () => {
  it('shows the app version', () => {
    expect(block('<MenuDrawer', 'onHeldOrders=')).toContain('appVersion={appVersionLine(currentAppVersion())}')
  })
})

describe('receipt list', () => {
  it('tells an empty tablet apart from a search without a hit', () => {
    expect(read('./LocalReceiptsPanel.tsx')).toContain('{emptyReceiptsText(receipts.length, search)}')
  })
})
