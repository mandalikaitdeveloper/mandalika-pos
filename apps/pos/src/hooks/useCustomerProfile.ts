import { useCallback, useEffect, useState } from 'react'
import { ApiError, type components } from '@mandalika/api'
import { api } from '../api'

export type CustomerProfile = components['schemas']['CustomerProfile']
/** 'notFound': the server answered that it has no such customer, so asking again would not help. */
export type ProfileStatus = 'loading' | 'ready' | 'unavailable' | 'notFound'

const isProfile = (v: unknown): v is CustomerProfile =>
  typeof v === 'object' && v !== null && typeof (v as CustomerProfile).customer === 'object' && (v as CustomerProfile).customer !== null && Array.isArray((v as CustomerProfile).lastOrders)

/** The server no longer shows this customer to this account: a loaded profile is dropped too. */
const isGone = (e: unknown) => e instanceof ApiError && (e.status === 403 || e.status === 404)

interface Answer { id: string; status: ProfileStatus; profile: CustomerProfile | null; refreshFailed?: boolean; refreshing?: boolean }

/** B3: the server profile of the customer whose sheet is open. Online only; a 404 is "notFound", a 429 or any other
 *  failure "unavailable", and the sheet shows this tablet's receipts instead. While the sheet stays open, a profile
 *  already loaded stays when asking again fails, marked `refreshFailed`; `refreshing` while a retry of it is out. */
export function useCustomerProfile(customer: { id: string; phone: string } | null, online: boolean): { status: ProfileStatus; profile: CustomerProfile | null; refreshFailed: boolean; refreshing: boolean; retry: () => void } {
  const [state, setState] = useState<Answer | null>(null)
  const customerId = customer?.id ?? null
  const phone = customer?.phone ?? ''
  const wanted = customerId !== null && online
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => {
    setState((s) => (s?.refreshFailed ? { ...s, refreshing: true } : s))
    setAttempt((n) => n + 1)
  }, [])

  // Nothing is kept from one opening of the sheet to the next: an old profile would look current.
  useEffect(() => () => setState(null), [customerId])

  useEffect(() => {
    if (!wanted) return
    let ignore = false
    const failed = (e: unknown) => {
      if (ignore) return
      setState((s) => (!isGone(e) && s?.id === customerId && s.status === 'ready'
        ? { ...s, refreshFailed: true, refreshing: false }
        : { id: customerId, status: e instanceof ApiError && e.status === 404 ? 'notFound' : 'unavailable', profile: null }))
    }
    api
      .customerProfile(customerId, phone)
      .then((profile) => {
        if (ignore) return
        // A proxy or an old backend can answer 200 with something else: only a real profile counts.
        if (isProfile(profile)) setState({ id: customerId, status: 'ready', profile })
        else failed(null)
      })
      .catch(failed)
    return () => {
      ignore = true
      // A failure is not kept for the next request: that one shows "loading".
      setState((s) => (s?.status === 'unavailable' || s?.status === 'notFound' ? null : s))
    }
  }, [wanted, customerId, phone, attempt])

  const none = { profile: null, refreshFailed: false, refreshing: false, retry }
  if (customerId === null || !online) return { status: 'unavailable', ...none }
  if (state === null || state.id !== customerId) return { status: 'loading', ...none }
  return { status: state.status, profile: state.profile, refreshFailed: state.refreshFailed ?? false, refreshing: state.refreshing ?? false, retry }
}
