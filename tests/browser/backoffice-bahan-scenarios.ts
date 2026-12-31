// Fase D5b: Bahan Daftar as a DataTable whose category filter is a SERVER parameter (categoryId), so it covers every matching
// ingredient across pages, not just the rows of one page; plus the delete question (usage block, refusal reason). Synthetic API.
import type { ScenarioPage } from './fixture'
import { openBackoffice, deepLink, navItem } from './fixture'
import { BO_SHOT_VIEWPORTS, captureShot } from './shots'

const OUTLET = '00000000-0000-4000-8f6b-0000000000a1'
const CAT_OIL = '00000000-0000-4000-8f6b-0000000000c1'
const CAT_BOTTLE = '00000000-0000-4000-8f6b-0000000000c2'
const WAREHOUSE = '00000000-0000-4000-8f6b-0000000000d1'
const user = { id: 'synthetic-admin', displayName: 'MV Admin', role: 'admin', outletId: null, permissions: [] }
const check = (ok: boolean, msg: string) => { if (!ok) throw new Error(msg) }
const ingId = (n: number) => `00000000-0000-4000-8f6b-${String(n).padStart(12, '0')}`
const OILS = 60
const BOTTLES = 30
const REFUSAL = 'bahan masih punya stok sehingga tidak bisa dihapus'

const settings = {
  taxEnabled: true, taxRate: 11, roundingEnabled: false, roundingType: 'none', paymentMethods: [{ id: 'tunai', label: 'Tunai', isEnabled: true, isCash: true }],
  receipt: { headerText: 'Hai', footerText: 'Terima kasih' }, autoOpenShift: false, allowNegativeStock: true, recipesEnabled: true,
  inventoryApprovalRequired: false, splitTenderEnabled: true, documents: { brandName: 'Mandalika' },
}

interface MockIngredient { id: string; name: string; unit: string; sku: string; categoryId: string; categoryName: string; isActive: boolean; createdAt: string }
interface Call { method: string; path: string; query: Record<string, string> }
interface Receipt { key: string; body: string }
interface State { all: MockIngredient[]; calls: Call[]; failDelete: boolean; failStock: boolean; receipts: Receipt[]; answer: Promise<void> }

// Minyak 001..060 in the oil category, Botol 061..090 in the bottle category, interleaved by id so a page of the unfiltered list
// holds both kinds (a client-side category filter over one page would then drop rows that exist on other pages).
const makeIngredients = (): MockIngredient[] =>
  Array.from({ length: OILS + BOTTLES }, (_, i) => {
    const oil = i % 3 !== 2
    return {
      id: ingId(i + 1), name: `${oil ? 'Minyak' : 'Botol'} ${String(i + 1).padStart(3, '0')}`, unit: oil ? 'ml' : 'pcs', sku: '',
      categoryId: oil ? CAT_OIL : CAT_BOTTLE, categoryName: oil ? 'Minyak' : 'Botol', isActive: true, createdAt: '2026-01-03T05:00:00Z',
    }
  })

