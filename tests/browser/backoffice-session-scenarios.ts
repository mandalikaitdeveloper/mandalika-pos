// The Backoffice session across two tabs and a short server outage (synthetic API, no real backend). The API
// keeps the server's rule: one live refresh key, its direct predecessor gets the same answer, older ones 401.
import type { Page } from '@playwright/test'
import type { ScenarioPage } from './fixture'
import { BO, expect, navItem, navTo } from './fixture'
import { BO_SHOT_VIEWPORTS, captureShot } from './shots'

const RECORD = 'mandalika.backoffice.session'
const USER = { id: 'synthetic-admin', displayName: 'MV Admin', role: 'admin', outletId: null, permissions: [] }

/** One stateful API for the whole browser context, so both tabs share it. */
async function sessionApi(page: Page) {
  const api = {
    keys: ['SYNTHETIC-NON-TOKEN'],
    /** Live access tokens, each with the tab it was issued to: one tab's token can expire alone. */
    access: new Map<string, Page>(),
    /** Every refresh call, in order: who sent it, and whether it carried the newest key at that moment. */
    renewals: [] as { tab: Page; wasNewest: boolean }[],
    /** The newest refresh token each tab was given. */
    held: new Map<Page, string>(),
    /** The key each sign-out carried. */
    logouts: [] as string[],
    down: false,
    ended: false,
    serial: 0,
    expireAccess: (tab: Page) => {
      for (const [token, owner] of api.access) if (owner === tab) api.access.delete(token)
    },
  }
  await page.context().route('http://127.0.0.1:59999/api/v1/**', async (route) => {
    const request = route.request()
    const tab = request.frame().page()
    const path = new URL(request.url()).pathname
    if (path.endsWith('/auth/logout')) {
      api.logouts.push((request.postDataJSON() as { refresh: string }).refresh)
      api.ended = true
      return route.fulfill({ json: { data: { ok: true } } })
    }
    if (path.endsWith('/auth/refresh')) {
      const key = (request.postDataJSON() as { refresh: string }).refresh
      api.renewals.push({ tab, wasNewest: key === api.keys.at(-1) })
      if (api.down) return route.fulfill({ status: 503, json: { error: 'synthetic outage' } })
      const at = api.keys.indexOf(key)
      if (api.ended || at < 0 || at < api.keys.length - 2) return route.fulfill({ status: 401, json: { error: 'refresh rejected' } })
      if (at === api.keys.length - 1) api.keys.push(`SYNTHETIC-KEY-${++api.serial}`)
      const access = `SYNTHETIC-ACCESS-${++api.serial}`
      api.access.set(access, tab)
      api.held.set(tab, api.keys.at(-1)!)
      return route.fulfill({ json: { data: { access, refresh: api.keys.at(-1), user: USER } } })
    }
    const bearer = (request.headers().authorization ?? '').replace('Bearer ', '')
    if (!api.access.has(bearer)) return route.fulfill({ status: 401, json: { error: 'unauthorized' } })
    return route.fulfill({ json: { data: [], meta: { total: 0, page: 1, limit: 50 } } })
  })
  return api
}

const signedIn = (page: Page) => navItem(page, 'dashboard').waitFor()
const storedKey = (page: Page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null')?.refresh ?? null, RECORD)
/** Both sides are read at each try: a late answer may still move the key on. */
const storesNewest = (page: Page, keys: string[]) => expect.poll(async () => (await storedKey(page)) === keys.at(-1)).toBe(true)
const setHidden = (page: Page, hidden: boolean) =>
  page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (value ? 'hidden' : 'visible') })
    document.dispatchEvent(new Event('visibilitychange'))
    if (!value) window.dispatchEvent(new Event('focus'))
  }, hidden)

async function open(page: Page) {
  await page.goto(BO)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await signedIn(page)
}

export const sessionTabsFlow = async (page: ScenarioPage) => {
  const results: object[] = []
  await page.unrouteAll({ behavior: 'wait' })
  const api = await sessionApi(page)

  await open(page)
  const other = await page.context().newPage()
  await open(other)
  await setHidden(other, true)

  // Tab A keeps working: its access token expires twice, so the key moves on while tab B keeps its own.
  for (const screen of ['products', 'customers'] as const) {
    const before = api.keys.length
    api.expireAccess(page)
    await navTo(page, screen)
    await expect.poll(() => api.keys.length).toBeGreaterThan(before)
    await storesNewest(page, api.keys)
  }
  const behind = api.keys.length - 1 - api.keys.indexOf(api.held.get(other)!)
  expect(behind, 'tab B must hold a key the server would refuse').toBeGreaterThanOrEqual(2)
  results.push({ step: 'tab-a-renewed', behind })

  const sent = api.renewals.length
  api.expireAccess(other)
  await setHidden(other, false)
  await navTo(other, 'products')
  await expect.poll(() => api.renewals.slice(sent).filter((r) => r.tab === other).length).toBeGreaterThan(0)
  expect(api.renewals.slice(sent).find((r) => r.tab === other)!.wasNewest).toBe(true)
  await storesNewest(other, api.keys)
  await signedIn(other)
  await expect(other.getByLabel('Kata sandi')).toHaveCount(0)
  await page.reload()
  await signedIn(page)
  results.push({ step: 'idle-tab-used-newest-key' })

  // Signing out in one tab signs the other one out without a reload. (No reload after this: the fixture
  // seeds a stored session again on every page load.)
  await storesNewest(page, api.keys)
  const signedOutKey = api.keys.at(-1)!
  await page.getByRole('button', { name: 'Akun MV Admin' }).click()
  await page.getByRole('button', { name: 'Keluar', exact: true }).click()
  await page.getByLabel('Kata sandi').waitFor()
  await other.getByLabel('Kata sandi').waitFor({ timeout: 5_000 })
  await expect.poll(() => api.logouts).toEqual([signedOutKey])
  results.push({ step: 'signed-out-in-both-tabs', logouts: api.logouts.length })
  await other.close()
  return results
}

export const sessionRetryFlow = async (page: ScenarioPage) => {
  const results: object[] = []
  await page.unrouteAll({ behavior: 'wait' })
  const api = await sessionApi(page)
  await open(page)

  api.down = true
  await page.reload()
  await page.getByRole('heading', { name: 'Belum tersambung ke server', exact: true }).waitFor()
  await storesNewest(page, api.keys)
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'belum-tersambung', BO_SHOT_VIEWPORTS)
  results.push({ step: 'waiting-keeps-the-session' })

  api.down = false
  await signedIn(page)
  expect(api.logouts).toEqual([])
  results.push({ step: 'opens-by-itself' })

  // A session from yesterday is ended on the server at a reload. The page that is left must not start that itself:
  // the stored key would be gone, and a request that failed would not be tried again by the new page.
  await storesNewest(page, api.keys)
  const yesterdaysKey = api.keys.at(-1)!
  await page.evaluate((k) => {
    const day = new Date(Date.now() - 86_400_000).toLocaleDateString('sv-SE')
    localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k)!), loginDate: day }))
  }, RECORD)
  await page.reload()
  await expect.poll(() => api.logouts).toEqual([yesterdaysKey])
  results.push({ step: 'yesterday-ended-on-the-server' })
  return results
}
