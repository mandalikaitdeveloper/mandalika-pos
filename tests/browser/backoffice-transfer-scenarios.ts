// Fase D3b: Kirim and Batalkan on a transfer ask first, and a confirm calls the write once with one Idempotency-Key
// (synthetic API, no real backend).
import type { ScenarioPage } from './fixture'
import { deepLink, openBackoffice } from './fixture'
import { BO_SHOT_VIEWPORTS, captureShot } from './shots'

const OUTLET = '00000000-0000-4000-8f6b-0000000000a1'
const TRANSFER_ID = '00000000-0000-4000-8f6b-0000000000d1'
const NUMBER = 'TRF-CONF-1'
const user = { id: 'synthetic-admin', displayName: 'MV Admin', role: 'admin', outletId: null, permissions: [] }
const check = (ok: boolean, msg: string) => { if (!ok) throw new Error(msg) }

type Status = 'draft' | 'in_transit' | 'cancelled' | 'completed'
interface PostCall { action: 'send' | 'cancel' | 'receive'; key: string | null }

const transfer = (status: Status) => ({
  id: TRANSFER_ID, transferNo: NUMBER, status, source: { kind: 'warehouse', id: 'w1', name: 'Gudang Pusat' },
  dest: { kind: 'outlet', id: OUTLET, name: 'MV Outlet' }, createdAt: '2026-01-03T05:00:00Z',
  items: [
    { productId: 'p1', productName: 'Parfum A', variantSize: '30ml', sentQty: 4 },
    { productId: 'p2', productName: 'Parfum B', variantSize: '50ml', sentQty: 3 },
  ],
})
const settings = {
  taxEnabled: true, taxRate: 11, roundingEnabled: false, roundingType: 'none', paymentMethods: [{ id: 'tunai', label: 'Tunai', isEnabled: true, isCash: true }],
  receipt: { headerText: 'Hai', footerText: 'Terima kasih' }, autoOpenShift: false, allowNegativeStock: true, recipesEnabled: false,
  inventoryApprovalRequired: false, splitTenderEnabled: true, documents: { brandName: 'Mandalika' },
}

/** Stateful transfer API: the first `failSends` sends are refused, a cancel answers after `cancelDelayMs`, `setStatus` plays another user. */
async function mockApi(page: ScenarioPage, opts: { failSends?: number; cancelDelayMs?: number } = {}) {
  const calls: PostCall[] = []
  let status: Status = 'draft'
  let sendAttempts = 0
  await page.unrouteAll({ behavior: 'wait' })
  await page.route('http://127.0.0.1:59999/api/v1/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path.includes('/auth/')) return route.fulfill({ json: { data: { access: 'SYNTHETIC-NON-TOKEN', refresh: 'SYNTHETIC-NON-TOKEN', user } } })
    if (path.endsWith('/outlets')) return route.fulfill({ json: { data: [{ id: OUTLET, name: 'MV Outlet', isActive: true, timezone: 'Asia/Jakarta' }] } })
    if (path.endsWith('/settings/app')) return route.fulfill({ json: { data: settings } })
    if (path.endsWith(`/transfers/${TRANSFER_ID}`) && request.method() === 'GET') return route.fulfill({ json: { data: transfer(status) } })
    const write = /\/transfers\/[^/]+\/(send|cancel|receive)$/.exec(path)
    if (write && request.method() === 'POST') {
      const action = write[1] as 'send' | 'cancel' | 'receive'
      calls.push({ action, key: request.headers()['idempotency-key'] ?? null })
      if (action === 'send') {
        sendAttempts += 1
        if (sendAttempts <= (opts.failSends ?? 0)) return route.fulfill({ status: 500, json: { error: 'Gudang tidak merespons (uji)' } })
        status = 'in_transit'
      } else if (action === 'receive') {
        status = 'completed'
      } else {
        if (opts.cancelDelayMs) await new Promise((resolve) => setTimeout(resolve, opts.cancelDelayMs))
        status = 'cancelled'
      }
      return route.fulfill({ json: { data: { ok: true } } })
    }
    return route.fulfill({ json: { data: [], meta: { total: 0, page: 1, limit: 50 } } })
  })
  return { calls, setStatus: (next: Status) => { status = next } }
}

