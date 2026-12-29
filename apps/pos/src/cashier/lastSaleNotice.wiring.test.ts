/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The notice must read and write the marker where it says it does: the screen has no DOM test harness.
const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
const screen = read('./CashierScreen.tsx')
const hook = read('./useLastSaleNotice.ts')

describe('last sale notice wiring', () => {
  it('marks a sale from the success view, never before it is queued', () => {
    expect(screen).toMatch(/useLastSaleNotice\(\{[^}]*shownOrderId: state\.isSuccessOpen \? state\.lastOrderId : null/)
    expect(screen.match(/lastSaleShownKey/g)).toBeNull()
    expect(hook).toMatch(/if \(outletId && shownOrderId\) getKV\(\)\.set\(lastSaleShownKey\(outletId\), shownOrderId\)/)
  })

  it('runs the start check with the stored marker and the real toast', () => {
    expect(hook).toContain('sayLastSale(getKV(), outletId, receipts(), showToast, Date.now())')
  })
})
