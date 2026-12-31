import { useCallback, useEffect, useState } from 'react'
import { ApiError, type components } from '@mandalika/api'
import { api } from '../api'

export type CustomerProfile = components['schemas']['CustomerProfile']
export type ProfileStatus = 'loading' | 'ready' | 'unavailable'

const isProfile = (v: unknown): v is CustomerProfile =>
  typeof v === 'object' && v !== null && typeof (v as CustomerProfile).customer === 'object' && (v as CustomerProfile).customer !== null && Array.isArray((v as CustomerProfile).lastOrders)

/** The server no longer shows this customer to this account: a loaded profile is dropped too. */
const isGone = (e: unknown) => e instanceof ApiError && (e.status === 403 || e.status === 404)

/** B3: the server profile of the customer whose sheet is open. Online only; a 404 (backend not deployed yet),
 *  a 429 or any failure is "unavailable" and the sheet shows this tablet's receipts instead. A profile already
 *  loaded stays when asking again fails. */
export function useCustomerProfile(customer: { id: string; phone: string } | null, online: boolean): { status: ProfileStatus; profile: CustomerProfile | null; retry: () => void } {
  const [state, setState] = useState<{ id: string; status: ProfileStatus; profile: CustomerProfile | null } | null>(null)
  const customerId = customer?.id ?? null
  const phone = customer?.phone ?? ''
  const wanted = customerId !== null && online
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt((n) => n + 1), [])

  useEffect(() => {
    if (!wanted) return
    let ignore = false
    api
      .customerProfile(customerId, phone)
      .then((profile) => {
        if (ignore) return
        // A proxy or an old backend can answer 200 with something else: only a real profile counts.
        setState(isProfile(profile) ? { id: customerId, status: 'ready', profile } : { id: customerId, status: 'unavailable', profile: null })
      })
      .catch((e: unknown) => {
        if (ignore) return
        setState((s) => (!isGone(e) && s?.id === customerId && s.status === 'ready' ? s : { id: customerId, status: 'unavailable', profile: null }))
      })
    return () => {
      ignore = true
      // A failure is not kept for the next request: that one shows "loading".
      setState((s) => (s?.status === 'unavailable' ? null : s))
    }
  }, [wanted, customerId, phone, attempt])

  if (customerId === null) return { status: 'unavailable', profile: null, retry }
  if (!online) return { status: 'unavailable', profile: null, retry }
  if (state === null || state.id !== customerId) return { status: 'loading', profile: null, retry }
  return { status: state.status, profile: state.profile, retry }
}
