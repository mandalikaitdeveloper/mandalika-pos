/// <reference types="node" />
import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Every refused write passes its cause, so a full storage is named wherever it happens. The screens have no DOM test harness.
const root = new URL('../', import.meta.url)
const calls = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .map((f) => f.replaceAll('\\', '/'))
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== 'lib/durableSubmit.ts')
  .flatMap((f) => [...readFileSync(new URL(f, root), 'utf8').matchAll(/notSavedMessage\(([^()]*)\)/g)].map((m) => `${f}: ${m[1]}`))

describe('notSavedMessage callers', () => {
  it('pass the error of the refused write', () => {
    expect(calls.sort()).toEqual([
      "cashier/CashierScreen.tsx: 'Pelanggan', outcome.error",
      "cashier/CashierScreen.tsx: 'Refund', outcome.error",
      "cashier/CashierScreen.tsx: 'Transaksi', outcome.error",
      "cashier/receive/ReceiveApprovalModal.tsx: 'Penerimaan', outcome.error",
      "cashier/void/useVoidFlow.ts: 'Pembatalan', outcome.error",
      "hooks/useShift.ts: 'Buka shift', outcome.error",
      "hooks/useShift.ts: 'Tutup shift', outcome.error",
      "screens/SettingsScreen.tsx: 'Kas masuk/keluar', outcome.error",
    ])
  })
})
