import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { pastedCashInput } from '../cashier/cashInput'

// Source checks, as in offlineCap.gates.test.ts: the screens are too heavy to mount in unit tests.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

describe('cash in/out needs an open shift', () => {
  const settings = read('../screens/SettingsScreen.tsx')
  const start = settings.indexOf('const handleSaveCashFlow')
  const beforeSaving = settings.slice(start, settings.indexOf("engine.enqueue('cash_flow'", start))

  it('refuses before anything is queued', () => {
    expect(start).toBeGreaterThan(-1)
    expect(beforeSaving).toContain('cashEntryRefusal(')
    expect(beforeSaving).toMatch(/if \(refusal\) \{\s*setCashFlowMsg\(refusal\)\s*return\s*\}/)
  })

  it('counts a shift whose opening is still queued (its id is empty) as open', () => {
    expect(beforeSaving).toContain('hasShift: currentShift !== null,')
  })

  it('the menu entry asks for a shift first, and says why when the dialog cannot appear', () => {
    const cashier = read('../cashier/CashierScreen.tsx')
    expect(cashier).toMatch(/onCashFlow=\{\(\) => \{ if \(!ensureShift\(\)\) \{ showToast\(CASH_NO_SHIFT\); return \} openSettings\('cashflow'\) \}\}/)
  })
})

describe('the cash amount is read like every other money field', () => {
  const settings = read('../screens/SettingsScreen.tsx')

  it('has no number field, which reads "5.000" as 5', () => {
    expect(settings).not.toContain('parseFloat')
    expect(settings).not.toContain('type="number"')
    expect(settings).toMatch(/<CashAmountInput[\s\S]*?aria-label="Jumlah kas \(Rp\)"/)
  })

  it('takes a pasted "5.000" as 5000', () => expect(pastedCashInput('', '5.000')).toBe('5000'))
})
