import { ApiError } from '@mandalika/api'
import { api, authStore } from '../api'
import { parseHash } from './router/hash'

/** What the browser finds outside the content policy (see scripts/ci/pages_headers.mjs) goes to Log Kesalahan. */
export const POLICY_REPORT_MAX = 10 // per page load

export type PolicyViolation = Pick<SecurityPolicyViolationEvent, 'blockedURI' | 'effectiveDirective' | 'disposition' | 'sourceFile' | 'lineNumber'>

export interface ErrorLogInput {
  source: string
  kind?: string
  action?: string
  message: string
  payload?: Record<string, unknown>
  appVersion?: string
  clientCreatedAt?: string
}

const EXTENSION = /^(chrome|moz|safari-web)-extension/

/** The origin of a web address, else its scheme (inline, eval, data, blob). Never the full address. */
export function blockedSource(uri: string): string {
  const scheme = uri.split(':', 1)[0]!
  if (/^(https?|wss?)$/.test(scheme) && uri.includes(':')) {
    try {
      return new URL(uri).origin
    } catch {
      return 'unknown'
    }
  }
  return /^[a-z][a-z0-9+.-]*$/i.test(scheme) ? scheme : 'unknown'
}

/** No answer, 429 and 5xx say nothing about the report itself. */
const isWorthResending = (e: unknown) => e instanceof ApiError && (e.status === 0 || e.status === 429 || e.status >= 500)

export function createPolicyReports(deps: {
  send: (items: ErrorLogInput[]) => Promise<unknown>
  signedIn: () => boolean
  screen: () => string
  origin: () => string
}) {
  const seen = new Set<string>()
  let waiting: ErrorLogInput[] = []

  /** A file of this site keeps its path; anything else is named like a blocked address. */
  function sourceOf(file: string): string {
    try {
      const url = new URL(file)
      if (url.origin === deps.origin()) return url.pathname
    } catch {
      // Not an address.
    }
    return blockedSource(file)
  }

  /** Sends what is waiting, once signed in. A report that could not arrive waits for the next call. */
  function flush(): void {
    if (waiting.length === 0 || !deps.signedIn()) return
    const items = waiting
    waiting = []
    deps.send(items).catch((e: unknown) => {
      if (isWorthResending(e)) waiting = [...items, ...waiting]
    })
  }

  function record(e: PolicyViolation): void {
    if (EXTENSION.test(e.blockedURI) || EXTENSION.test(e.sourceFile)) return
    const blocked = blockedSource(e.blockedURI)
    const key = `${e.effectiveDirective} ${blocked}`
    if (seen.has(key) || seen.size >= POLICY_REPORT_MAX) return
    // Remembered before sending, so a report that itself breaks the policy is not reported again.
    seen.add(key)
    waiting = [...waiting, {
      source: 'runtime',
      kind: 'browser_policy',
      message: `Di luar aturan browser: ${key}`,
      action: `#/${deps.screen()}`, // the first part of the address only, no filters
      payload: { disposition: e.disposition, sourceFile: sourceOf(e.sourceFile), line: e.lineNumber },
      appVersion: 'backoffice',
      clientCreatedAt: new Date().toISOString(),
    }]
    flush()
  }

  return { record, flush }
}

export const policyReports = createPolicyReports({
  send: (items) => api.request('POST', '/api/v1/error-logs', { items }),
  signedIn: () => authStore.access !== null,
  screen: () => parseHash(location.hash).path[0] ?? '',
  origin: () => location.origin,
})

export function installPolicyReports(target: Pick<Window, 'addEventListener'> = window): void {
  target.addEventListener('securitypolicyviolation', (e) => policyReports.record(e as SecurityPolicyViolationEvent))
}
