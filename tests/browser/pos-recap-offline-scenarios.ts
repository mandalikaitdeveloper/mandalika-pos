// The Rekapan tab without a fresh server answer, on the real tablet size and on 1280x800.
import type { ScenarioPage } from './fixture'
import { POS_BOTH_SHOT_VIEWPORTS, SHOT_VIEWPORTS, captureShot } from './shots'
import { setupPos } from './pos-scenarios'

const SHIFT = '00000000-0000-4000-8300-000000000080'
const COPY = /^Angka sementara: data server terakhir/
const TABLET = /^Angka sementara: data server untuk shift ini belum ada/

export const posRecapOffline = async (page: ScenarioPage) => {
  const assert = (v: unknown, m: string) => { if (!v) throw Error(m) }
  const out: string[] = []
  const now = new Date().toISOString()
  const shift = { id: SHIFT, outletId: '00000000-0000-4000-8300-000000000090', cashierId: '00000000-0000-4000-8300-000000000091', cashierName: 'Synthetic Cashier', status: 'open', openedAt: now, startingCash: 1100000, totalSales: 0, totalOrders: 0, totalRefunds: 0, cashSales: 0, cardSales: 0, qrisSales: 0, transferSales: 0 }
  // The open shift the server reports: another tablet may close it or open the next one.
  const server: { open: boolean; id: string } = { open: true, id: SHIFT }
  const order = { id: 'srv-1', orderNumber: 'SYN-ZZ0001', status: 'completed', paymentMethod: 'cash', total: 250000, subtotal: 250000, discountAmount: 0, taxAmount: 0, shiftId: SHIFT, createdAt: now, items: [{ productId: 'p', productName: 'Synthetic Scent', variantSize: 'M', quantity: 1, price: 250000, subtotal: 250000 }] }
  await setupPos(page, {
    extraRoute: async (route, path, method) => {
      if (method !== 'GET') return false
      const rows = path.endsWith('/orders') ? [order] : path.endsWith('/cash-flows') ? [{ id: 'flow-1', type: 'in', amount: 75000, description: 'Modal tambahan', createdAt: now }] : null
      if (rows) { await route.fulfill({ json: { data: rows, meta: { total: rows.length, page: 1, limit: 200 } } }); return true }
      if (!path.endsWith('/shifts/current')) return false
      await route.fulfill({ json: { data: server.open ? { ...shift, id: server.id } : null } })
      return true
    },
  })
  // The panel only: the cashier screen stays mounted behind it.
  const text = async () => (await page.locator('div.fixed.inset-0.z-50').first().innerText()).replace(/\s+/g, ' ')
  const openRecap = async () => {
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await page.getByRole('button', { name: 'Rekap Shift', exact: true }).click()
  }
  const closeRecap = async () => {
    await page.getByRole('button', { name: 'Kembali ke Kasir', exact: true }).last().click()
    // With counts typed the recap asks before it drops them.
    if (await page.getByText('Hitungan belum disimpan. Tutup?').count()) await page.getByRole('button', { name: 'Tutup', exact: true }).last().click()
  }
  const network = async (up: boolean) => {
    page.__a24.netDown = !up
    await page.evaluate((e) => window.dispatchEvent(new Event(e)), up ? 'online' : 'offline')
  }
  const shots = async (name: string) => {
    for (const viewport of POS_BOTH_SHOT_VIEWPORTS) {
      await captureShot(page, name, [viewport])
      await page.setViewportSize(SHOT_VIEWPORTS[viewport])
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      assert(overflow <= 0, `${name} scrolls sideways at ${viewport}`)
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
  }
  const close = page.getByRole('button', { name: 'Tutup Shift', exact: true })
  const counts = page.getByLabel('Terhitung')
  const buttonShots = async (name: string) => {
    for (const viewport of POS_BOTH_SHOT_VIEWPORTS) {
      await page.setViewportSize(SHOT_VIEWPORTS[viewport])
      await close.scrollIntoViewIfNeeded()
      await captureShot(page, `${name}-button`, [viewport])
    }
    await page.setViewportSize({ width: 1440, height: 1000 })
  }
  const sellQris = async () => {
    await page.getByRole('searchbox').fill('SYN-M')
    await page.getByRole('searchbox').press('Enter')
    await page.getByRole('button', { name: 'Bayar', exact: true }).click()
    await page.getByRole('button', { name: 'QRIS', exact: true }).click()
    await page.getByRole('button', { name: /^Konfirmasi Rp/ }).click()
    await page.getByRole('heading', { name: 'Pembayaran Berhasil' }).waitFor()
    await page.getByRole('button', { name: /Transaksi Baru/ }).click()
  }

  // Online, as before: the server's figures, no banner. This also stores the copy.
  await openRecap()
  await page.getByText('1 Uang Masuk', { exact: true }).waitFor()
  assert((await page.getByTestId('recap-provisional').count()) === 0, 'no banner online')
  // Opening cash 1.100.000 + cash sales 250.000 + cash in 75.000.
  assert((await text()).includes('Rp 1.425.000'), 'server total online')
  await closeRecap()

  // Copy of the same shift, offline: the copy plus one unsent sale and one unsent cash entry.
  await network(false)
  await sellQris()
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('button', { name: 'Kas Masuk/Keluar', exact: true }).click()
  await page.getByRole('textbox', { name: 'Keterangan kas', exact: true }).fill('Beli es')
  await page.getByRole('textbox', { name: 'Jumlah kas (Rp)', exact: true }).fill('15000')
  await page.getByRole('button', { name: 'Simpan', exact: true }).click()
  await page.getByText('Berhasil disimpan (akan terkirim)', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Tutup', exact: true }).click()
  await openRecap()
  await page.getByText(COPY).waitFor()
  await page.getByText('Termasuk 1 penjualan belum terkirim').waitFor()
  await page.getByText('Termasuk 1 kas masuk/keluar belum terkirim.').waitFor()
  // The drawer 1.440.000 (with the queued 15.000) and the unsent QRIS sale 100.000.
  assert((await text()).includes('Rp 1.540.000'), 'copy plus the unsent sale and cash entry')
  await shots('recap-offline-copy')
  await buttonShots('recap-offline-copy')
  await counts.nth(1).fill('100000')
  await counts.nth(0).fill('250000')
  assert((await text()).includes('Kurang'), 'the cash sales alone are not what the drawer holds')
  await counts.nth(0).fill('1440000')
  assert((await text()).includes('Sesuai ·'), 'the whole drawer counted has no difference')
  await shots('recap-offline-copy-counted')
  await captureShot(page, 'recap-offline-copy-counted', ['pos-a9-portrait'])
  await counts.nth(1).fill('90000')
  await close.click()
  await page.getByRole('alert').filter({ hasText: 'selisih ini belum pasti' }).waitFor()
  await shots('recap-offline-selisih')
  await page.getByRole('button', { name: 'Periksa Lagi', exact: true }).click()
  await closeRecap()
  out.push('same shift: copy, unsent sale and cash counted')

  // No copy of this shift: only what the tablet knows.
  await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('poscache.') && k.endsWith('.rekap:current')).forEach((k) => localStorage.removeItem(k)))
  await openRecap()
  await page.getByText(TABLET).waitFor()
  assert((await text()).includes('Rp 100.000') && !(await text()).includes('Rp 250.000'), 'only the tablet sale')
  assert((await text()).includes('Rp 1.115.000'), 'opening cash and the queued cash entry are still counted')
  assert((await page.getByText('Buka Shift Baru').count()) === 0, 'the shift of the header stays')
  await shots('recap-offline-tablet')
  await buttonShots('recap-offline-tablet')
  // A method without recorded money needs its count too: the figure here may be missing something.
  await counts.nth(1).fill('100000')
  await close.click()
  await page.getByText('Isi Terhitung dulu untuk: Uang di laci').waitFor()

  // Blind count: numbers of items before the counts, money after.
  await page.addInitScript(() => { localStorage.setItem('pos_blindCount', '1') })
  await network(true)
  page.__a24.netDown = false
  await closeRecap()
  await page.reload()
  await page.getByRole('button', { name: /^Synthetic Scent/ }).first().waitFor()
  await network(false)
  await openRecap()
  await page.getByText('Termasuk 1 penjualan belum terkirim').waitFor()
  for (const hidden of ['Total seharusnya', 'Seharusnya di laci', 'Penjualan tunai', 'Rp 100.000']) assert(!(await text()).includes(hidden), `blind count shows no ${hidden}`)
  await shots('recap-offline-blind')
  await counts.nth(0).fill('0')
  await counts.nth(1).fill('100000')
  await page.getByText('Total seharusnya', { exact: true }).waitFor()
  await shots('recap-offline-blind-counted')

  // Closed offline: saved, no count fields, no new shift until the network is back.
  await close.click()
  if (await page.getByRole('button', { name: 'Konfirmasi & Tutup Shift' }).count()) await page.getByRole('button', { name: 'Konfirmasi & Tutup Shift' }).click()
  await page.getByTestId('recap-close-saved').waitFor()
  assert((await counts.count()) === 0 && (await page.getByText('Buka Shift Baru').count()) === 0, 'nothing to count or open offline')
  await shots('recap-closed-offline')
  // What is queued: the drawer as counted, and the cash entry that leaves an older reader with the same difference
  // (0 counted - 1.100.000 opening - 15.000 queued cash in).
  const closing = await page.evaluate(() => (JSON.parse(localStorage.getItem('mandalika.pos.outbox') ?? '[]') as { type: string; payload: Record<string, unknown> }[])
    .find((i) => i.type === 'shift_close')?.payload)
  assert(closing?.closingCash === 0 && JSON.stringify(closing.drawerMethods) === '["cash"]', 'drawer count and drawer methods are queued: ' + JSON.stringify(closing))
  assert(JSON.stringify(closing?.countedByMethod) === '{"qris":100000,"cash":-1115000}', 'counts by method: ' + JSON.stringify(closing?.countedByMethod))
  await page.waitForTimeout(2500) // the delayed reload after a closing must not bring the shift back
  await page.getByTestId('recap-close-saved').waitFor()
  assert((await close.count()) === 0, 'no second closing')
  out.push('closed offline and stays closed')

  // Online, still unsent (the fixture's batch answers 503): the saved closing and the card for a new shift.
  await network(true)
  await page.getByText('Buka Shift Baru', { exact: true }).waitFor()
  await page.getByTestId('recap-close-saved').waitFor()
  await shots('recap-closed-unsent-online')
  out.push('closing waiting while online')

  // No shift and no network: as before.
  server.open = false
  await closeRecap()
  await page.evaluate(() => localStorage.clear())
  await page.evaluate(() => { localStorage.setItem('mandalika.pos.refresh', 'SYNTHETIC-NON-TOKEN') })
  await page.reload()
  const picker = page.getByRole('button', { name: 'Synthetic Outlet', exact: true })
  await picker.or(page.getByRole('button', { name: /^Synthetic Scent/ }).first()).first().waitFor()
  if (await picker.isVisible()) await picker.click()
  await page.getByRole('button', { name: /^Synthetic Scent/ }).first().waitFor()
  // The answer "no shift" is stored while online; without any copy the panel can only show the load error, as before.
  await openRecap()
  await page.getByText('Buka Shift Baru', { exact: true }).waitFor()
  await closeRecap()
  await network(false)
  await openRecap()
  await page.getByText('Buka Shift Baru', { exact: true }).waitFor()
  await shots('recap-no-shift-offline')

  // An opening still in the queue: the shift shows, closing waits.
  await network(true)
  await page.getByLabel('Kas Awal (Rp)').fill('200000')
  await page.getByRole('button', { name: 'Buka Shift', exact: true }).last().click()
  await page.getByTestId('close-void-block').filter({ hasText: 'belum tersinkron' }).waitFor()
  assert(await close.isDisabled(), 'no closing before the opening is sent')
  await shots('recap-opening-waiting')
  await buttonShots('recap-opening-waiting')
  out.push('opening waiting')
  return out
}

