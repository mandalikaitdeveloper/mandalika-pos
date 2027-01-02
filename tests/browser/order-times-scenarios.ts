// F12/F26 (QA retest R10): order times are unambiguous. POS Riwayat labels the chips "Hari shift", explains them in
// visible text, and rows show the real date and time (never "Hari ini"/"Kemarin"), with a second "Diterima server"
// time for an offline sale. The Backoffice order list shows the same two times. Synthetic API only.
import type { ScenarioPage } from './fixture'
import { navTo, openBackoffice, openTab, tabItem } from './fixture'
import { setupPos } from './pos-scenarios'
import { hubRoutes } from './backoffice-refund-scenarios'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des']
const OUTLET = '00000000-0000-4000-8300-000000000090'
const uuid = (n: number) => `00000000-0000-4000-8e12-${String(n).padStart(12, '0')}`
const check = (ok: boolean, msg: string) => { if (!ok) throw new Error(msg) }

const jakartaDay = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(d) // YYYY-MM-DD

const order = (n: number, number: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
  id: uuid(n), orderNumber: number, outletId: OUTLET, cashierId: 'c1', cashierName: 'Kasir Satu', customerId: null, customerName: null,
  status: 'completed', paymentMethod: 'cash', subtotal: 100000, discountAmount: 0, taxAmount: 0, total: 100000, amountPaid: 100000, change: 0,
  createdAt, items: [], ...extra,
})

export const posHistoryTimes = async (page: ScenarioPage) => {
  // Overnight shift: opened yesterday 22:00 WIB; a sale at 01:31 today (calendar today, shift day yesterday).
  const today = jakartaDay(new Date())
  const [, mm, dd] = today.split('-')
  const stamp = `${dd} ${MONTHS[Number(mm) - 1]}`
  const overnight = order(1, 'INV-N-0001', `${today}T01:31:00+07:00`)
  const offline = order(2, 'INV-N-0002', `${today}T08:46:00+07:00`, { clientCreatedAt: `${today}T01:40:00+07:00` })
  const old = order(3, 'INV-N-0003', `${today}T09:05:00+07:00`, { clientCreatedAt: null })
  await setupPos(page, {
    extraRoute: async (route, path) => {
      if (!path.endsWith('/orders')) return false
      await route.fulfill({ json: { data: [overnight, offline, old], meta: { total: 3, page: 1, limit: 50 } } })
      return true
    },
  })
  await page.getByRole('button', { name: 'Menu', exact: true }).click()
  await page.getByRole('button', { name: 'Riwayat', exact: true }).last().click()
  await page.getByRole('heading', { name: 'Riwayat Transaksi' }).waitFor()
  await page.getByText('#INV-N-0001', { exact: false }).waitFor()

  const dialog = page.getByRole('dialog')
  const group = dialog.getByRole('group', { name: 'Hari shift' })
  await group.waitFor()
  const hint = (await dialog.getByTestId('history-shift-day-hint').innerText()).toLowerCase()
  check(hint.includes('hari shift') && hint.includes('bukan jam'), `the chip explanation is visible text: ${hint}`)
  check(!(await group.getAttribute('title')), 'no hover-only explanation on the chip group')

  const rows = await dialog.getByTestId('history-row-time').allInnerTexts()
  check(rows.length === 3, `three rows: ${rows.join('|')}`)
  check(rows[0] === `${stamp} 01:31`, `overnight sale shows its real date and time: ${rows[0]}`)
  check(rows[1] === `${stamp} 01:40`, `offline sale shows the tablet time as the sale time: ${rows[1]}`)
  check(rows[2] === `${stamp} 09:05`, `a row without clientCreatedAt falls back to createdAt: ${rows[2]}`)
  for (const r of rows) check(!/Hari ini|Kemarin/.test(r), `row time never uses a chip word: ${r}`)
  const received = await dialog.getByTestId('history-row-received').allInnerTexts()
  check(received.length === 1 && received[0]!.includes('Diterima server 08:46'), `only the offline sale shows the server time: ${received.join('|')}`)
  return [{ rows, received, hint }]
}