export const transferConfirmFlow = async (page: ScenarioPage) => {
  const results: object[] = []
  const { calls, setStatus } = await mockApi(page, { failSends: 2, cancelDelayMs: 400 })
  await openBackoffice(page)
  await page.evaluate((h) => { location.hash = h }, `#/inventori/transfer/${TRANSFER_ID}`)
  await page.reload()
  await page.getByRole('heading', { name: NUMBER }).waitFor()

  const sendDialog = page.getByRole('alertdialog', { name: `Kirim transfer ${NUMBER}?` })
  const badge = (text: string) => page.getByText(text, { exact: true })

  // (a) Kirim asks first and names what happens to the stock; nothing is sent yet
  await page.getByRole('button', { name: 'Kirim', exact: true }).click()
  await sendDialog.waitFor()
  check((await sendDialog.textContent())?.includes('Stok 7 unit akan keluar dari Gudang Pusat sekarang dan tercatat “Dikirim” sampai MV Outlet menerima.') === true, 'the dialog states the unit count and the source')
  check(calls.length === 0, 'asking sends nothing')
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'b3-transfer-detail', BO_SHOT_VIEWPORTS)
  results.push({ step: 'kirim-asks' })

  // (b) Batal leaves the draft untouched
  await sendDialog.getByRole('button', { name: 'Batal', exact: true }).click()
  await sendDialog.waitFor({ state: 'detached' })
  check(calls.length === 0, 'Batal sends nothing')
  await badge('Draf').first().waitFor()
  check(await page.getByRole('button', { name: 'Kirim', exact: true }).isVisible(), 'the draft still offers Kirim')
  results.push({ step: 'batal-leaves-draft' })

  // (c) a refused send keeps the dialog open with the reason; the retry reuses the same key; closing drops it and a reopen gets a new one
  await page.getByRole('button', { name: 'Kirim', exact: true }).click()
  await sendDialog.waitFor()
  const confirmSend = sendDialog.getByRole('button', { name: 'Kirim transfer', exact: true })
  await confirmSend.click()
  await sendDialog.getByRole('alert').waitFor()
  check((await sendDialog.getByRole('alert').textContent())?.includes('Gudang tidak merespons') === true, 'the refusal shows inside the dialog')
  await confirmSend.click()
  await page.waitForFunction(() => document.querySelectorAll('[role="alertdialog"]').length === 1)
  await sendDialog.getByRole('button', { name: 'Batal', exact: true }).click()
  await sendDialog.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Kirim', exact: true }).click()
  await sendDialog.waitFor()
  await confirmSend.click()
  await sendDialog.waitFor({ state: 'detached' })
  await badge('Dikirim').first().waitFor()
  check(calls.length === 3 && calls.every((c) => c.action === 'send'), `three send attempts, got ${JSON.stringify(calls)}`)
  check(!!calls[0].key && calls[0].key === calls[1].key, 'the retry inside the dialog carries the same Idempotency-Key')
  check(!!calls[2].key && calls[2].key !== calls[0].key, 'a reopened dialog gets a new Idempotency-Key')
  results.push({ step: 'refused-retry-same-key-reopen-new-key' })

  // (d) the transfer changed under the open dialog (another user cancelled it): the confirm refuses and writes nothing
  const cancelDialog = page.getByRole('alertdialog', { name: `Batalkan transfer ${NUMBER}?` })
  await page.getByRole('button', { name: 'Batalkan', exact: true }).click()
  await cancelDialog.waitFor()
  setStatus('cancelled')
  await cancelDialog.getByRole('button', { name: 'Batalkan transfer', exact: true }).click()
  await cancelDialog.getByRole('alert').waitFor()
  check((await cancelDialog.getByRole('alert').textContent())?.includes('Transfer berubah') === true, 'a changed transfer is refused inside the dialog')
  check(calls.filter((c) => c.action === 'cancel').length === 0, 'a changed transfer sends no cancel')
  await cancelDialog.getByRole('button', { name: 'Kembali', exact: true }).click()
  await cancelDialog.waitFor({ state: 'detached' })
  results.push({ step: 'changed-under-dialog-refused' })

  // (e) confirming Batalkan calls the write exactly once, even on a double click, with a key of its own
  setStatus('in_transit')
  await page.reload()
  await page.getByRole('heading', { name: NUMBER }).waitFor()
  await page.getByRole('button', { name: 'Batalkan', exact: true }).click()
  await cancelDialog.waitFor()
  check((await cancelDialog.textContent())?.includes('Stok 7 unit dikembalikan ke Gudang Pusat sekarang.') === true, 'the cancel dialog says the stock returns')
  await cancelDialog.getByRole('button', { name: 'Batalkan transfer', exact: true }).dblclick()
  await cancelDialog.waitFor({ state: 'detached' })
  await badge('Dibatalkan').first().waitFor()
  const cancels = calls.filter((c) => c.action === 'cancel')
  check(cancels.length === 1, `one cancel call, got ${cancels.length}`)
  check(!!cancels[0].key && !calls.some((c) => c.action === 'send' && c.key === cancels[0].key), 'the cancel has a key of its own')
  results.push({ step: 'confirm-once-own-key' })

  // (f) an outlet destination is a forced receipt: it asks first (names the TRF and the units), Batal writes nothing,
  // and the confirm writes once
  setStatus('in_transit')
  await page.reload()
  await page.getByRole('heading', { name: NUMBER }).waitFor()
  await page.getByRole('button', { name: 'Terima paksa', exact: true }).click()
  await page.getByRole('button', { name: 'Konfirmasi Terima', exact: true }).click()
  const forceDialog = page.getByRole('alertdialog', { name: `Terima paksa ${NUMBER}?` })
  await forceDialog.waitFor()
  check((await forceDialog.textContent())?.includes('Stok 7 unit') === true, 'the forced-receipt dialog states the units')
  await forceDialog.getByRole('button', { name: 'Batal', exact: true }).click()
  await forceDialog.waitFor({ state: 'detached' })
  check(calls.filter((c) => c.action === 'receive').length === 0, 'Batal writes nothing')
  await page.getByRole('button', { name: 'Konfirmasi Terima', exact: true }).click()
  await forceDialog.getByRole('button', { name: 'Terima paksa', exact: true }).dblclick()
  await forceDialog.waitFor({ state: 'detached' })
  check(calls.filter((c) => c.action === 'receive').length === 1, 'one receive call')
  results.push({ step: 'forced-receipt-asks-first' })

  await outletManagersPart(page, results)
  await waitingDifferencePart(page, results)
  await sourceStockFailurePart(page, results)
  await createRetryPart(page, results)
  return results
}