/** The recap is open online with counts typed, and another tablet closes the shift, or closes it and opens the next. */
export const posRecapTwoTablets = async (page: ScenarioPage) => {
  const assert = (v: unknown, m: string) => { if (!v) throw Error(m) }
  const NEXT = '00000000-0000-4000-8300-0000000000aa'
  const server = { id: SHIFT as string | null, slow: 0 }
  const base = { outletId: '00000000-0000-4000-8300-000000000090', cashierId: '00000000-0000-4000-8300-000000000091', cashierName: 'Synthetic Cashier', status: 'open', openedAt: new Date().toISOString(), startingCash: 0, totalSales: 0, totalOrders: 0, totalRefunds: 0, cashSales: 0, cardSales: 0, qrisSales: 0, transferSales: 0 }
  await setupPos(page, {
    extraRoute: async (route, path, method) => {
      if (method !== 'GET') return false
      if (path.endsWith('/orders') || path.endsWith('/cash-flows')) { await route.fulfill({ json: { data: [], meta: { total: 0, page: 1, limit: 200 } } }); return true }
      if (!path.endsWith('/shifts/current')) return false
      if (server.slow) await new Promise((done) => setTimeout(done, server.slow))
      await route.fulfill({ json: { data: server.id ? { ...base, id: server.id } : null } })
      return true
    },
  })
  const counts = page.getByLabel('Terhitung')
  const closings = () => page.evaluate(() => JSON.parse(localStorage.getItem('mandalika.pos.outbox') || '[]').filter((i: { type: string }) => i.type === 'shift_close').length)
  const openAndCount = async (cash: string) => {
    await page.reload()
    await page.getByRole('button', { name: /^Synthetic Scent/ }).first().waitFor()
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await page.getByRole('button', { name: 'Rekap Shift', exact: true }).click()
    await counts.nth(0).fill(cash)
    await counts.nth(1).fill('0')
  }
  const tutup = page.getByRole('button', { name: 'Tutup Shift', exact: true })

  // Closed elsewhere, nothing new open.
  await openAndCount('0')
  server.id = null
  await tutup.click()
  await page.getByText('Buka Shift Baru', { exact: true }).waitFor()
  await page.getByRole('alert').filter({ hasText: 'Shift ini sudah ditutup dari tempat lain.' }).last().waitFor()
  assert((await closings()) === 0, 'no closing is queued for a shift that is closed already')
  const panel = async () => (await page.locator('div.fixed.inset-0.z-50').first().innerText()).replace(/\s+/g, ' ')
  await page.waitForFunction(() => /Total Terhitung\s*—/.test(document.body.innerText))
  assert(!(await panel()).includes('Sesuai'), 'no totals of the closed shift above the new one')
  const said = async (text: string) => (await panel()).split(text).length - 1
  const notice = page.getByRole('alert').filter({ hasText: /Shift ini sudah ditutup dari tempat lain|Data shift baru saja berubah/ })
  const leave = () => page.getByRole('button', { name: 'Kembali ke Kasir', exact: true }).last().click()
  assert(await said('Shift ini sudah ditutup dari tempat lain.') === 1, 'the sentence stands once in the recap')
  await leave()
  await page.getByRole('searchbox').waitFor()
  assert(await notice.count() === 0, 'the notice leaves with the recap')

  // Noticed by the tablet itself when it is back online: the fields go, and the recap says why.
  server.id = SHIFT
  await openAndCount('0')
  server.id = null
  page.__a24.netDown = true
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await page.getByRole('button', { name: /^Tidak ada internet/ }).waitFor({ state: 'attached' })
  await page.waitForTimeout(3000)
  page.__a24.netDown = false
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.getByText('Buka Shift Baru', { exact: true }).waitFor()
  await page.getByRole('alert').filter({ hasText: 'Shift ini sudah ditutup dari tempat lain.' }).waitFor()
  await leave()
  assert(await notice.count() === 0, 'nothing is left on the main screen')

  const cameBack = async () => {
    page.__a24.netDown = true
    await page.evaluate(() => window.dispatchEvent(new Event('offline')))
    await page.getByRole('button', { name: /^Tidak ada internet/ }).waitFor({ state: 'attached' })
    await page.waitForTimeout(3000)
    page.__a24.netDown = false
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
  }

  // Noticed while Riwayat is open: Rekapan still says why the counts went, until the next shift is open.
  server.id = SHIFT
  await openAndCount('0')
  await page.getByRole('button', { name: 'Riwayat', exact: true }).click()
  server.id = null
  await cameBack()
  await page.getByRole('button', { name: /^Shift aktif/ }).waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Rekapan', exact: true }).click()
  await page.getByText('Buka Shift Baru', { exact: true }).waitFor()
  await page.getByRole('alert').filter({ hasText: 'Shift ini sudah ditutup dari tempat lain.' }).waitFor()
  assert(await said('Shift ini sudah ditutup dari tempat lain.') === 1, 'the sentence waits on Rekapan')
  server.id = NEXT
  await cameBack()
  await tutup.waitFor()
  await page.getByText('Buka Shift Baru', { exact: true }).waitFor({ state: 'detached' })
  assert(await said('Shift ini sudah ditutup dari tempat lain.') === 0, 'not said under the next shift')
  await leave()

  // Closed and the next one opened while the difference dialog is up.
  server.id = SHIFT
  await openAndCount('5000')
  await tutup.click()
  await page.getByRole('button', { name: 'Konfirmasi & Tutup Shift' }).waitFor()
  server.id = NEXT
  await page.getByRole('button', { name: 'Konfirmasi & Tutup Shift' }).click()
  await page.getByText('Data shift baru saja berubah', { exact: false }).first().waitFor()
  await counts.nth(0).and(page.locator('[value=""]')).waitFor()
  assert((await counts.nth(0).inputValue()) === '' && (await counts.nth(1).inputValue()) === '', 'the counts of the other shift are gone')
  assert((await closings()) === 0, 'neither shift is closed with them')
  assert(await said('Data shift baru saja berubah') === 1, 'the changed shift is said once')
  // The button is usable again after the refused closing.
  assert(await tutup.isEnabled() && (await tutup.innerText()).startsWith('Tutup Shift'), 'the close button is back')
  // A closing that is still being saved: the recap cannot be left and does not ask about unsaved counts.
  server.id = SHIFT
  await openAndCount('0')
  server.slow = 2500
  await tutup.click()
  const back = page.getByRole('button', { name: 'Kembali ke Kasir', exact: true }).last()
  assert(await back.isDisabled(), 'no leaving while the closing is saved')
  await page.keyboard.press('Escape')
  assert(await page.getByRole('dialog', { name: 'Rekap Shift' }).count() === 1, 'Escape waits too')
  assert(await page.getByText('Hitungan belum disimpan. Tutup?').count() === 0, 'no question about counts that are being saved')
  await page.waitForFunction(() => (localStorage.getItem('mandalika.pos.outbox') ?? '').includes('shift_close'))
  server.slow = 0
  await page.waitForFunction(() => !document.querySelector('button[aria-label="Kembali ke Kasir"]:disabled'))
  assert((await closings()) === 1, 'one closing is queued')
  await leave()
  return ['closed elsewhere', 'next shift opened elsewhere', 'counts explained after Riwayat', 'no leaving while a closing is saved']
}

