import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '@mandalika/api'
import {
  POLICY_REPORT_MAX,
  blockedSource,
  createPolicyReports,
  installPolicyReports,
  type ErrorLogInput,
  type PolicyViolation,
} from './policyReports'

const violation = (over: Partial<PolicyViolation> = {}): PolicyViolation => ({
  blockedURI: 'https://x.example/a.png',
  effectiveDirective: 'img-src',
  disposition: 'report',
  sourceFile: '',
  lineNumber: 0,
  ...over,
})

/** A different violation for each number. */
const other = (i: number) => violation({ blockedURI: `https://h${i}.example/x` })

function setup(start = true) {
  const state = { signedIn: start }
  const send = vi.fn<(items: ErrorLogInput[]) => Promise<unknown>>(async () => undefined)
  const reports = createPolicyReports({
    send,
    signedIn: () => state.signedIn,
    screen: () => 'pelanggan',
    origin: () => 'https://bo.example',
  })
  const sent = () => send.mock.calls.flatMap(([items]) => items.map((item) => item.message))
  return { reports, send, state, sent }
}

/** Lets a settled send run its handlers. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('blockedSource', () => {
  it('keeps the origin of a web address and the scheme of anything else', () => {
    expect(blockedSource('wss://x.example:8443/socket?key=1')).toBe('wss://x.example:8443')
    expect(blockedSource('data:image/png;base64,AAAA')).toBe('data')
    expect(blockedSource('blob:https://bo.example/1234')).toBe('blob')
    expect(blockedSource('inline')).toBe('inline')
    expect(blockedSource('eval')).toBe('eval')
    expect(blockedSource('')).toBe('unknown')
    expect(blockedSource('http://')).toBe('unknown')
  })
})

describe('policy reports', () => {
  it('sends an item without the rest of any address', () => {
    const { reports, send } = setup()
    reports.record(violation({
      blockedURI: 'https://x.example/a.png?token=1#z',
      sourceFile: 'https://bo.example/assets/index.js?token=2',
      lineNumber: 7,
    }))
    const item = send.mock.calls[0]![0][0]!
    expect(item).toMatchObject({
      source: 'runtime',
      kind: 'browser_policy',
      message: 'Di luar aturan browser: img-src https://x.example',
      action: '#/pelanggan',
      payload: { disposition: 'report', sourceFile: '/assets/index.js', line: 7 },
      appVersion: 'backoffice',
    })
    expect(Date.parse(item.clientCreatedAt ?? '')).not.toBeNaN()
    expect(JSON.stringify(item)).not.toContain('token')
  })

  it('keeps only the origin of an outside script file', () => {
    const { reports, send } = setup()
    reports.record(violation({ sourceFile: 'https://cdn.example/lib.js?token=3' }))
    expect(send.mock.calls[0]![0][0]!.payload).toMatchObject({ sourceFile: 'https://cdn.example' })
  })

  it('sends the same violation once and at most ten different ones', () => {
    const { reports, send, sent } = setup()
    reports.record(violation())
    reports.record(violation())
    expect(send).toHaveBeenCalledTimes(1)
    for (let i = 0; i < POLICY_REPORT_MAX + 1; i++) reports.record(other(i))
    expect(POLICY_REPORT_MAX).toBe(10)
    expect(sent()).toHaveLength(10)
  })

  it('does not report again what sending itself runs into', () => {
    const { reports, send } = setup()
    send.mockImplementation(async () => reports.record(violation()))
    reports.record(violation())
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('waits for the sign-in and then sends everything once', () => {
    const { reports, send, state, sent } = setup(false)
    reports.record(other(1))
    reports.record(other(2))
    expect(send).not.toHaveBeenCalled()
    state.signedIn = true
    reports.flush()
    reports.flush()
    expect(send).toHaveBeenCalledTimes(1)
    expect(sent()).toHaveLength(2)
  })

  it('ignores browser extensions', () => {
    const { reports, send } = setup()
    for (const prefix of ['chrome-extension', 'moz-extension', 'safari-web-extension']) {
      reports.record(violation({ blockedURI: `${prefix}://abc/x.js` }))
      reports.record(violation({ sourceFile: `${prefix}://abc/x.js` }))
    }
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    ['no answer', new ApiError(0, 'network error', 'network')],
    ['429', new ApiError(429, 'rate limit exceeded')],
    ['503', new ApiError(503, 'db down')],
  ])('keeps a report after %s and sends it with the next flush', async (_name, error) => {
    const { reports, send, sent } = setup()
    send.mockRejectedValueOnce(error)
    reports.record(violation())
    await settled()
    expect(send).toHaveBeenCalledTimes(1) // nothing is resent by the failure itself
    reports.flush()
    await settled()
    reports.flush()
    expect(send).toHaveBeenCalledTimes(2)
    expect(sent()[1]).toBe(sent()[0])
  })

  it('drops a report that the server refuses', async () => {
    const { reports, send } = setup()
    send.mockRejectedValueOnce(new ApiError(400, 'invalid body'))
    reports.record(violation())
    await settled()
    reports.flush()
    reports.record(violation())
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('neither loses nor doubles a violation recorded while a send is under way', async () => {
    const { reports, send, sent } = setup()
    let fail: (e: unknown) => void = () => {}
    send.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    reports.record(other(1))
    reports.record(other(2))
    fail(new ApiError(0, 'network error', 'network'))
    await settled()
    reports.flush()
    expect(sent().filter((m) => m.includes('h1.'))).toHaveLength(2) // the failed try and the resend
    expect(sent().filter((m) => m.includes('h2.'))).toHaveLength(1)
  })
})

describe('installPolicyReports', () => {
  it('listens for violations of the policy', () => {
    const addEventListener = vi.fn()
    installPolicyReports({ addEventListener })
    expect(addEventListener).toHaveBeenCalledWith('securitypolicyviolation', expect.any(Function))
  })
})