async function mockApi(page: ScenarioPage, state: State) {
  await page.unrouteAll({ behavior: 'wait' })
  await page.route('http://127.0.0.1:59999/api/v1/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const path = url.pathname.replace('/api/v1', '')
    const query = Object.fromEntries(url.searchParams)
    const method = req.method()
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value })
    if (path.includes('/auth/')) return json({ data: { access: 'SYNTHETIC-NON-TOKEN', refresh: 'SYNTHETIC-NON-TOKEN', user } })
    if (path === '/outlets') return json({ data: [{ id: OUTLET, name: 'MV Outlet', isActive: true, timezone: 'Asia/Jakarta' }] })
    if (path === '/settings/app') return json({ data: settings })
    if (path === '/ingredient-categories') return json({ data: [{ id: CAT_OIL, name: 'Minyak', createdAt: '2026-01-01T00:00:00Z' }, { id: CAT_BOTTLE, name: 'Botol', createdAt: '2026-01-01T00:00:00Z' }] })
    if (path === '/ingredients' && method === 'GET') {
      state.calls.push({ method, path, query })
      const rows = state.all.filter((i) => (!query.categoryId || i.categoryId === query.categoryId) && (!query.q || i.name.toLowerCase().includes(query.q.toLowerCase())))
      const pageNo = Number(query.page) || 1
      const limit = Number(query.limit) || 50
      return json({ data: rows.slice((pageNo - 1) * limit, pageNo * limit), meta: { total: rows.length, page: pageNo, limit } })
    }
    if (path === '/inventory/ingredient-overview') return json({ locations: [{ kind: 'warehouse', id: WAREHOUSE, name: 'MV Gudang' }], rows: [] })
    // Inventori shows Stok until the settings say the Bahan tab is there.
    if (path === '/inventory/overview') return json({ locations: [], rows: [] })
    if (path === '/inventory/ingredient-location-stock') {
      if (state.failStock) return json({ error: 'internal error (ref b1)' }, 500)
      return json({ data: [{ ingredientId: ingId(1), name: 'Minyak 001', unit: 'ml', qty: 500 }] })
    }
    if (path === '/warehouses') return json({ data: [{ id: WAREHOUSE, name: 'MV Gudang', isActive: true }] })
    if (path === '/inventory/ingredient-goods-receipt' && method === 'POST') {
      state.receipts.push({ key: req.headers()['idempotency-key'] ?? '', body: req.postData() ?? '' })
      // The first answer waits for the scenario and is then lost on the way back, the second is refused before the key is
      // looked at; every later send succeeds.
      if (state.receipts.length === 1) {
        await state.answer
        return json({ error: 'layanan tidak tersedia' }, 503)
      }
      if (state.receipts.length === 2) return json({ error: 'rate limit exceeded' }, 429)
      return json({ data: { id: ingId(999) } }, 201)
    }
    const usage = path.match(/^\/ingredients\/(.+)\/usage$/)
    if (usage) {
      const linked = usage[1] === ingId(1)
      return json({ variants: linked ? [{ productName: 'Parfum Uji', variantSize: '30 ml' }] : [] })
    }
    const one = path.match(/^\/ingredients\/(.+)$/)
    if (one && method === 'DELETE') {
      state.calls.push({ method, path, query })
      if (state.failDelete) return json({ error: REFUSAL }, 409)
      state.all = state.all.filter((i) => i.id !== one[1])
      return json({ data: { ok: true } })
    }
    return json({ data: [], meta: { total: 0, page: 1, limit: 50 } })
  })
}

const hashOf = (page: ScenarioPage) => page.evaluate(() => location.hash)