// ── A new transfer whose answer is lost is sent again with the same key, and leaving meanwhile says what is known ──

async function createRetryPart(page: ScenarioPage, results: object[]) {
  const posts: Array<{ key: string | null; body: string | null }> = []
  await page.unrouteAll({ behavior: 'wait' })
  await page.route('http://127.0.0.1:59999/api/v1/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path.includes('/auth/')) return route.fulfill({ json: { data: { access: 'SYNTHETIC-NON-TOKEN', refresh: 'SYNTHETIC-NON-TOKEN', user } } })
    if (path.endsWith('/outlets')) return route.fulfill({ json: { data: [{ id: OUTLET, name: 'MV Outlet', isActive: true, timezone: 'Asia/Jakarta' }] } })
    if (path.endsWith('/warehouses')) return route.fulfill({ json: { data: [{ id: 'w1', name: 'Gudang Pusat', isActive: true }] } })
    if (path.endsWith('/settings/app')) return route.fulfill({ json: { data: settings } })
    if (path.endsWith('/transfers/location-stock')) {
      return route.fulfill({ json: { data: [{ productId: 'p1', productName: 'Parfum A', variantSize: '30ml', sku: 'A30', stock: 9 }] } })
    }
    if (path.endsWith(`/transfers/${TRANSFER_ID}`) && request.method() === 'GET') return route.fulfill({ json: { data: transfer('draft') } })
    if (path.endsWith('/transfers') && request.method() === 'POST') {
      posts.push({ key: request.headers()['idempotency-key'] ?? null, body: request.postData() })
      // The first send is booked and its answer is lost.
      if (posts.length === 1) return route.fulfill({ status: 503, json: { error: 'Server sibuk (uji)' } })
      await new Promise((resolve) => setTimeout(resolve, 300))
      return route.fulfill({ status: 201, json: { data: { id: TRANSFER_ID } } })
    }
    return route.fulfill({ json: { data: [], meta: { total: 0, page: 1, limit: 50 } } })
  })
  const fill = async () => {
    await page.getByRole('heading', { name: 'Transfer Baru' }).waitFor()
    await page.getByLabel('Sumber', { exact: true }).selectOption('warehouse:w1')
    await page.getByLabel('Tujuan', { exact: true }).selectOption(`outlet:${OUTLET}`)
    await page.getByLabel('Qty kirim Parfum A 30ml').fill('2')
  }
  const save = page.getByRole('button', { name: 'Simpan Draft', exact: true })
  await page.evaluate((h) => { location.hash = h }, '#/inventori/transfer/baru')
  await page.reload()
  await fill()
  await save.click()
  await page.getByRole('alert').filter({ hasText: 'tekan Simpan Draft lagi' }).waitFor()

  const leave = page.getByRole('alertdialog', { name: 'Buang perubahan?' })
  await page.getByRole('button', { name: 'Kembali ke Transfer' }).click()
  await leave.waitFor()
  check((await leave.textContent())?.includes('Hasil simpan belum pasti: draft ini mungkin sudah tersimpan. Periksa daftar Transfer sebelum membuatnya lagi.') === true, 'leaving says the draft may be saved already')
  await leave.getByRole('button', { name: 'Lanjut edit', exact: true }).click()
  await leave.waitFor({ state: 'detached' })

  await save.click()
  await page.getByRole('heading', { name: NUMBER }).waitFor()
  check((await page.getByRole('alertdialog').count()) === 0, 'a saved draft opens without a question')
  check(posts.length === 2, `two sends, got ${posts.length}`)
  check(!!posts[0].key && posts[0].key === posts[1].key && posts[0].body === posts[1].body, 'the second send carries the same key and entries')

  await page.evaluate((h) => { location.hash = h }, '#/inventori/transfer/baru')
  await fill()
  await save.dblclick()
  await page.getByRole('heading', { name: NUMBER }).waitFor()
  check(posts.length === 3, `a double click sends once, got ${posts.length - 2}`)
  check(!!posts[2].key && posts[2].key !== posts[0].key, 'a new form has a new key')
  results.push({ step: 'create-retry-same-key' })
}