/** A sale made without network is still unsent when the network is back: the recap keeps counting it, as a provisional
 *  figure, and shows the server's figures once it has been sent. */
export const posRecapSentLater = async (page: ScenarioPage) => {
  const assert = (v: unknown, m: string) => { if (!v) throw Error(m) }
  const now = new Date().toISOString()
  const shift = { id: SHIFT, outletId: '00000000-0000-4000-8300-000000000090', cashierId: '00000000-0000-4000-8300-000000000091', cashierName: 'Synthetic Cashier', status: 'open', openedAt: now, startingCash: 0, totalSales: 0, totalOrders: 0, totalRefunds: 0, cashSales: 0, cardSales: 0, qrisSales: 0, transferSales: 0 }
  const item = { productId: 'p', productName: 'Synthetic Scent', variantSize: 'M', quantity: 1, price: 100000, subtotal: 100000 }
  const orders: Record<string, unknown>[] = [{ id: 'srv-1', orderNumber: 'SYN-ZZ0001', status: 'completed', paymentMethod: 'cash', total: 250000, subtotal: 250000, discountAmount: 0, taxAmount: 0, shiftId: SHIFT, createdAt: now, items: [item] }]
  const server = { accept: false }
  // A closed shift with the whole drawer counted; its sales have grown by 50.000 since.
  const closed = { ...shift, id: '00000000-0000-4000-8300-000000000078', cashierName: 'Synthetic Earlier', status: 'closed', closedAt: now, closingCash: 294000, totalSales: 300000,
    salesByMethod: { cash: 200000, qris: 100000 }, countedByMethod: { cash: 190000, qris: 100000 },
    drawer: { startingCash: 100000, cashSales: 200000, cashIn: 5000, cashOut: 1000, cashRefunds: 0, officeRefunds: 0, expected: 304000, counted: 294000, difference: -10000, cashMethodIds: ['cash'] } }
  await setupPos(page, {
    extraRoute: async (route, path, method, req) => {
      if (method === 'POST' && server.accept && path.endsWith('/sync/batch')) {
        const results = req.postDataJSON().items.map((i: { idempotencyKey: string; type: string; payload: { orderNumber?: string } }) => {
          if (i.payload.orderNumber === 'SYN-OLD') return { idempotencyKey: i.idempotencyKey, status: 'error', error: 'try again later', retryable: true }
          if (i.type === 'order') orders.push({ ...orders[0], id: 'srv-2', orderNumber: i.payload.orderNumber, paymentMethod: 'qris', total: 100000, subtotal: 100000 })
          return { idempotencyKey: i.idempotencyKey, status: 'ok', ...(i.type === 'order' ? { orderId: 'srv-2' } : {}) }
        })
        await route.fulfill({ json: { data: { processed: results.length, version: 1, results } } })
        return true
      }
      if (method !== 'GET') return false
      const rows = path.endsWith('/orders') ? orders : path.endsWith('/cash-flows') ? [] : null
      if (rows) { await route.fulfill({ json: { data: rows, meta: { total: rows.length, page: 1, limit: 200 } } }); return true }
      if (path.endsWith('/shifts')) { await route.fulfill({ json: { data: [closed], meta: { total: 1, page: 1, limit: 200 } } }); return true }
      if (!path.endsWith('/shifts/current')) return false
      await route.fulfill({ json: { data: shift } })
      return true
    },
  })
  const text = async () => (await page.locator('div.fixed.inset-0.z-50').first().innerText()).replace(/\s+/g, ' ')
  const openRecap = async () => {
    await page.getByRole('button', { name: 'Menu', exact: true }).click()
    await page.getByRole('button', { name: 'Rekap Shift', exact: true }).click()
  }
  const closeRecap = async () => {
    await page.getByRole('button', { name: 'Kembali ke Kasir', exact: true }).last().click()
    // With counts typed the recap asks before it drops them.
    if (await page.getByText('Hitungan belum disimpan. Tutup?').count()) await page.getByRole('button', { name: 'Tutup', exact: true }).last().click()
  }
  const network = async (up: boolean) => {
    page.__a24.netDown = !up
    await page.evaluate((e) => window.dispatchEvent(new Event(e)), up ? 'online' : 'offline')
  }

  // A sale of an older shift that the server keeps putting off: it must not hold back the figures of this shift.
  const queue = () => page.evaluate(() => (JSON.parse(localStorage.getItem('mandalika.pos.outbox') ?? '[]') as { payload: { orderNumber?: string } }[]).map((i) => i.payload.orderNumber))
  await page.evaluate(({ outletId, cashierId: userId, openedAt: at }) => {
    const deviceId = localStorage.getItem('mandalika.pos.deviceId'), shiftId = '00000000-0000-4000-8300-000000000079'
    localStorage.setItem('mandalika.pos.outbox', JSON.stringify([{
      type: 'order', idempotencyKey: `${deviceId}:old-sale`, seq: 1, status: 'pending', clientCreatedAt: at,
      payload: { orderUuid: 'old-sale', orderNumber: 'SYN-OLD', shiftId, paymentMethod: 'cash', quotedTotal: 40000, items: [] },
      envelope: { v: 1, outletId, userId, deviceId, capturedAt: at, shiftId },
    }]))
  }, shift)
  await page.reload()
  await page.getByRole('button', { name: /^Synthetic Scent/ }).first().waitFor()

  await openRecap()
  await page.getByText('Total seharusnya', { exact: true }).waitFor()
  await closeRecap()
  await network(false)
  await page.getByRole('searchbox').fill('SYN-M')
  await page.getByRole('searchbox').press('Enter')
  await page.getByRole('button', { name: 'Bayar', exact: true }).click()
  await page.getByRole('button', { name: 'QRIS', exact: true }).click()
  await page.getByRole('button', { name: /^Konfirmasi Rp/ }).click()
  await page.getByRole('heading', { name: 'Pembayaran Berhasil' }).waitFor()
  await page.getByRole('button', { name: /Transaksi Baru/ }).click()

  // Back online, the sale still unsent: a fresh answer of the server does not hold it.
  await network(true)
  const answered = page.waitForResponse((r) => r.url().includes('/shifts/current'))
  await openRecap()
  await answered
  await page.getByText(COPY).waitFor()
  await page.getByText('Termasuk 1 penjualan belum terkirim').waitFor()
  assert((await text()).includes('Rp 350.000'), 'the unsent sale stays counted')
  await page.getByLabel('Terhitung').nth(0).fill('250000')
  await page.getByRole('button', { name: 'Tutup Shift', exact: true }).click()
  await page.getByText('Isi Terhitung dulu untuk: QRIS').waitFor()

  // Sent: the server's figures, loaded again.
  server.accept = true
  await network(false)
  await network(true)
  await page.getByTestId('recap-provisional').waitFor({ state: 'detached', timeout: 20000 })
  await page.getByText('Termasuk 1 penjualan belum terkirim').waitFor({ state: 'detached' })
  assert((await text()).includes('Rp 350.000'), 'the sent sale is in the server figures')
  assert((await queue()).join() === 'SYN-OLD', 'the older sale still waits: ' + (await queue()).join())
  assert((await page.getByLabel('Terhitung').nth(0).inputValue()).replace(/\D/g, '') === '250000', 'the typed count stays')

  // Riwayat of a shift counted as a whole drawer: what was stored at its closing, although its sales have grown.
  await page.getByRole('button', { name: 'Riwayat', exact: true }).click()
  await page.getByText('Synthetic Earlier', { exact: true }).click()
  await page.getByText('Produk Terjual', { exact: true }).waitFor()
  const past = await text()
  for (const shown of ['Uang di laci', 'Rp 304.000', 'Rp 294.000', '10.000', 'Total seharusnya', 'Rp 404.000']) assert(past.includes(shown), `the closed shift shows ${shown}: ${past}`)
  assert(!past.includes('Kas Masuk') && !past.includes('Kas Keluar'), 'no separate cash in and out lines')
  return ['unsent sale counted with a fresh answer', 'server figures after sending', 'stored drawer figures in Riwayat']
}

