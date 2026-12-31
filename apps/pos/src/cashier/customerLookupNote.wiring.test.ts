import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// The cashier screen is too large to render here: these pin how it feeds the picker and the profile sheet.
const src = readFileSync(new URL('./CashierScreen.tsx', import.meta.url), 'utf8')
const lookup = src.slice(src.indexOf('setLookupError(null)'), src.indexOf('[lookupRequest, offlineData.isOnline]'))

describe('customer lookup failure wiring', () => {
  it('notes a failure that has no message of its own, and clears the note with the next search', () => {
    expect(lookup.indexOf('setLookupFailed(false)')).toBeGreaterThanOrEqual(0)
    expect(lookup.indexOf('setLookupFailed(false)')).toBeLessThan(lookup.indexOf('await api.lookupCustomerByPhone'))
    expect(lookup.slice(lookup.indexOf('} catch'))).toContain('setLookupFailed(busy === null)')
    expect(src).toContain('lookupNote={lookupFailed ? LOOKUP_FAILED_NOTE : null}')
  })

  it('gives the profile sheet the connection and the retry', () => {
    const sheet = src.slice(src.indexOf('<CustomerProfileSheet'), src.indexOf('onClose={() => setProfileCustomer(null)}'))
    expect(sheet).toContain('online={offlineData.isOnline} onRetry={customerProfile.retry}')
    expect(sheet).toContain('refreshFailed={customerProfile.refreshFailed}')
    expect(sheet).toContain('refreshing={customerProfile.refreshing}')
  })
})