// ── A new transfer whose source stock cannot be read says so, never "no stock", and shows no other source's rows ──

async function sourceStockFailurePart(page: ScenarioPage, results: object[]) {
  let warehouseReads = 0
  await page.unrouteAll({ behavior: 'wait' })
  await page.route('http://127.0.0.1:59999/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    if (path.includes('/auth/')) return route.fulfill({ json: { data: { access: 'SYNTHETIC-NON-TOKEN', refresh: 'SYNTHETIC-NON-TOKEN', user } } })
    if (path.endsWith('/outlets')) return route.fulfill({ json: { data: [{ id: OUTLET, name: 'MV Outlet', isActive: true, timezone: 'Asia/Jakarta' }] } })
    if (path.endsWith('/warehouses')) return route.fulfill({ json: { data: [{ id: 'w1', name: 'Gudang Pusat', isActive: true }] } })
    if (path.endsWith('/settings/app')) return route.fulfill({ json: { data: settings } })
    if (path.endsWith('/transfers/location-stock')) {
      // The warehouse fails once and then answers; the outlet always fails.
      if (url.searchParams.get('kind') === 'warehouse' && ++warehouseReads > 1) {
        return route.fulfill({ json: { data: [{ productId: 'p1', productName: 'Parfum A', variantSize: '30ml', sku: 'A30', stock: 9 }] } })
      }
      return route.fulfill({ status: 500, json: { error: 'internal error (ref t1)' } })
    }
    return route.fulfill({ json: { data: [], meta: { total: 0, page: 1, limit: 50 } } })
  })
  await page.evaluate((h) => { location.hash = h }, '#/inventori/transfer/baru')
  await page.reload()
  const source = page.getByLabel('Sumber', { exact: true })
  await source.selectOption('warehouse:w1')
  const failed = page.getByRole('alert').filter({ hasText: 'Stok sumber gagal dimuat. Terjadi gangguan di server (ref t1).' })
  await failed.waitFor()
  check((await page.getByText('Tidak ada stok di sumber ini.').count()) === 0, 'a failed read is not an empty source')
  await failed.getByRole('button', { name: 'Coba lagi' }).click()
  await page.getByText('Parfum A', { exact: true }).waitFor()
  await source.selectOption(`outlet:${OUTLET}`)
  await failed.waitFor()
  check((await page.getByText('Parfum A', { exact: true }).count()) === 0, 'the rows of the warehouse are gone')
  results.push({ step: 'source-stock-failure-is-not-empty' })
}