export const boOrderTimes = async (page: ScenarioPage) => {
  const base = (n: number, number: string, createdAt: string, extra: Record<string, unknown> = {}) =>
    ({ ...order(n, number, createdAt, extra), outletId: '00000000-0000-4000-8f69-0000000000a1' })
  const offline = base(1, 'INV-T-0001', '2026-01-03T08:46:00+07:00', { clientCreatedAt: '2026-01-03T01:31:00+07:00', businessDate: '2026-01-02',
    discountWarning: true, discountWarningReason: 'points_unconfirmed,points_debt' })
  const old = base(2, 'INV-T-0002', '2026-01-03T09:05:00+07:00', { clientCreatedAt: null })
  await page.unrouteAll({ behavior: 'wait' })
  await page.route('http://127.0.0.1:59999/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (await hubRoutes(route, path)) return
    if (path.endsWith('/orders')) return route.fulfill({ json: { data: [offline, old], meta: { total: 2, page: 1, limit: 50 } } })
    return route.fulfill({ json: { data: [], meta: { total: 0, page: 1, limit: 50 } } })
  })
  await openBackoffice(page)
  await openTab(page, 'reports', 'orders')
  await page.getByText('INV-T-0001').first().waitFor()
  const main = await page.getByTestId('order-time').allInnerTexts()
  const received = await page.getByTestId('order-received').allInnerTexts()
  check(main[0] === '03 Jan 2026 01:31', `offline order shows the tablet time as the sale time: ${main[0]}`)
  check(main[1] === '03 Jan 2026 09:05', `a row without clientCreatedAt falls back to createdAt: ${main[1]}`)
  check(received.length === 1 && received[0]!.includes('Diterima server 08:46'), `only the offline order shows the server time: ${received.join('|')}`)
  // A sale with point marks: the chip carries the words, the filter "Tanda" asks for it, and the detail says them.
  const words = 'Poin dipakai tanpa konfirmasi server saat transaksi. Saldo poin kurang. Kekurangannya menjadi utang poin pelanggan.'
  const chip = page.getByText('⚠ Diskon').first()
  check((await chip.getAttribute('title')) === words, `the chip has the words: ${await chip.getAttribute('title')}`)
  const asked = page.waitForRequest((r) => r.url().includes('/orders?') && new URL(r.url()).searchParams.get('mark') === 'discount')
  await page.getByLabel('Filter tanda').selectOption('discount')
  await asked
  await page.getByText('INV-T-0001').first().click()
  await page.getByText(words).waitFor()
  return [{ main, received }]
}