export const bahanDaftarFlow = async (page: ScenarioPage) => {
  const results: object[] = []
  let answer = () => {}
  const state: State = { all: makeIngredients(), calls: [], failDelete: true, failStock: true, receipts: [], answer: new Promise<void>((resolve) => { answer = resolve }) }
  await mockApi(page, state)
  await openBackoffice(page)
  await navItem(page, 'dashboard').waitFor()
  const lastList = () => state.calls.filter((c) => c.method === 'GET' && c.path === '/ingredients').pop()
  const table = page.getByRole('table', { name: 'Daftar bahan' })
  const rowNames = async () => (await table.getByRole('row').allInnerTexts()).filter((t) => /^(Minyak|Botol) \d{3}/.test(t.trim())).map((t) => t.trim().slice(0, 10))

  // (a) the category is a server filter: 60 oils span three pages of 25, and every page carries categoryId
  await deepLink(page, `#/inventori/bahan/daftar?kategori=${CAT_OIL}`)
  await table.getByText('Minyak 001', { exact: true }).waitFor()
  check(lastList()?.query.categoryId === CAT_OIL && lastList()?.query.page === '1', `page 1 carries categoryId: ${JSON.stringify(lastList()?.query)}`)
  check((await page.getByText(new RegExp(`dari ${OILS}$`)).count()) === 1, `the total is the whole category (${OILS}), not one page`)
  check((await rowNames()).length === 25 && (await rowNames()).every((n) => n.startsWith('Minyak')), `25 oil rows, got ${(await rowNames()).join(',')}`)
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'b3-bahan-daftar', BO_SHOT_VIEWPORTS)
  results.push({ step: 'category-is-a-server-filter' })

  // (b) the next pages stay inside the category: page 3 holds the last 10 oils, no bottle
  await page.getByRole('button', { name: /Berikutnya/ }).click()
  await table.getByText('Minyak 038', { exact: false }).waitFor()
  check(lastList()?.query.categoryId === CAT_OIL && lastList()?.query.page === '2', `page 2 carries categoryId: ${JSON.stringify(lastList()?.query)}`)
  await page.getByRole('button', { name: /Berikutnya/ }).click()
  await page.locator('nav[aria-label="Halaman"] [aria-current="page"]', { hasText: /^3$/ }).waitFor()
  // The page indicator changes before the server returns the new rows.
  await table.getByText('Minyak 076', { exact: true }).waitFor()
  check(lastList()?.query.categoryId === CAT_OIL && lastList()?.query.page === '3', 'page 3 carries categoryId')
  const lastPage = await rowNames()
  check(lastPage.length === 10 && lastPage.every((n) => n.startsWith('Minyak')), `page 3 holds the last 10 oils, got ${lastPage.join(',')}`)
  results.push({ step: 'later-pages-keep-the-category' })

  // (c) changing the category returns to page 1 and the URL carries it; a reload restores the filter and the request
  await page.getByLabel('Kategori', { exact: true }).selectOption(CAT_BOTTLE)
  await page.getByText(new RegExp(`dari ${BOTTLES}$`)).waitFor()
  check(!(await hashOf(page)).includes('hal='), `a new category returns to page 1, got ${await hashOf(page)}`)
  check(lastList()?.query.categoryId === CAT_BOTTLE && lastList()?.query.page === '1', `the request switches category: ${JSON.stringify(lastList()?.query)}`)
  await page.reload()
  await page.getByText(new RegExp(`dari ${BOTTLES}$`)).waitFor()
  check((await page.getByLabel('Kategori', { exact: true }).inputValue()) === CAT_BOTTLE, 'a reload restores the category select')
  check(lastList()?.query.categoryId === CAT_BOTTLE, 'a reload restores the request')
  await page.getByLabel('Kategori', { exact: true }).selectOption('')
  await page.getByText(new RegExp(`dari ${OILS + BOTTLES}$`)).waitFor()
  check(lastList()?.query.categoryId === undefined, `Semua kategori sends no categoryId: ${JSON.stringify(lastList()?.query)}`)
  results.push({ step: 'category-url-state' })

  // (d) delete: an ingredient used by a recipe is blocked with the variants listed; a free one asks, keeps the refusal, then deletes
  await deepLink(page, '#/inventori/bahan/daftar')
  await table.getByText('Minyak 001', { exact: true }).waitFor()
  const dialog = page.getByRole('alertdialog')
  await page.getByRole('button', { name: 'Hapus Minyak 001', exact: true }).click()
  await dialog.getByText('Minyak 001 masih dipakai').waitFor()
  await dialog.getByText('Parfum Uji').waitFor()
  check((await dialog.getByRole('button', { name: 'Hapus bahan' }).count()) === 0, 'a used ingredient offers no delete')
  await dialog.getByRole('button', { name: 'Tutup' }).click()
  await dialog.waitFor({ state: 'detached' })
  check(!state.calls.some((c) => c.method === 'DELETE'), 'nothing was deleted')
  await page.getByRole('button', { name: 'Hapus Minyak 002', exact: true }).click()
  await dialog.getByText('Hapus Minyak 002?').waitFor()
  await dialog.getByRole('button', { name: 'Hapus bahan' }).click()
  await dialog.getByText(REFUSAL).waitFor()
  check((await dialog.count()) === 1, 'a refused delete keeps the dialog with the reason')
  state.failDelete = false
  await dialog.getByRole('button', { name: 'Hapus bahan' }).click()
  await dialog.waitFor({ state: 'detached' })
  await table.getByText('Minyak 002', { exact: true }).waitFor({ state: 'detached' })
  results.push({ step: 'delete-confirm-usage-and-refusal' })

  // (e) a raw material receipt: nothing closes the dialog while it is being sent; after a lost answer the x, Batal and
  // browser Back ask, also after a refusal that says nothing about the first send; saving again sends the same request,
  // and the next receipt gets a new key, once however fast it is clicked
  await deepLink(page, '#/inventori/bahan/stok-masuk')
  const form = page.getByRole('dialog', { name: 'Stok Masuk Bahan' })
  const submit = form.getByRole('button', { name: 'Catat Stok Masuk' })
  const x = form.getByRole('button', { name: 'Tutup' }).last()
  const fill = async () => {
    await page.getByRole('button', { name: 'Stok Masuk Baru' }).click()
    await form.locator('select').first().selectOption(`warehouse:${WAREHOUSE}`)
    await form.locator('select').nth(1).selectOption(ingId(1))
    await form.getByLabel('Qty', { exact: true }).fill('5')
  }
  await fill()
  await submit.click()
  await form.getByRole('button', { name: 'Menyimpan...' }).waitFor()
  check(await x.isDisabled(), 'the x is off while the receipt is sent')
  check(await form.getByRole('button', { name: 'Batal' }).isDisabled(), 'Batal is off while the receipt is sent')
  await form.getByRole('button', { name: 'Tutup' }).first().click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Escape')
  check((await dialog.count()) === 0 && (await form.count()) === 1, 'the backdrop and Escape do nothing while the receipt is sent')
  answer()
  await form.getByRole('alert').filter({ hasText: 'tekan simpan lagi' }).waitFor()
  await submit.click()
  await form.getByRole('alert').filter({ hasText: /Terlalu banyak permintaan.*tekan simpan lagi/ }).waitFor()
  for (const [how, button] of [['x', x], ['Batal', form.getByRole('button', { name: 'Batal' })]] as const) {
    await button.click()
    await dialog.getByText('Buang perubahan?').waitFor()
    await dialog.getByRole('button', { name: 'Lanjut Edit' }).click()
    await dialog.waitFor({ state: 'detached' })
    check((await form.getByLabel('Qty', { exact: true }).inputValue()) === '5', `${how}: Lanjut Edit keeps the entry`)
  }
  const formHash = await hashOf(page)
  await page.evaluate(() => history.back())
  await dialog.getByRole('button', { name: 'Lanjut edit' }).click()
  await dialog.waitFor({ state: 'detached' })
  check((await hashOf(page)) === formHash && (await form.count()) === 1, 'browser Back asks before the entry is left')
  await submit.click()
  await form.waitFor({ state: 'detached' })
  const [lost, ...retries] = state.receipts
  check(retries.length === 2 && lost.key !== '' && retries.every((r) => r.key === lost.key && r.body === lost.body), `every retry is the same request: ${JSON.stringify(state.receipts)}`)
  await fill()
  // two clicks in one tick, before the button can turn itself off
  await submit.evaluate((button: HTMLElement) => { button.click(); button.click() })
  await form.waitFor({ state: 'detached' })
  check(state.receipts.length === 4 && state.receipts[3].key !== '' && state.receipts[3].key !== lost.key, `one send for a new receipt, with its own key: ${JSON.stringify(state.receipts)}`)
  check((await dialog.count()) === 0, 'a saved receipt closes without a question')
  results.push({ step: 'goods-in-retry-same-key' })

  // (f) a location whose ingredient stock cannot be read says so, never "empty", and loads on "Coba lagi"
  await deepLink(page, `#/inventori/bahan/ikhtisar/lokasi/gudang/${WAREHOUSE}`)
  const failed = page.getByRole('alert').filter({ hasText: 'Stok bahan gagal dimuat. Terjadi gangguan di server (ref b1).' })
  await failed.waitFor()
  check((await page.getByText('Stok kosong').count()) === 0, 'a failed read is not an empty location')
  state.failStock = false
  await failed.getByRole('button', { name: 'Coba lagi' }).click()
  await page.getByRole('cell', { name: 'Minyak 001', exact: true }).waitFor()
  check((await failed.count()) === 0, 'the message goes once the stock is in')
  results.push({ step: 'location-stock-failure-is-not-empty' })
  return results
}