// ── Between two outlets: each side gets its own buttons, and a difference waits for a second person ──

const SOURCE = '00000000-0000-4000-8f6b-0000000000b2'
const OTHER = '00000000-0000-4000-8f6b-0000000000c3'
const PAIR_ID = '00000000-0000-4000-8f6b-0000000000d2'
const PAIR = 'TRF-DUA-1'
const WIDTHS = ['bo-1024', 'bo-desktop'] as const

const manager = (id: string, outletId: string) =>
  ({ id, displayName: 'Manajer Uji', role: 'manager', outletId, outletIds: [outletId], allOutlets: false, permissions: ['manage_inventory'] })

interface Pair {
  user: ReturnType<typeof manager>
  status: Status
  waiting: boolean
  refuseSend: boolean
  decisions: Array<{ what: string; key: string | null; body: { requestId: string; note?: string } }>
}

async function mockPair(page: ScenarioPage) {
  const state: Pair = { user: manager('m-source', SOURCE), status: 'draft', waiting: false, refuseSend: false, decisions: [] }
  const pair = () => ({
    id: PAIR_ID, transferNo: PAIR, status: state.status, createdAt: '2026-01-03T05:00:00Z',
    source: { kind: 'outlet', id: SOURCE, name: 'MV Asal Cabang Serpong' }, dest: { kind: 'outlet', id: OUTLET, name: 'MV Tujuan Cabang Bekasi' },
    items: [{ productId: 'p1', productName: 'Parfum A Eau de Parfum', variantSize: '30ml', sentQty: 4 }],
    ...(state.waiting ? { pendingReceive: {
      id: 'req-1', requestedBy: 'u-counter', requestedByName: 'Penghitung', createdBy: 'u-creator', sentBy: 'u-sender',
      requestedAt: '2026-01-03T06:00:00Z', reason: 'Satu botol pecah di jalan',
      items: [{ productId: 'p1', variantSize: '30ml', sentQty: 4, receivedQty: 3 }],
    } } : {}),
  })
  await page.unrouteAll({ behavior: 'wait' })
  await page.route('http://127.0.0.1:59999/api/v1/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path.includes('/auth/')) return route.fulfill({ json: { data: { access: 'SYNTHETIC-NON-TOKEN', refresh: 'SYNTHETIC-NON-TOKEN', user: state.user } } })
    if (path.endsWith('/outlets')) return route.fulfill({ json: { data: [
      { id: OUTLET, name: 'MV Tujuan Cabang Bekasi', isActive: true }, { id: SOURCE, name: 'MV Asal Cabang Serpong', isActive: true }, { id: OTHER, name: 'MV Lain', isActive: true },
    ] } })
    if (path.endsWith('/warehouses')) return route.fulfill({ json: { data: [{ id: 'w1', name: 'Gudang Pusat', isActive: true }] } })
    if (path.endsWith('/settings/app')) return route.fulfill({ json: { data: { ...settings, inventoryApprovalRequired: true } } })
    if (path.endsWith('/inventory/approvals')) {
      const rows = state.waiting ? [{
        type: 'transfer_receive', id: PAIR_ID, number: PAIR, locationType: 'outlet', locationId: OUTLET, locationName: 'MV Tujuan Cabang Bekasi',
        requestedBy: 'u-counter', requestedByName: 'Penghitung', at: '2026-01-03T06:00:00Z', lines: 1, netDelta: -1,
      }] : []
      return route.fulfill({ json: { data: rows, pendingCount: rows.length, meta: { total: rows.length, page: 1, limit: 25 } } })
    }
    if (path.endsWith(`/transfers/${PAIR_ID}`) && request.method() === 'GET') return route.fulfill({ json: { data: pair() } })
    const decision = /\/receive\/(approve|reject)$/.exec(path)
    if (decision && request.method() === 'POST') {
      state.decisions.push({ what: decision[1], key: request.headers()['idempotency-key'] ?? null, body: request.postDataJSON() })
      state.waiting = false
      if (decision[1] === 'approve') state.status = 'completed'
      return route.fulfill({ json: { data: { ok: true } } })
    }
    if (path.endsWith(`/transfers/${PAIR_ID}/send`)) {
      if (state.refuseSend) return route.fulfill({ status: 403, json: { error: 'Hanya outlet asal yang bisa mengirim transfer ini.' } })
      state.status = 'in_transit'
      return route.fulfill({ json: { data: { ok: true } } })
    }
    return route.fulfill({ json: { data: [], meta: { total: 0, page: 1, limit: 50 } } })
  })
  return state
}