/** The check of a marked sale on Transaksi: the way to the open ones, sending, closing while it is sent, and every kind of answer. */
export const boSaleCheck = async (page: ScenarioPage) => {
  const marked = (n: number) => ({
    ...order(n, `INV-M-000${n}`, '2026-01-03T09:00:00+07:00'), outletId: '00000000-0000-4000-8f69-0000000000a1',
    priceWarningReason: 'list_price_differs', total: 1000, subtotal: 1000, amountPaid: 1000,
    items: [{ productId: uuid(900), productName: 'Oud', variantSize: '50ml', price: 1000, listPrice: 100000, quantity: 1, subtotal: 1000, lineNo: 0 }],
  })
  const stored = [1, 2, 3, 4, 5, 6].map(marked) as Array<ReturnType<typeof marked> & { markCheck?: object }>
  const gone = new Set<string>() // rows that left the list
  const unreadable = new Set<string>() // sales that cannot be loaded by id
  const posted: string[] = []
  const loaded = new Set<string>() // sales loaded by id, which the list's own reload never does
  const store = (n: number, checkedByName: string, note: string) => {
    stored[n - 1]!.markCheck = { checkedAt: '2026-01-04T08:30:00+07:00', checkedByName, note }
  }
  let release = () => {}
  const answer = new Promise<void>((resolve) => { release = resolve })

  await page.unrouteAll({ behavior: 'wait' })
  await page.route('http://127.0.0.1:59999/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (await hubRoutes(route, path)) return
    const sent = /\/orders\/([^/]+)\/marks\/check$/.exec(path)
    if (sent) {
      const n = stored.findIndex((o) => o.id === sent[1]) + 1
      const { note } = route.request().postDataJSON() as { note: string }
      posted.push(`${n}:${note}`)
      if (n === 1) { await answer; store(1, 'MV Admin', note) }
      if (n === 2) {
        store(2, 'Rani', 'Sudah dicek lebih dulu')
        return route.fulfill({ status: 409, json: { error: 'Tanda ini sudah dicek oleh Rani. Muat ulang transaksi untuk melihat alasannya.' } })
      }
      if (n === 3) { store(3, 'MV Admin', note); return route.abort('failed') }
      if (n === 4) return route.abort('failed')
      if (n === 5) return route.fulfill({ status: 403, json: { error: 'Tanda ini harus dicek orang lain, bukan kasir transaksi ini atau orang yang memperbaikinya.' } })
      if (n === 6) { gone.add(stored[5]!.id); unreadable.add(stored[5]!.id) }
      return route.fulfill({ json: { data: {} } })
    }
    const one = stored.find((o) => path.endsWith(`/orders/${o.id}`))
    if (one) {
      loaded.add(one.id)
      return unreadable.has(one.id) ? route.fulfill({ status: 500, json: { error: 'internal error' } }) : route.fulfill({ json: { data: one } })
    }
    // As the server does it: a checked sale is no longer among the open ones.
    const open = new URL(route.request().url()).searchParams.get('mark') === 'open'
    const rows = stored.filter((o) => !gone.has(o.id) && !(open && o.markCheck))
    if (path.endsWith('/order-marks/open-count')) return route.fulfill({ json: { data: { openCount: stored.filter((o) => !o.markCheck).length } } })
    if (path.endsWith('/orders')) return route.fulfill({ json: { data: rows, meta: { total: rows.length, page: 1, limit: 50 } } })
    return route.fulfill({ json: { data: [], meta: { total: 0, page: 1, limit: 50 } } })
  })
  await openBackoffice(page)
  // The menu and the chooser give the number, and the chooser leads to all open sales of every date.
  const menu = page.locator('[data-nav-id="reports"]')
  await menu.locator('[aria-label="6 tanda transaksi belum dicek"]').waitFor()
  await navTo(page, 'reports')
  const link = tabItem(page, 'orders')
  await link.getByText('Transaksi (6 belum dicek)').waitFor()
  const first = page.waitForRequest((r) => r.url().includes('/orders?'))
  await link.click()
  const asked = new URL((await first).url()).searchParams
  check(asked.get('mark') === 'open' && !asked.has('dateFrom') && !asked.has('dateTo'), `all open sales are asked for: ${asked}`)
  await page.getByText('INV-M-0001').first().waitFor()
  const strip = page.getByText('transaksi dengan tanda harga atau hadiah belum dicek.')
  check((await strip.count()) === 0, 'no strip where all open ones are shown')
  await page.evaluate(() => {
    const w = window as unknown as { __marks: number }
    w.__marks = 0
    window.addEventListener('mandalika:sale-marks-changed', () => { w.__marks += 1 })
  })
  const events = (n: number) => page.waitForFunction((want) => (window as unknown as { __marks: number }).__marks === want, n)
  const onHeading = () => page.waitForFunction(() => document.activeElement?.tagName === 'H3' && document.activeElement.textContent === 'Pemeriksaan')
  const section = page.getByRole('region', { name: 'Pemeriksaan' })
  const reason = section.getByRole('textbox')
  const send = section.getByRole('button', { name: 'Tandai sudah dicek' })
  const close = page.getByRole('button', { name: 'Tutup rincian' })
  const question = page.getByText('Buang perubahan?')
  const open = async (n: number) => {
    await page.getByText(`INV-M-000${n}`).first().click()
    await reason.waitFor()
  }

  // An empty reason is not sent, and a typed one is asked about before the panel closes.
  await open(1)
  await send.click()
  await section.getByText('Alasan wajib diisi.').waitFor()
  await reason.fill('  Sudah ditanya ke kasir  ')
  await close.click()
  await question.waitFor()
  await page.getByRole('button', { name: 'Lanjut edit' }).click()
  await page.keyboard.press('Escape')
  await question.waitFor()
  await page.getByRole('button', { name: 'Lanjut edit' }).click()
  check(posted.length === 0, `nothing was sent yet: ${posted.join('|')}`)

  // While the check is on its way the panel stays and nothing else starts.
  await send.click()
  await page.getByText('Tombol aktif setelah pemeriksaan selesai dikirim.').waitFor()
  for (const name of ['Tutup rincian', 'Batalkan Transaksi', 'Proses Refund']) {
    check(await page.getByRole('button', { name }).isDisabled(), `${name} is held during the send`)
  }
  await page.getByRole('button', { name: 'Tutup', exact: true }).click()
  await page.keyboard.press('Escape')
  check((await question.count()) === 0 && (await section.count()) === 1, 'closing is ignored while the check is sent')
  release()
  // The sale left the list; the open panel still shows who checked it and why.
  await section.getByText('MV Admin').waitFor()
  await section.getByText('Sudah ditanya ke kasir').waitFor()
  await onHeading()
  await events(1)
  check(posted.join('|') === '1:Sudah ditanya ke kasir', `the trimmed reason was sent once: ${posted.join('|')}`)
  await page.locator('.trx-table').getByText('INV-M-0001').waitFor({ state: 'detached' })
  await section.getByText(/Dicek oleh MV Admin · 04 Jan 2026/).waitFor()
  // The menu number drops with the check, long before it is asked for again.
  await menu.locator('[aria-label="5 tanda transaksi belum dicek"]').waitFor()
  await close.click()
  await section.waitFor({ state: 'detached' })

  // Outside the open ones the strip says how many are left, and leads back to them.
  await page.getByLabel('Filter tanda').selectOption('')
  await page.getByText('5 transaksi dengan tanda harga atau hadiah belum dicek.').waitFor()
  await page.getByText('⚠ Harga').first().waitFor()
  await page.getByText('Harga · dicek').waitFor()
  await page.getByRole('button', { name: 'Tampilkan semua' }).click()
  await strip.waitFor({ state: 'detached' })
  await page.getByText('Harga · dicek').waitFor({ state: 'detached' })

  // Somebody else was first: the message stays beside the check that is now shown.
  await open(2)
  await reason.fill('Alasan saya')
  await send.click()
  await section.getByRole('alert').getByText('sudah dicek oleh Rani').waitFor()
  await section.getByText('Sudah dicek lebih dulu').waitFor()
  await onHeading()
  await events(2)
  check(loaded.has(stored[1]!.id), 'the sale is loaded again after a conflict')
  await close.click()

  // No answer, but the check was stored: the sale is loaded again and nothing says it was not sent.
  await open(3)
  await reason.fill('Jawaban hilang')
  await send.click()
  await section.getByText('Dicek oleh').waitFor()
  await events(3)
  check((await section.getByRole('alert').count()) === 0, 'no error beside a stored check')
  await close.click()

  // No answer and nothing stored: the person is told to look first, and the reason is still there.
  await open(4)
  await reason.fill('Belum sampai')
  await send.click()
  await section.getByRole('alert').getByText('Cek dulu apakah perubahan sudah tersimpan sebelum mengulang.').waitFor()
  await events(4)
  check((await reason.inputValue()) === 'Belum sampai', 'the reason is kept')
  await close.click()
  await question.waitFor()
  await page.getByRole('button', { name: 'Buang perubahan' }).click()

  // Saved, but the sale cannot be loaded again: the form does not come back.
  await open(6)
  await reason.fill('Tersimpan')
  await send.click()
  await section.getByText('Pemeriksaan tersimpan.').waitFor()
  await events(5)
  check((await reason.count()) === 0 && (await send.count()) === 0, 'no form after a saved check')
  await close.click()
  await section.waitFor({ state: 'detached' })

  // A refusal is shown and changes nothing; once the sale is not known to be current the button is held.
  await open(5)
  await reason.fill('Dari yang memperbaiki')
  await send.click()
  await section.getByRole('alert').getByText('harus dicek orang lain').waitFor()
  await onHeading()
  await events(5)
  gone.add(stored[4]!.id)
  unreadable.add(stored[4]!.id)
  await page.getByText('Tombol aktif setelah data terbaru transaksi ini dimuat.').waitFor({ timeout: 30_000 })
  check(await send.isDisabled(), 'nothing is sent from a copy that is not known to be current')
  return [{ posted }]
}
