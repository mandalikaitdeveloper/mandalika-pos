// Ringkasan reads the server aggregate: one small request per 12 s poll instead of every order of the period (sale and
// refund side), and the same numbers on the screen. A backend without the route (404) falls back to the old client math.
// Synthetic API; a Playwright fake clock drives the idle time.
import type { ScenarioPage } from './fixture'
import { openBackoffice, deepLink } from './fixture'

const OUTLET = '00000000-0000-4000-8f6c-0000000000a1'
const user = { id: 'synthetic-admin', displayName: 'MV Admin', role: 'admin', outletId: null, permissions: [] }
const check = (ok: boolean, msg: string) => { if (!ok) throw new Error(msg) }
const settings = {
  taxEnabled: true, taxRate: 11, roundingEnabled: false, roundingType: 'none', paymentMethods: [{ id: 'tunai', label: 'Tunai', isEnabled: true, isCash: true }],
  receipt: { headerText: 'Hai', footerText: 'Terima kasih' }, autoOpenShift: false, allowNegativeStock: true, recipesEnabled: false,
  inventoryApprovalRequired: false, splitTenderEnabled: true, documents: { brandName: 'Mandalika' },
}

interface Counts { failProducts?: boolean; firstSale?: boolean; aggregate: number; saleOrders: number; refundOrders: number; lastParams: Record<string, string> }

/** Three completed orders of Rp 100.000 each, today (the order lists the fallback computes from). */
const order = (i: number) => ({
  id: `order-${i}`, orderNumber: `DAG-${i}`, outletId: OUTLET, cashierId: user.id, cashierName: user.displayName, customerId: null, customerName: null,
  status: 'completed', paymentMethod: 'qris', subtotal: 100000, total: 100000, discountAmount: 0, taxAmount: 0,
  createdAt: new Date().toISOString(), businessDate: new Date().toISOString().slice(0, 10),
  items: [{ productId: 'p-1', productName: 'Parfum A', variantSize: '30ml', quantity: 1, subtotal: 100000, unitPrice: 100000 }],
})

/** What the server answers for those three orders. */
const aggregate = (day: string) => ({
  current: { gross: 300000, grossCount: 3, refunds: 0, refundedCount: 0, net: 300000, orders: 3, itemsSold: 3, customers: 0, stillSoldRevenue: 300000 },
  previous: { gross: 0, grossCount: 0, refunds: 0, refundedCount: 0, net: 0, orders: 0, itemsSold: 0, customers: 0, stillSoldRevenue: 0 },
  trend: [{ bucket: day, sales: 300000, orders: 3, refunds: 0 }], grossByPaymentMethod: { qris: 300000 }, refundsByPaymentMethod: {},
  topProducts: [{ productId: 'p-1', productName: 'Parfum A', variantSize: '30ml', qty: 3 }],
  bottomProducts: [{ productId: 'p-1', productName: 'Parfum A', variantSize: '30ml', qty: 3 }],
  distinctProducts: 1, cashiers: [{ id: user.id, name: user.displayName, transactions: 3, revenue: 300000 }], promoTally: [],
})

async function mockApi(page: ScenarioPage, aggregateRoute: 'serve' | 'missing'): Promise<Counts> {
  const counts: Counts = { aggregate: 0, saleOrders: 0, refundOrders: 0, lastParams: {} }
  await page.unrouteAll({ behavior: 'wait' })
  await page.route('http://127.0.0.1:59999/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const pageNo = Number(url.searchParams.get('page')) || 1
    const limit = Number(url.searchParams.get('limit')) || 50
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value })
    const paged = (rows: unknown[]) => json({ data: rows.slice((pageNo - 1) * limit, pageNo * limit), meta: { total: rows.length, page: pageNo, limit } })
    if (path.includes('/auth/')) return json({ data: { access: 'SYNTHETIC-NON-TOKEN', refresh: 'SYNTHETIC-NON-TOKEN', user } })
    if (path === '/outlets') return json({ data: [{ id: OUTLET, name: 'MV Outlet', isActive: true, timezone: 'Asia/Jakarta' }] })
    if (path === '/settings/app') return json({ data: settings })
    if (path === '/reports/dashboard') {
      counts.aggregate++
      counts.lastParams = Object.fromEntries(url.searchParams.entries())
      if (aggregateRoute === 'missing') return json({ error: 'not found' }, 404)
      const { trend, dateTo } = counts.lastParams
      const data = aggregate(trend === 'month' ? dateTo.slice(0, 7) : dateTo)
      if (trend === 'hour' && !counts.firstSale) {
        return json({ data: { ...data, current: data.previous, trend: [], topProducts: [], bottomProducts: [],
          distinctProducts: 0, grossByPaymentMethod: {}, cashiers: [] } })
      }
      if (trend === 'hour') data.trend[0].bucket = '09'
      // A refund for an older sale reduces today's net, never turnover.
      data.current.refunds = data.trend[0].refunds = 20000
      data.current.refundedCount = 1
      data.current.net = 280000
      return json({ data: { ...data, refundsByPaymentMethod: { qris: 20000 } } })
    }
    if (path === '/products') {
      if (counts.failProducts) return json({ error: 'unavailable' }, 503)
      return paged(Array.from({ length: 377 }, (_, i) => ({ id: 'p-' + i, name: 'Parfum pengujian ' + i,
        isActive: true, variants: [{ id: 'v-' + i, size: 'Satuan', price: 10000, stock: 0 }] })))
    }
    if (path === '/promotions') {
      return json({ data: Array.from({ length: 30 }, (_, i) => ({ id: 'pr-' + i, name: 'Promosi uji ' + i })) })
    }
    if (path === '/orders') {
      if (pageNo === 1) {
        if (url.searchParams.get('dateBasis') === 'refund') counts.refundOrders++
        else counts.saleOrders++
      }
      return url.searchParams.get('dateBasis') === 'refund' ? paged([]) : paged([1, 2, 3].map(order))
    }
    return paged([])
  })
  return counts
}