const button = (page: ScenarioPage, name: string) => page.getByRole('button', { name, exact: true })

async function openPair(page: ScenarioPage) {
  await openBackoffice(page)
  await deepLink(page, `#/inventori/transfer/${PAIR_ID}`)
  await page.getByRole('heading', { name: PAIR }).waitFor()
}

async function outletManagersPart(page: ScenarioPage, results: object[]) {
  const state = await mockPair(page)

  // (g) the manager of the source sends and takes back, and reads who receives
  await openPair(page)
  await button(page, 'Kirim').waitFor()
  state.refuseSend = true
  await button(page, 'Kirim').click()
  const sendDialog = page.getByRole('alertdialog', { name: `Kirim transfer ${PAIR}?` })
  await sendDialog.getByRole('button', { name: 'Kirim transfer', exact: true }).click()
  await sendDialog.getByText('Hanya outlet asal yang bisa mengirim transfer ini.').waitFor()
  await sendDialog.getByRole('button', { name: 'Batal', exact: true }).click()
  state.status = 'in_transit'
  await openPair(page)
  await page.getByText('Menunggu diterima oleh MV Tujuan Cabang Bekasi.').waitFor()
  check(await button(page, 'Batalkan').isVisible(), 'the source may take the goods back')
  check(await button(page, 'Terima paksa').count() === 0, 'the source does not receive')
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'transfer-sumber', WIDTHS)
  results.push({ step: 'source-manager' })

  // the new transfer form: sources are warehouses and the own outlet; a warehouse sends only to it
  await deepLink(page, '#/inventori/transfer/baru')
  const source = page.getByLabel('Sumber', { exact: true })
  const dest = page.getByLabel('Tujuan', { exact: true })
  await source.locator('option', { hasText: 'MV Asal' }).waitFor({ state: 'attached' })
  check((await source.locator('option').allTextContents()).join('|') === 'Pilih sumber…|Gudang · Gudang Pusat|Outlet · MV Asal Cabang Serpong', 'the covered outlet and the warehouse are the sources')
  await source.selectOption(`warehouse:w1`)
  check((await dest.locator('option').allTextContents()).join('|') === 'Pilih tujuan…|Outlet · MV Asal Cabang Serpong', 'from a warehouse only the covered outlet')
  await page.getByText('Sumber hanya outlet yang Anda kelola atau gudang.').waitFor()
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'transfer-baru', WIDTHS)
  results.push({ step: 'form-offers-covered' })

  // (h) the manager of the destination receives, and reads who sends
  state.user = manager('m-dest', OUTLET)
  state.status = 'draft'
  await openPair(page)
  await page.getByText('Menunggu dikirim oleh MV Asal Cabang Serpong.').waitFor()
  check(await button(page, 'Kirim').count() === 0, 'the destination does not send')
  state.status = 'in_transit'
  await openPair(page)
  await button(page, 'Terima paksa').waitFor()
  check(await button(page, 'Batalkan').count() === 0, 'the destination does not take back what was sent')
  await button(page, 'Terima paksa').click()
  await page.getByLabel(/Qty diterima Parfum A/).fill('3')
  await page.getByText('Selisih perlu disetujui orang lain. Stok masuk setelah disetujui.').waitFor()
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'transfer-terima-selisih', WIDTHS)
  results.push({ step: 'destination-manager' })
}