/** The outlet asks for the opening cash by itself: the window comes once, takes no empty answer, waits behind other
 *  panels, and opens nothing when another tablet was first. */
export const posShiftOpenAsk = async (page: ScenarioPage) => {
  const assert = (v: unknown, m: string) => { if (!v) throw Error(m) }
  const server: { shift: Record<string, unknown> | null; slow: number; failing: boolean } = { shift: null, slow: 0, failing: false }
  const other = { id: SHIFT, status: 'open', startingCash: 300000, outletId: '00000000-0000-4000-8300-000000000090', cashierId: '00000000-0000-4000-8300-000000000092', cashierName: 'Synthetic Second', openedAt: new Date().toISOString() }
  await setupPos(page, {
    autoOpenShift: true,
    extraRoute: async (route, path, method) => {
      if (method !== 'GET') return false
      if (path.endsWith('/orders') || path.endsWith('/cash-flows')) { await route.fulfill({ json: { data: [], meta: { total: 0, page: 1, limit: 200 } } }); return true }
      if (!path.endsWith('/shifts/current')) return false
      if (server.slow) await new Promise((done) => setTimeout(done, server.slow))
      if (server.failing) await route.fulfill({ status: 503, json: { error: 'synthetic outage' } })
      else await route.fulfill({ json: { data: server.shift } })
      return true
    },
  })
  const window_ = page.getByRole('dialog', { name: 'Buka Shift Baru' })
  const field = window_.getByLabel('Kas Awal')
  const buka = window_.getByRole('button', { name: 'Buka', exact: true })
  const openings = () => page.evaluate(() => (JSON.parse(localStorage.getItem('mandalika.pos.outbox') || '[]') as { type: string; payload: { startingCash?: number } }[])
    .filter((i) => i.type === 'shift_open').map((i) => i.payload.startingCash))
  const scan = async () => {
    await page.getByRole('searchbox').fill('SYN-M')
    await page.getByRole('searchbox').press('Enter')
  }
  const restart = async () => {
    await page.reload()
    await page.getByRole('button', { name: /^Synthetic Scent/ }).first().waitFor()
  }
  const staysAway = async (why: string) => {
    await page.waitForTimeout(1500)
    assert((await window_.count()) === 0, why)
  }

  // By itself, with nothing queued and no empty answer.
  await window_.waitFor()
  assert((await openings()).length === 0, 'nothing is opened by itself')
  assert(await buka.isDisabled(), 'no empty answer')
  await field.fill('0')
  assert(await buka.isEnabled(), '0 is an answer')
  await field.fill('')
  assert(await buka.isDisabled(), 'emptied again')
  await captureShot(page, 'shift-open-ask', [...POS_BOTH_SHOT_VIEWPORTS, 'pos-a9-portrait'])
  await page.setViewportSize({ width: 1440, height: 1000 })

  // Batal: it does not come back by itself; the next sale asks again.
  await window_.getByRole('button', { name: 'Batal', exact: true }).click()
  await staysAway('not again by itself after Batal')
  await scan()
  await window_.waitFor()
  await field.fill('250000')
  // No answer before the opening: nothing is queued and the typed amount stays.
  server.failing = true
  await buka.click()
  await window_.getByRole('alert').getByText('Buka Shift butuh koneksi internet', { exact: false }).waitFor()
  assert((await openings()).length === 0, 'no opening without an answer')
  assert((await field.inputValue()).replace(/\D/g, '') === '250000', 'the typed amount stays')
  server.failing = false
  // While the answer is under way the window cannot be left: the opening would be queued behind the back of the cashier.
  server.slow = 2500
  await buka.click()
  assert(await window_.getByRole('button', { name: 'Batal', exact: true }).isDisabled(), 'no Batal during the opening')
  await page.keyboard.press('Escape')
  assert((await window_.count()) === 1, 'no Escape during the opening')
  await window_.waitFor({ state: 'detached' })
  server.slow = 0
  await page.getByRole('button', { name: /^Shift aktif/ }).click()
  await page.getByText('Rp 250.000', { exact: true }).waitFor()
  assert((await openings()).join() === '250000', 'one opening with the typed amount')
  assert((await page.getByText('Shift sudah dibuka di perangkat lain', { exact: false }).count()) === 0, 'its own opening is not another tablet')

  // Another tablet is first while the window is open: nothing is queued.
  await page.evaluate(() => localStorage.removeItem('mandalika.pos.outbox'))
  await restart()
  await window_.waitFor()
  await field.fill('100000')
  server.shift = other
  await buka.click()
  await window_.waitFor({ state: 'detached' })
  await page.getByText('Shift sudah dibuka di perangkat lain. Kas awal Rp', { exact: false }).waitFor()
  await page.getByRole('button', { name: /^Shift aktif/ }).waitFor()
  assert((await openings()).length === 0, 'no second opening')

  // Behind an open panel it waits.
  server.shift = null
  server.slow = 2500
  await restart()
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.waitForTimeout(4000)
  assert((await window_.count()) === 0, 'the window waits while the menu is open')
  await page.keyboard.press('Escape')
  await window_.waitFor()
  server.slow = 0

  // An opening by hand answers the waiting question, also when it fails.
  server.slow = 2500
  await restart()
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('button', { name: 'Rekap Shift', exact: true }).click()
  const card = page.locator('#shift-kas-awal')
  await card.waitFor()
  await page.waitForTimeout(3000)
  server.slow = 0
  server.failing = true
  await card.fill('50000')
  await page.getByRole('button', { name: 'Buka Shift', exact: true }).last().click()
  await page.getByText('Buka Shift butuh koneksi internet', { exact: false }).first().waitFor()
  server.failing = false
  await page.getByRole('button', { name: 'Kembali ke Kasir', exact: true }).last().click()
  await staysAway('not by itself after an opening by hand')
  assert((await openings()).length === 0, 'the failed opening by hand queued nothing')

  // Never after a closing.
  server.shift = other
  await restart()
  await page.getByRole('button', { name: /^Shift aktif/ }).waitFor()
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('button', { name: 'Rekap Shift', exact: true }).click()
  const counts = page.getByLabel('Terhitung')
  await counts.nth(0).fill('300000')
  await counts.nth(1).fill('0')
  server.shift = other
  await page.getByRole('button', { name: 'Tutup Shift', exact: true }).click()
  await page.getByTestId('recap-close-saved').waitFor()
  server.shift = null
  await page.getByRole('button', { name: 'Kembali ke Kasir', exact: true }).last().click()
  await staysAway('never by itself after a closing')
  return ['asked without opening', 'empty refused, 0 taken', 'once per start', 'another tablet first', 'waits behind a panel', 'not after a closing']
}
