import { browserPosPolicy, POLICY_HEADER } from '../../scripts/ci/pages_headers.mjs'
import { expect, API, POS, type ScenarioPage } from './fixture'

// The test server sends no header file, so the register's page gets the policy of a build for this server here.
export const posPolicy = async (page: ScenarioPage) => {
  const policy = browserPosPolicy(API)
  const header = POLICY_HEADER.toLowerCase()
  const breaches: string[] = []
  await page.exposeFunction('__breach', (breach: string) => { breaches.push(breach) })
  await page.addInitScript(() => {
    window.addEventListener('securitypolicyviolation', (e) => { void (window as unknown as { __breach(breach: string): unknown }).__breach(`${e.effectiveDirective} ${e.blockedURI}`) })
  })
  await page.route(POS + '/', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, headers: { ...response.headers(), [header]: policy } })
  })
  const loaded = await page.reload()
  expect(loaded?.headers()[header]).toBe(policy)

  // Nothing can be sold before the open shift is known.
  await page.getByRole('button', { name: /^Synthetic Scent/ }).first().waitFor()
  await page.getByRole('button', { name: /^Shift aktif/ }).waitFor()
  await page.getByRole('button', { name: /^Synthetic Scent/ }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: /^Tambah L · / }).click()
  await page.getByRole('button', { name: 'Bayar', exact: true }).click()
  await page.getByRole('button', { name: /^Konfirmasi Rp/ }).click()
  await page.getByRole('heading', { name: 'Pembayaran Berhasil' }).waitFor()
  await page.getByRole('button', { name: 'Transaksi Baru', exact: true }).click()

  // A deliberate breach without a network request: it proves that the listener hears, so the sale gave nothing.
  await page.evaluate(() => { new Image().src = URL.createObjectURL(new Blob(['x'], { type: 'image/png' })) })
  await expect.poll(() => breaches.length).toBeGreaterThan(0)
  expect(breaches).toEqual(['img-src blob'])
  return [{ policy, breaches }]
}