async function waitingDifferencePart(page: ScenarioPage, results: object[]) {
  const state = await mockPair(page)
  state.status = 'in_transit'
  state.waiting = true

  // (i) the counter reads why, on the transfer and in the queue, and gets no decision
  state.user = manager('u-counter', OUTLET)
  await openPair(page)
  await page.getByText('Anda menghitung penerimaan ini.', { exact: false }).waitFor()
  check(await button(page, 'Batalkan').count() === 0 && await button(page, 'Terima paksa').count() === 0, 'a waiting transfer is neither received nor cancelled')
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'transfer-menunggu', WIDTHS)
  await deepLink(page, '#/persetujuan-stok')
  await button(page, PAIR).click()
  const panel = page.getByRole('dialog')
  await panel.getByText('Anda menghitung penerimaan ini.', { exact: false }).waitFor()
  check(await panel.getByRole('button', { name: 'Setujui', exact: true }).count() === 0, 'no Setujui for the counter')
  check(await panel.getByRole('button', { name: 'Tolak', exact: true }).count() === 0, 'no Tolak for the counter')
  results.push({ step: 'counter-reads-why' })

  // (j) another approver rejects with a note, then approves the next count; each names the count looked at
  state.user = manager('u-approver', OUTLET)
  await openPair(page)
  await button(page, 'Buka Persetujuan Stok').waitFor()
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'transfer-penyetuju', [...WIDTHS, 'bo-phone'])
  await button(page, 'Buka Persetujuan Stok').click()
  await button(page, PAIR).click()
  await panel.getByText('Satu botol pecah di jalan').waitFor()
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'persetujuan-transfer', [...WIDTHS, 'bo-phone'])
  await panel.getByRole('button', { name: 'Tolak', exact: true }).click()
  await panel.getByText('Transfer kembali dalam perjalanan dan dapat diterima ulang.').waitFor()
  await panel.getByLabel('Alasan penolakan').fill('Hitung ulang')
  await panel.getByRole('button', { name: 'Ya, tolak' }).click()
  await page.getByText(`${PAIR} ditolak.`).waitFor()
  state.waiting = true
  await page.reload()
  await button(page, PAIR).click()
  await panel.getByRole('button', { name: 'Setujui', exact: true }).click()
  await panel.getByText('Stok tujuan bertambah sesuai jumlah diterima.').waitFor()
  await panel.getByRole('button', { name: 'Ya, setujui' }).dblclick()
  await page.getByText(`${PAIR} disetujui.`).waitFor()
  const [rejected, approved] = state.decisions
  check(state.decisions.length === 2 && rejected.what === 'reject' && rejected.body.note === 'Hitung ulang' && approved.what === 'approve',
    `one reject and one approve, got ${JSON.stringify(state.decisions)}`)
  check(rejected.body.requestId === 'req-1' && approved.body.requestId === 'req-1' && !!approved.key && approved.key !== rejected.key, 'each decision names the count and has its own key')
  results.push({ step: 'approver-rejects-and-approves' })
}
