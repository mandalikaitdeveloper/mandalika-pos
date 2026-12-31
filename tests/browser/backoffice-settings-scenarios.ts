// Pengaturan save bar, leave guard and merge-on-save (D1-P). Synthetic API, no real backend.
import type { ScenarioPage } from './fixture'
import { openBackoffice, navTo, openTab, navItem, clickTab } from './fixture'
import { BO_SHOT_VIEWPORTS, captureShot } from './shots'

const OUTLET = '00000000-0000-4000-8f6a-0000000000a1'
const user = { id: 'synthetic-admin', displayName: 'MV Admin', role: 'admin', outletId: null, permissions: [] }
const check = (ok: boolean, msg: string) => { if (!ok) throw new Error(msg) }
const METHODS = [
  { id: 'tunai', label: 'Tunai', isEnabled: true, isCash: true },
  { id: 'qris', label: 'QRIS', isEnabled: true, isCash: false },
]
const SAVE_BAR = '[data-testid="save-bar"]'
const SAVED = 'Pengaturan disimpan · tablet mengambilnya saat sinkron berikutnya'

export const settingsGuardFlow = async (page: ScenarioPage) => {
  const results: object[] = []
  const puts: Array<Record<string, unknown>> = []
  const gets: string[] = []
  const outlet = { id: OUTLET, name: 'MV Outlet', code: 'MV', isActive: true, timezone: 'Asia/Makassar', leadTimeDays: 7 }
  const locationWrites: Record<string, unknown>[] = []
  let failTabletRefresh = false
  const tablet = { outletId: OUTLET, outletName: 'MV Outlet', nativeVersionCode: 14, lastUserName: 'Rina',
    status: 'behind', latestVersion: '2.30.0', latestIsPilot: true, appVersion: 'builtin', versionSeenAt: '2026-12-15T18:00:00Z', lastSeenAt: '2026-12-15T18:00:00Z' }
  const server: Record<string, unknown> = {
    taxEnabled: true, taxRate: 11, roundingEnabled: false, roundingType: 'none', paymentMethods: METHODS,
    receipt: { headerText: 'Hai', footerText: 'Terima kasih' }, autoOpenShift: false, allowNegativeStock: true,
    recipesEnabled: false, inventoryApprovalRequired: false, splitTenderEnabled: true, documents: { brandName: 'Mandalika' },
  }
  // Tablet updates: the release list and the pilot outlet, admin only.
  const pilotOutlet = { ...outlet, id: '00000000-0000-4000-8f6a-0000000000a2', name: 'MV Pilot Dua', code: 'P2' }
  let twoOutlets = false
  let withdrawnTablet = false
  const release = (id: string, version: string, status: string, next: string | null = null) => ({ nextOpenVersion: next, nextPilotVersion: next, id, version, nativeVersionCode: 14, status, releaseType: 'test',
    size: 1000, checksum: 'e33990cbfdf31e2826600a32b982739980c305c8ae009aada61eb653b0480c13', commitSha: '1d1896e9f581b92c5c38265dc097cf5d9ef27163',
    createdAt: '2026-12-15T18:00:00Z', createdByName: 'MV Admin', openedAt: null, openedByName: null, withdrawnAt: null, withdrawnByName: null })
  const releases = [release('r-pilot', '2.30.0', 'pilot', '2.29.0'),
    { ...release('r-open', '2.29.0', 'open', '2.28.0'), nextPilotVersion: '2.28.1' },
    release('r-replaced', '2.28.0', 'replaced'), release('r-withdrawn', '2.27.0', 'withdrawn')]
  const releaseWrites: string[] = []
  let pilotChoice: string | null = OUTLET
  let refusePilot = false
  let releaseReads = 0
  const pilotWrites: unknown[] = []
  const releaseList = () => ({ data: { bucket: 'mv-bucket', pilotOutletId: pilotChoice,
    pilotOutletName: pilotChoice && (pilotChoice === OUTLET ? outlet.name : pilotOutlet.name), releases } })
  // Another admin saves a new tax rate between this tab's load and its save: the next cache-bypassing GET sees it.
  let otherAdminTaxRate: number | null = null

  await page.unrouteAll({ behavior: 'wait' })
  await page.route('http://127.0.0.1:59999/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.pathname.includes('/auth/')) return route.fulfill({ json: { data: { access: 'SYNTHETIC-NON-TOKEN', refresh: 'SYNTHETIC-NON-TOKEN', user } } })
    if (url.pathname.endsWith('/outlets')) return route.fulfill({ json: { data: twoOutlets ? [outlet, pilotOutlet] : [outlet] } })
    if (url.pathname.includes('/ota/')) {
      if (req.method() === 'GET') { releaseReads++; return route.fulfill({ json: releaseList() }) }
      if (url.pathname.endsWith('/pilot-outlet')) {
        if (refusePilot) return route.fulfill({ status: 409, json: { error: 'Outlet ini tidak aktif.' } })
        pilotWrites.push(req.postDataJSON())
        pilotChoice = (req.postDataJSON() as { outletId: string }).outletId
        return route.fulfill({ json: releaseList() })
      }
      releaseWrites.push(`${req.method()} ${url.pathname.slice(url.pathname.indexOf('/ota/'))}`)
      if (url.pathname.endsWith('/withdraw')) return route.fulfill({ status: 409, json: { error: 'Rilis ini sudah ditarik.' } })
      if (url.pathname.endsWith('/r-pilot/open')) { releases[0].status = 'open'; releases[1].status = 'replaced' }
      return route.fulfill({ json: releaseList() })
    }
    if (url.pathname.endsWith('/outlets/' + OUTLET) && req.method() === 'PUT') {
      locationWrites.push(req.postDataJSON())
      if (locationWrites.length === 1) return route.fulfill({ status: 503, json: { error: 'Koneksi gagal' } })
      Object.assign(outlet, locationWrites.at(-1))
      return route.fulfill({ json: { data: outlet } })
    }
    if (url.pathname.endsWith('/giveaway')) return route.fulfill({ json: { data: { configured: false } } })
    if (url.pathname.endsWith('/pos/devices')) {
      check(req.method() === 'GET', 'tablet monitoring is read-only')
      if (failTabletRefresh) return route.fulfill({ status: 503, json: { error: 'Koneksi terputus' } })
      return route.fulfill({ json: { data: {
        summary: { activeCount: 1, upToDateCount: 0, releases: [{ nativeVersionCode: 14, version: '2.30.0' }] },
        devices: [{ ...tablet, deviceId: 'd1', code: 'AA', active: true, attention: 'queue', attentionCounted: true, queueCount: 3 },
          ...(withdrawnTablet ? [{ ...tablet, deviceId: 'd3', code: 'CC', active: true, appVersion: '99.0.0', latestVersion: null, latestIsPilot: undefined }] : []),
          { ...tablet, deviceId: 'd2', code: 'BB', active: false }],
      } } })
    }
    if (url.pathname.endsWith('/settings/app')) {
      if (req.method() === 'PUT') {
        puts.push(JSON.parse(req.postData() ?? '{}') as Record<string, unknown>)
        Object.assign(server, puts[puts.length - 1])
        return route.fulfill({ json: { data: { ok: true } } })
      }
      gets.push(url.search)
      if (url.search.includes('_=') && otherAdminTaxRate !== null) { server.taxRate = otherAdminTaxRate; otherAdminTaxRate = null }
      return route.fulfill({ json: { data: server } })
    }
    return route.fulfill({ json: { data: [], meta: { total: 0, page: 1, limit: 50 } } })
  })
  await openBackoffice(page)
  await navTo(page, 'settings')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const panel = page.getByRole('dialog')
  const saveOutlet = panel.getByRole('button', { name: 'Simpan outlet' })
  await page.getByLabel('Cari outlet', { exact: true }).fill('MV')
  await button('Edit outlet MV Outlet').click()
  const days = panel.getByLabel('Lead time (hari)')
  await days.fill('61')
  await saveOutlet.click()
  await panel.getByText('Lead time harus 1–60 hari.').waitFor()
  await days.fill('9')
  await page.keyboard.press('Escape')
  await button('Lanjut edit').click()
  check(await days.inputValue() === '9' && !locationWrites.length, 'cancel discard preserves the unsaved outlet')
  await saveOutlet.click()
  await panel.getByRole('alert').filter({ hasText: 'Koneksi gagal' }).waitFor()
  check(await days.inputValue() === '9', 'failed PUT preserves the outlet draft')
  await saveOutlet.click()
  await panel.waitFor({ state: 'detached' })
  check(locationWrites.length === 2 && outlet.leadTimeDays === 9 && locationWrites[1].timezone === 'Asia/Makassar', 'retry keeps timezone and writes lead time')
  const status = page.getByRole('switch', { name: 'Status outlet MV Outlet' })
  await status.click()
  await button('Batal').click()
  check(locationWrites.length === 2, 'no write on cancelled deactivation')
  await status.click()
  await button('Ya, nonaktifkan').click()
  await page.getByRole('switch', { name: 'Status outlet MV Outlet', checked: false }).waitFor()
  check(locationWrites.length === 3 && !('leadTimeDays' in locationWrites[2]) && puts.length === 0, 'status preserves lead time and never saves global settings')
  await clickTab(page, 'tabletPos')
  const viewport = page.viewportSize()!
  const warning = page.getByText('1 tablet perlu dicek. Tablet ini mungkin masih menyimpan data yang belum terkirim.')
  await warning.waitFor()
  await page.getByLabel('1 tablet perlu dicek', { exact: true }).waitFor({ state: 'attached' })
  await page.getByRole('tab', { name: /^Tablet POS \(1\)/ }).waitFor()
  if (process.env.A34C_RUN_DIR) {
    await warning.scrollIntoViewIfNeeded()
    await captureShot(page, 'tablet-perlu-dicek', ['bo-1024', 'bo-desktop'])
  }
  await page.getByRole('table', { name: 'Tablet POS' }).getByRole('button', { name: /Terminal AA/ }).click()
  await panel.getByText('Data belum terkirim').scrollIntoViewIfNeeded()
  check((await panel.innerText()).includes('jangan hapus aplikasinya'), 'the detail says what to do with a tablet that holds data')
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'tablet-detail-antrean', ['bo-1024', 'bo-desktop'])
  await button('Tutup detail').click()
  await panel.waitFor({ state: 'detached' })
  await page.setViewportSize({ width: 390, height: 844 })
  await button('Status · Semua (2)').click()
  await button('Tertinggal (1)').click()
  const table = page.getByRole('table', { name: 'Tablet POS' })
  check(await table.locator('tbody tr').count() === 1, 'inactive device excluded from behind')
  await table.getByRole('button', { name: /Terminal AA/ }).click()
  await panel.getByText('16 Des 2026 · 01:00 WIB').first().waitFor()
  await panel.getByText('Bawaan APK').waitFor()
  await page.keyboard.press('Escape')
  await button('Status · Tertinggal (1)').waitFor()
  failTabletRefresh = true
  await button('Muat ulang').click()
  await page.getByText(/Daftar masih menampilkan data terakhir/).waitFor()
  check(await table.getByText('Bawaan APK').isVisible(), 'failed refresh keeps rows')
  failTabletRefresh = false
  await button('Coba lagi').click()
  await page.getByText(/Daftar masih menampilkan data terakhir/).waitFor({ state: 'detached' })
  check(await page.locator(SAVE_BAR).count() === 0 && puts.length === 0, 'tablet filters and detail never touch settings')
  await page.setViewportSize(viewport)

  // Tablet updates: an open release is asked first and sends one request; a refusal stays in its dialog.
  withdrawnTablet = true
  twoOutlets = true
  await clickTab(page, 'locations')
  await clickTab(page, 'tabletPos')
  const releaseTable = page.getByRole('table', { name: 'Rilis aplikasi' })
  await releaseTable.getByText('Uji di outlet pilot').waitFor()
  await page.getByText('Rilis uji 2.30.0, khusus outlet pilot. Aplikasi lama yang belum mengirim outlet menunggu sampai rilis dibuka untuk semua.').waitFor()
  await page.getByText('Versi ini sudah ditarik. Belum ada pengganti.').waitFor()
  const shots = ['bo-1024', 'bo-desktop'] as const
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'tablet-pos-atas', shots)
  if (process.env.A34C_RUN_DIR) {
    const size = page.viewportSize()!
    for (const width of [1024, 1440]) {
      await page.setViewportSize({ width, height: width === 1024 ? 768 : 900 })
      await releaseTable.scrollIntoViewIfNeeded()
      await page.screenshot({ path: `${process.env.A34C_RUN_DIR}/shots/rilis-aplikasi@${width}.png` })
    }
    await page.setViewportSize(size)
  }
  const alert = page.getByRole('alertdialog')
  await page.getByLabel('Outlet pilot', { exact: true }).selectOption(pilotOutlet.id)
  await alert.getByText('Versi 2.30.0 yang sedang diuji langsung ditawarkan ke tablet di MV Pilot Dua.').waitFor()
  await alert.getByRole('button', { name: 'Batal' }).click()
  check(releaseWrites.length === 0 && await page.getByLabel('Outlet pilot', { exact: true }).inputValue() === OUTLET, 'cancel keeps the pilot outlet')
  await releaseTable.getByRole('button', { name: 'Tarik versi 2.29.0, APK 14' }).click()
  await alert.getByText(`Tablet lain dengan APK 14 ditawari versi 2.28.0 sebagai gantinya. Tablet lain di ${outlet.name} ditawari versi 2.28.1.`).waitFor()
  const confirmWithdraw = alert.getByRole('button', { name: 'Tarik rilis' })
  check(/bg-danger-solid/.test(await confirmWithdraw.getAttribute('class') ?? ''), 'withdrawing is shown as a danger action')
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'rilis-tarik', ['bo-1024'])
  await confirmWithdraw.click()
  await alert.getByText('Rilis ini sudah ditarik.').waitFor()
  await alert.getByRole('button', { name: 'Batal' }).click()
  await releaseTable.getByRole('button', { name: 'Buka untuk semua: versi 2.30.0, APK 14' }).click()
  await alert.getByRole('heading', { name: 'Buka versi 2.30.0 untuk semua tablet?' }).waitFor()
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'rilis-buka', ['bo-1024'])
  const readsBeforeOpen = releaseReads
  await alert.getByRole('button', { name: 'Buka untuk semua', exact: true }).click()
  await page.getByText('Versi 2.30.0 dibuka untuk semua tablet.').waitFor()
  check(releaseReads > readsBeforeOpen, 'the list is read again before the change is confirmed')
  await releaseTable.getByRole('button', { name: 'Buka untuk semua: versi 2.30.0, APK 14' }).waitFor({ state: 'detached' })
  check(releaseWrites.join() === 'POST /ota/releases/r-open/withdraw,POST /ota/releases/r-pilot/open', `release writes: ${releaseWrites.join()}`)
  // With nothing in the pilot the outlet is saved without a question; a refusal is still shown.
  const pilotSelect = page.getByLabel('Outlet pilot', { exact: true })
  refusePilot = true
  await pilotSelect.selectOption(pilotOutlet.id)
  await page.getByText('Outlet ini tidak aktif.').waitFor()
  check(await alert.count() === 0 && pilotWrites.length === 0, 'no question while nothing is in the pilot')
  refusePilot = false
  // A move while a release is in the pilot, then a first choice: each sends the outlet that was picked.
  releases[0].status = 'pilot'
  for (const [before, title, confirm] of [
    [OUTLET, 'Pindahkan outlet pilot ke MV Pilot Dua?', 'Pindahkan'],
    [null, 'Jadikan MV Pilot Dua outlet pilot?', 'Jadikan pilot'],
  ] as const) {
    pilotChoice = before
    await clickTab(page, 'locations')
    await clickTab(page, 'tabletPos')
    await releaseTable.getByText('Uji di outlet pilot').waitFor()
    await pilotSelect.selectOption(pilotOutlet.id)
    await alert.getByRole('heading', { name: title }).waitFor()
    await alert.getByRole('button', { name: confirm, exact: true }).click()
    await alert.waitFor({ state: 'detached' })
    check(await pilotSelect.inputValue() === pilotOutlet.id, 'the screen shows the saved pilot outlet')
  }
  check(JSON.stringify(pilotWrites) === JSON.stringify([{ outletId: pilotOutlet.id }, { outletId: pilotOutlet.id }]), `pilot writes: ${JSON.stringify(pilotWrites)}`)
  check(await page.locator(SAVE_BAR).count() === 0 && puts.length === 0, 'releases save by themselves, never through the settings')
  results.push({ step: 'tablet-releases' })
  await clickTab(page, 'transaksi')

  // (0) opening the screen is not a change
  const tax = page.locator('input[type="number"]').first()
  await tax.waitFor()
  check((await tax.inputValue()) === '11', 'loaded tax rate')
  await page.getByRole('switch', { name: 'Bayar terpisah', exact: true }).waitFor()
  check((await page.locator(SAVE_BAR).count()) === 0, 'no save bar on open')
  results.push({ step: 'no-bar-on-open' })

  // (a) an edit shows the bar and the dirty cues; the sidebar asks first
  await page.getByRole('switch', { name: 'Cetak struk otomatis', exact: true }).click()
  await page.getByText('1 perubahan belum disimpan').waitFor()
  check((await page.locator('[data-dirty="true"]').count()) >= 1, 'tab dot shown')
  check((await page.locator('[data-changed="true"]').count()) >= 1, 'card cue shown')
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'b1-pengaturan', BO_SHOT_VIEWPORTS)
  await navTo(page, 'dashboard')
  await page.getByRole('heading', { name: 'Simpan perubahan Pengaturan?' }).waitFor()
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'b1-keluar-pengaturan', BO_SHOT_VIEWPORTS)
  await page.getByRole('button', { name: 'Tetap di sini', exact: true }).click()
  check((await page.getByRole('switch', { name: 'Cetak struk otomatis', exact: true }).getAttribute('aria-checked')) === 'true', 'stay keeps the edit')
  await page.getByText('1 perubahan belum disimpan').waitFor()
  await navTo(page, 'dashboard')
  await page.getByRole('button', { name: 'Buang perubahan', exact: true }).click()
  await navItem(page, 'settings').waitFor()
  await page.getByRole('heading', { name: 'Simpan perubahan Pengaturan?' }).waitFor({ state: 'detached' })
  check(puts.length === 0, 'nothing saved by the guard')
  results.push({ step: 'leave-guard' })

  // (b) stale merge: the server moved taxRate; our PUT carries the fresh rate plus only our own edit
  await openTab(page, 'settings', 'transaksi')
  await page.getByRole('switch', { name: 'Cetak struk otomatis', exact: true }).click()
  otherAdminTaxRate = 7
  const getsBefore = gets.length
  await page.getByRole('button', { name: 'Simpan perubahan', exact: true }).click()
  await page.getByText(SAVED).waitFor()
  check(puts.length === 1, `one save, got ${puts.length}`)
  const put = puts[0]
  check(put.taxRate === 7, `PUT carries the fresh taxRate, got ${String(put.taxRate)}`)
  check((put.receipt as Record<string, unknown>).autoPrint === true, 'PUT carries the edited receipt field')
  for (const k of ['recipesEnabled', 'inventoryApprovalRequired', 'documents', 'splitTenderEnabled']) check(!(k in put), `untouched present-only key ${k} is absent from the PUT`)
  check(gets.slice(getsBefore).filter((q) => q.includes('_=')).length >= 2, 'a fresh GET before and after the PUT')
  check((await tax.inputValue()) === '7', 'screen re-baselined to the fresh tax rate')
  check((await page.getByText('perubahan belum disimpan').count()) === 0, 'no pending changes after save')
  results.push({ step: 'stale-merge', body: put })

  // (c) the screen is in the URL: a reload stays on Pengaturan
  const hashNow = () => page.evaluate(() => location.hash)
  check((await hashNow()) === '#/pengaturan/transaksi', `hash is #/pengaturan/transaksi, got ${await hashNow()}`)
  await page.reload()
  await navItem(page, 'settings').waitFor()
  check((await navItem(page, 'settings').getAttribute('aria-current')) === 'page', 'reload keeps Pengaturan active')
  results.push({ step: 'reload-keeps-screen' })

  // (d) browser Back is guarded too: refused puts the hash back and keeps the edit, allowed leaves.
  // The previous entry must be another screen (Back between Pengaturan's own tabs is not a leave, see BO-ROUTE-GUARD).
  await navTo(page, 'dashboard')
  await page.evaluate(() => { location.hash = '#/pengaturan/transaksi' })
  await page.locator('input[type="number"]').first().waitFor()
  await page.getByRole('switch', { name: 'Cetak struk otomatis', exact: true }).click()
  await page.getByText('1 perubahan belum disimpan').waitFor()
  await page.goBack()
  await page.getByRole('heading', { name: 'Simpan perubahan Pengaturan?' }).waitFor()
  check((await hashNow()) === '#/pengaturan/transaksi', 'refused Back puts the hash back while asking')
  await page.getByRole('button', { name: 'Tetap di sini', exact: true }).click()
  check((await hashNow()) === '#/pengaturan/transaksi', 'hash still #/pengaturan/transaksi after Tetap di sini')
  check((await page.getByRole('switch', { name: 'Cetak struk otomatis', exact: true }).getAttribute('aria-checked')) === 'false', 'refused Back keeps the edit (the saved value was on, the edit turned it off)')
  await page.goBack()
  await page.getByRole('button', { name: 'Buang perubahan', exact: true }).click()
  await page.getByRole('heading', { name: 'Simpan perubahan Pengaturan?' }).waitFor({ state: 'detached' })
  check((await navItem(page, 'dashboard').getAttribute('aria-current')) === 'page', 'allowed Back lands on the previous screen')
  check(puts.length === 1, 'Back guard saved nothing')
  results.push({ step: 'back-guard' })

  // (e) Ingredient links follow the saved flag. A draft can be cancelled without a write.
  await openTab(page, 'settings', 'recipe')
  const recipe = page.getByRole('switch', { name: 'Aktifkan modul Resep & Bahan' })
  const ingredients = page.locator('a[href="#/inventori/bahan/daftar"]')
  await recipe.waitFor()
  check(await recipe.getAttribute('aria-checked') === 'false' && !(await ingredients.count()), 'module starts off')
  await recipe.click()
  check(!(await ingredients.count()), 'draft activation cannot open gated endpoints')
  await button('Batalkan perubahan').click()
  check(puts.length === 1 && await recipe.getAttribute('aria-checked') === 'false', 'discard leaves flag untouched')
  await recipe.click()
  await button('Simpan perubahan').click()
  await ingredients.waitFor()
  check(puts.length === 2 && puts[1].recipesEnabled === true && !('inventoryApprovalRequired' in puts[1]), 'save only the changed optional flag')
  await page.reload()
  await ingredients.waitFor()
  await recipe.click()
  await page.getByText(/Data yang sudah ada tetap tersimpan/).waitFor()
  await button('Simpan perubahan').click()
  await page.getByText('Pengaturan disimpan.', { exact: true }).waitFor()
  check(puts.length === 3 && puts[2].recipesEnabled === false && !(await ingredients.count()), 'saved deactivation removes ingredient links')
  results.push({ step: 'recipe-toggle' })
  return results
}