/** Fire the app's timers for `ms` of fake time in steps, letting each poll's responses land before the next step. */
async function idle(page: ScenarioPage, ms: number) {
  for (let spent = 0; spent < ms; spent += 10_000) {
    await page.clock.runFor(10_000)
    await page.waitForTimeout(120)
  }
  await page.waitForTimeout(300)
}

const kpi = async (page: ScenarioPage, label: string) =>
  (await page.locator(`[data-kpi="${label}"]`).innerText()).replace(/\s/g, '')

async function openRingkasan(page: ScenarioPage) {
  await page.clock.install()
  await openBackoffice(page)
  await page.waitForTimeout(600)
  await deepLink(page, '#/ringkasan')
  await page.locator('[data-kpi="Omzet"]').waitFor()
  await page.waitForFunction(() => /Rp300\.000/.test(document.body.innerText.replace(/\s/g, '')))
}

export const dashboardAggregateFlow = async (page: ScenarioPage) => {
  const results: object[] = []

  // (a) the aggregate route answers: the screen reads it, never lists a single order, and keeps its 12 s refresh.
  const served = await mockApi(page, 'serve')
  await openRingkasan(page)
  check(served.aggregate >= 1, 'Ringkasan asked for the aggregate')
  check(served.saleOrders === 0 && served.refundOrders === 0, `no order list is downloaded, got sale ${served.saleOrders} refund ${served.refundOrders}`)
  check(!!served.lastParams.dateTo && !!served.lastParams.dateFrom && !!served.lastParams.prevDateFrom && served.lastParams.trend === 'day', `the default 7-day windows are sent, got ${JSON.stringify(served.lastParams)}`)
  const before = served.aggregate
  check((await kpi(page, 'Omzet')) === 'Rp300.000' && (await kpi(page, 'Transaksi')) === '3', 'Omzet Rp 300.000 and Transaksi 3 from the aggregate')
  await page.getByText('Parfum A', { exact: false }).first().waitFor()
  await page.getByText(/^Refund Rp\s*20\.000$/).waitFor()
  await page.getByText(/^Penjualan setelah refund Rp\s*280\.000$/).waitFor()
  const cashier = page.getByRole('table', { name: 'Performa kasir' }).getByRole('row').filter({ hasText: 'MV Admin' })
  check(await cashier.getByRole('cell').first().innerText() === '3', 'cashier table counts whole transactions')
  await page.locator('main svg text').filter({ hasText: /^Rp.*rb$/ }).first().waitFor()
  const labels = await page.locator('main svg text').evaluateAll(nodes =>
    nodes.map(node => ({ text: node.textContent ?? '', lines: node.childElementCount })))
  const rupiah = labels.filter(label => label.text.startsWith('Rp') && label.text.endsWith('rb'))
  check(rupiah.length > 0 && rupiah.every(label => label.lines === 1), 'thousands stay on one line on the sales axis')
  await page.getByRole('tab', { name: 'Tabel' }).click()
  const trendTable = page.getByRole('region', { name: 'Rincian tren' })
  await trendTable.getByRole('columnheader', { name: 'Omzet' }).waitFor()
  await trendTable.getByRole('cell', { name: /Rp\s*300\.000/ }).waitFor()
  await page.getByRole('tab', { name: 'Grafik' }).click()
  await idle(page, 30_000)
  check(served.aggregate >= before + 2, `the aggregate keeps its 12 s refresh: ${before} -> ${served.aggregate}`)
  check(served.saleOrders === 0 && served.refundOrders === 0, 'still no order list after 30 s')
  check((await kpi(page, 'Omzet')) === 'Rp300.000', 'Omzet unchanged after the polls')
  results.push({ step: 'aggregate-one-request-per-poll', aggregate: served.aggregate })

  // Check the shared select and the shell's outlet picker with real computed styles.
  for (const name of ['Urutan peringkat', 'Cakupan outlet']) {
    const ok = await page.getByRole('combobox', { name }).evaluate(el => {
      const css = getComputedStyle(el)
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
      return css.appearance === 'none' && parseFloat(css.paddingInlineEnd) >= 2 * rem &&
        css.backgroundImage !== 'none' && css.backgroundPositionX.split(',').every(pos => pos.includes('100% - ') && parseFloat(pos.split(' - ')[1]) >= .75 * rem)
    })
    check(ok, name + ' reserves text space and insets the dropdown indicator')
  }
  await page.getByRole('combobox', { name: 'Urutan peringkat' }).selectOption('bottom')
  await page.getByText('Parfum A', { exact: false }).first().waitFor()

  // (a2) "Semua" scans every order, so the aggregate is asked for once a minute although the screen polls every 12 s.
  await deepLink(page, '#/ringkasan?periode=semua')
  await page.locator('[data-kpi="Omzet"]').waitFor()
  await page.waitForFunction(() => /Rp300\.000/.test(document.body.innerText.replace(/\s/g, '')))
  const semuaStart = served.aggregate
  check(served.lastParams.dateFrom === undefined && served.lastParams.trend === 'month', `Semua sends an open start and monthly buckets, got ${JSON.stringify(served.lastParams)}`)
  await idle(page, 30_000)
  check(served.aggregate - semuaStart === 0, `Semua is not asked again inside its minute (30 s idle), got ${served.aggregate - semuaStart} more requests`)
  await idle(page, 70_000)
  // 100 s: one or two minute-refreshes (the 12 s poll would have asked 8 times).
  check(served.aggregate - semuaStart >= 1 && served.aggregate - semuaStart <= 2, `Semua is asked about once a minute, got ${served.aggregate - semuaStart} in 100 s`)
  check((await kpi(page, 'Omzet')) === 'Rp300.000', 'Omzet unchanged on Semua')
  results.push({ step: 'semua-aggregate-once-a-minute', requests: served.aggregate - semuaStart })

  await page.getByRole('tab', { name: 'Hari ini' }).click()
  await page.getByText('Belum ada transaksi hari ini').waitFor()
  await page.getByText('Belum ada promosi yang digunakan', { exact: false }).waitFor()
  check(await page.getByText(/Promosi uji|Tren omzet|Performa kasir/).count() === 0, 'empty summary omits sales cards and unused promotions')
  const more = page.getByRole('button', { name: '4 dari 377 varian' })
  await more.waitFor()
  check(await page.locator('main').getByText('Habis', { exact: true }).count() === 4, 'preview stays at four rows')
  await more.click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('searchbox', { name: 'Cari varian' }).fill('pengujian 376')
  await dialog.getByText('Parfum pengujian 376 Satuan').waitFor()
  served.failProducts = true
  await idle(page, 80_000)
  await dialog.getByText('Pembaruan stok gagal.', { exact: false }).waitFor()
  served.failProducts = false
  await dialog.getByRole('button', { name: 'Coba lagi' }).click()
  await dialog.getByRole('status').waitFor({ state: 'hidden' })
  served.firstSale = true
  await idle(page, 20_000)
  check(await kpi(page, 'Omzet') === 'Rp300.000', 'the first sale appeared during the stock search')
  check(await dialog.isVisible() && await dialog.getByRole('searchbox').inputValue() === 'pengujian 376',
    'the first sale preserves the stock dialog and search')
  served.firstSale = false
  await idle(page, 20_000)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  check(await more.evaluate(el => el === document.activeElement), 'stock list returns focus')
  await page.getByRole('button', { name: 'Lihat 7 hari terakhir' }).click()
  await page.getByRole('tab', { name: '7 hari', selected: true }).waitFor()
  await page.getByText('Tren omzet', { exact: false }).waitFor()
  check(await kpi(page, 'Omzet') === 'Rp300.000', 'changing period restores sales')

  // (b) an older backend answers 404: the same numbers from the order lists, probed once, then the old cadence.
  const missing = await mockApi(page, 'missing')
  await page.reload()
  await page.locator('[data-kpi="Omzet"]').waitFor()
  await page.waitForFunction(() => /Rp300\.000/.test(document.body.innerText.replace(/\s/g, '')))
  check((await kpi(page, 'Omzet')) === 'Rp300.000' && (await kpi(page, 'Transaksi')) === '3', 'the fallback shows the same Omzet and Transaksi')
  // The mount and the outlet-resolved re-run can both probe before the first 404 is remembered; never more than that.
  const probes = missing.aggregate
  check(probes >= 1 && probes <= 2, `the missing route is probed at most twice at load, got ${probes}`)
  const sales = missing.saleOrders
  await idle(page, 30_000)
  check(missing.aggregate === probes, `no further probe inside the re-probe window: ${probes} -> ${missing.aggregate}`)
  check(missing.saleOrders >= sales + 2 && missing.refundOrders >= 2, `the order lists keep their 12 s poll: sale ${sales} -> ${missing.saleOrders}`)
  check((await kpi(page, 'Omzet')) === 'Rp300.000', 'Omzet unchanged in the fallback')
  results.push({ step: 'fallback-on-404', probes, sales: missing.saleOrders })

  return results
}
