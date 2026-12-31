// Fase D3b: Opname Mulai, Selesai and cancel ask first; Selesai names the net difference that will be applied
// (synthetic API, no real backend).
import type { ScenarioPage } from './fixture'
import { openBackoffice, deepLink } from './fixture'
import { BO_SHOT_VIEWPORTS, captureShot } from './shots'

const OUTLET = '00000000-0000-4000-8f6b-0000000000a1'
const RUN_ID = '00000000-0000-4000-8f6b-0000000000e1'
const DROP_ID = '00000000-0000-4000-8f6b-0000000000e2'
const ING_COUNT_ID = '00000000-0000-4000-8f6b-0000000000e3'
const MOVED_ID = '00000000-0000-4000-8f6b-0000000000e4'
const LATE_ID = '00000000-0000-4000-8f6b-0000000000e5'
const RECOUNT_ID = '00000000-0000-4000-8f6b-0000000000e6'
const SLOW_ID = '00000000-0000-4000-8f6b-0000000000e7'
const WH_COUNT_ID = '00000000-0000-4000-8f6b-0000000000e8'
const WAREHOUSE = '00000000-0000-4000-8f6b-0000000000f1'
const user = { id: 'synthetic-admin', displayName: 'MV Admin', role: 'admin', outletId: null, permissions: [] }
const check = (ok: boolean, msg: string) => { if (!ok) throw new Error(msg) }

type Status = 'planned' | 'in_progress' | 'completed' | 'cancelled'
interface Call { id: string; kind: 'update' | 'complete'; body: unknown }
interface IngredientSave { id: string; items: { itemId: string; counted: number }[] }
const ingItem = (n: number, name: string, counted: number | null) => ({
  id: `00000000-0000-4000-8f6b-00000000f00${n}`, ingredientId: `00000000-0000-4000-8f6b-00000000a00${n}`, ingredientName: name, ingredientUnit: 'gr', counted,
})

const item = (productId: string, name: string, frozenQty: number, actualQty: number | null) => ({
  productId, productName: name, variantSize: '30ml', sku: `SKU-${productId}`, frozenQty, actualQty,
})
const count = (id: string, name: string, items: ReturnType<typeof item>[], plannedDate: string) => ({
  id, name, status: 'planned' as Status, outletId: OUTLET, items, createdBy: 'u1', createdAt: `${plannedDate}T05:00:00Z`, plannedDate,
})
const settings = {
  taxEnabled: true, taxRate: 11, roundingEnabled: false, roundingType: 'none', paymentMethods: [{ id: 'tunai', label: 'Tunai', isEnabled: true, isCash: true }],
  receipt: { headerText: 'Hai', footerText: 'Terima kasih' }, autoOpenShift: false, allowNegativeStock: true, recipesEnabled: false,
  inventoryApprovalRequired: false, splitTenderEnabled: true, documents: { brandName: 'Mandalika' },
}

/** Two counts: "Opname Uji" (lines 10 to 7 and 5 to 6, net -2) and "Opname Batal". Both start planned. */
async function mockApi(page: ScenarioPage) {
  const calls: Call[] = []
  const ingredientSaves: IngredientSave[] = []
  // "Opname Bahan Uji" is in progress: Melati was saved earlier as 9, Mawar and Cendana were never counted.
  const ingredientCount = {
    id: ING_COUNT_ID, name: 'Opname Bahan Uji', status: 'in_progress' as Status, location: { kind: 'outlet', id: OUTLET, name: 'MV Outlet' },
    createdAt: '2026-01-04T05:00:00Z', plannedDate: '2026-01-04',
    items: [ingItem(1, 'Melati', 9), ingItem(2, 'Mawar', null), ingItem(3, 'Cendana', null)],
  }
  const counts = {
    [RUN_ID]: count(RUN_ID, 'Opname Uji', [item('p1', 'Parfum A', 10, 7), item('p2', 'Parfum B', 5, 6)], '2026-01-03'),
    [DROP_ID]: count(DROP_ID, 'Opname Batal', [item('p3', 'Parfum C', 4, null)], '2026-01-02'),
  }
  // "Opname Gerak" is added by the last step: its one line moved twice since the start.
  const movedAnswers: { movementSeen?: number; countedWhen?: string; actualQty?: number | null }[] = []
  // slow: the next line saves are accepted without a question, after a moment.
  const gerak = { slow: false }
  // "Opname Lewat" is added by the last step: a completed count with two sales that arrived after it.
  const late = { marks: [] as Record<string, unknown>[], closes: [] as unknown[], recounts: 0, listFilters: [] as (string | null)[] }
  const openMarks = () => late.marks.filter((m) => !m.resolution)
  const uploads: { dryRun: boolean; movedChoice?: string; key?: string }[] = []
  // What the other calls about a count were sent with, and how the next readiness and counter answers go wrong.
  const sent = { readiness: [] as (string | undefined)[], close: [] as (string | undefined)[], recount: [] as (string | undefined)[] }
  const fault = { readiness: null as null | 'missing' | 'hanging' | 'queued', release: () => {}, openCount: null as string | null, applyConflicts: 0 }
  await page.unrouteAll({ behavior: 'wait' })
  await page.route('http://127.0.0.1:59999/api/v1/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path.includes('/auth/')) return route.fulfill({ json: { data: { access: 'SYNTHETIC-NON-TOKEN', refresh: 'SYNTHETIC-NON-TOKEN', user } } })
    if (path.endsWith('/outlets')) return route.fulfill({ json: { data: [{ id: OUTLET, name: 'MV Outlet', isActive: true, timezone: 'Asia/Jakarta' }] } })
    if (path.endsWith('/warehouses')) return route.fulfill({ json: { data: [{ id: WAREHOUSE, name: 'MV Gudang', isActive: true }] } })
    if (path.endsWith('/settings/app')) return route.fulfill({ json: { data: settings } })
    if (path.endsWith('/ingredient-stock-counts') && request.method() === 'GET') {
      // Like the real list endpoint (backend/internal/read/ingredient_stock_counts.go): the lines are NOT in the list.
      return route.fulfill({ json: { data: [{ ...ingredientCount, items: [] }], meta: { total: 1, page: 1, limit: 25 } } })
    }
    if (path.endsWith(`/ingredient-stock-counts/${ING_COUNT_ID}`) && request.method() === 'GET') {
      return route.fulfill({ json: { data: ingredientCount } })
    }
    if (path.endsWith(`/ingredient-stock-counts/${ING_COUNT_ID}/save`) && request.method() === 'PUT') {
      const body = request.postDataJSON() as { items: IngredientSave['items'] }
      ingredientSaves.push({ id: ING_COUNT_ID, items: body.items })
      for (const line of body.items) {
        const target = ingredientCount.items.find((i) => i.id === line.itemId)
        if (target) target.counted = line.counted
      }
      return route.fulfill({ json: { data: null } })
    }
    if (path.endsWith('/stock-counts') && request.method() === 'GET') {
      const filter = new URL(request.url()).searchParams.get('lateSales')
      late.listFilters.push(filter)
      const all = Object.values(counts) as (ReturnType<typeof count> & { lateSales?: unknown[] })[]
      const data = filter === 'open' ? all.filter((c) => c.id === LATE_ID && openMarks().length > 0) : all
      return route.fulfill({ json: { data, meta: { total: data.length, page: 1, limit: 25 } } })
    }
    if (path.endsWith(`/stock-counts/${MOVED_ID}/import`)) {
      const body = request.postDataJSON() as (typeof uploads)[number]
      uploads.push({ ...body, key: request.headers()['idempotency-key'] })
      if (!body.dryRun && fault.applyConflicts > 0) {
        fault.applyConflicts -= 1
        return route.fulfill({ status: 409, json: { error: 'conflict', data: { code: 'idempotency_conflict' } } })
      }
      const report = {
        kind: 'stock_count', delimiter: ',', fileSha256: 'abc', totalRows: 1, fileIssues: [], issues: [], uncounted: [], movedLines: 1,
        summary: { matched: 1, unknown: 0, ambiguous: 0, notOnCount: 0, uncounted: 0, changed: 1, digest: 'd' },
        rows: [{ row: 1, code: '9001', counted: 7, expected: 10, difference: -3, previous: 8, movedQty: -2, movementCount: 2,
          firstMovedAt: '2026-01-04T02:00:00Z', lastMovedAt: '2026-01-04T03:00:00Z', warnings: ['stock_moved_since_start'],
          matchedLine: { productId: 'p4', variantSize: '30ml', productName: 'Parfum D' } }],
        ...(body.movedChoice ? { movedChoice: body.movedChoice } : {}),
      }
      return route.fulfill({ json: { data: report } })
    }
    if (path.endsWith('/stock-counts/late-sales/open-count')) {
      return route.fulfill({ json: { data: { openCount: fault.openCount ?? new Set(openMarks().map((m) => m.productId)).size } } })
    }
    if (path.endsWith(`/stock-counts/${LATE_ID}/late-sales/close`)) {
      const body = request.postDataJSON() as { movementIds: string[]; note: string }
      late.closes.push(body)
      sent.close.push(request.headers()['x-outlet-id'])
      for (const m of late.marks) if (body.movementIds.includes(m.movementId as string)) Object.assign(m, { resolution: 'closed', note: body.note, resolvedByName: 'MV Admin' })
      return route.fulfill({ json: { data: null } })
    }
    if (path.endsWith(`/stock-counts/${LATE_ID}/recount`)) {
      late.recounts += 1
      sent.recount.push(request.headers()['x-outlet-id'])
      return route.fulfill({ status: 201, json: { data: { id: RECOUNT_ID } } })
    }
    if (path.endsWith('/inventory/count-readiness')) {
      if (new URL(request.url()).searchParams.get('warehouseId') === WAREHOUSE) {
        return route.fulfill({ json: { data: { tablets: [], waitingReviewSales: 0, waitingReceipts: 2 } } })
      }
      sent.readiness.push(request.headers()['x-outlet-id'])
      if (fault.readiness === 'missing') return route.fulfill({ status: 404, json: { error: 'not found' } })
      // Unanswered until the scenario releases it, after the screen has given up.
      if (fault.readiness === 'hanging') await new Promise<void>((resolve) => { fault.release = resolve })
      // A tablet in contact that reports what it still holds; the default one has been quiet and reports nothing.
      const tablet = fault.readiness === 'queued'
        ? { code: 'T1', lastSeenAt: '2026-01-04T01:00:00Z', quiet: false, queueCount: 2 }
        : { code: 'T1', lastSeenAt: '2026-01-04T01:00:00Z', quiet: true }
      return route.fulfill({ json: { data: { tablets: [tablet], waitingReviewSales: 2, waitingReceipts: 1 } } })
    }
    if (path.endsWith(`/stock-counts/${MOVED_ID}`) && request.method() === 'PUT') {
      const [line] = (request.postDataJSON() as { items: typeof movedAnswers }).items
      movedAnswers.push(line)
      if (gerak.slow) {
        await new Promise((resolve) => setTimeout(resolve, 700))
        ;(counts as Record<string, ReturnType<typeof count>>)[MOVED_ID].items[0].actualQty = line.actualQty ?? null
        return route.fulfill({ json: { data: null } })
      }
      // Like the server: a cleared line drops its number and comparison, an answered one is compared again.
      if (line.actualQty === null || (line.countedWhen && line.movementSeen === 7)) {
        const stored = (counts as Record<string, ReturnType<typeof count>>)[MOVED_ID].items[0] as ReturnType<typeof item> & { baselineQty?: number | null }
        stored.actualQty = line.actualQty ?? null
        stored.baselineQty = line.actualQty === null ? null : 8
        return route.fulfill({ json: { data: null } })
      }
      const moved = { productId: 'p4', variantSize: '30ml', movedQty: -2, movementCount: 2, movementSeq: 7, firstMovedAt: '2026-01-04T02:00:00Z', lastMovedAt: '2026-01-04T03:00:00Z' }
      return route.fulfill({ status: 409, json: { error: 'Stok baris ini bergerak', data: { code: 'count_line_moved', lines: [moved] } } })
    }
    const one = /\/stock-counts\/([^/]+)(\/complete)?$/.exec(path)
    const found = one ? counts[one[1] as keyof typeof counts] : undefined
    if (one && found) {
      if (one[2] && request.method() === 'POST') {
        calls.push({ id: found.id, kind: 'complete', body: request.postDataJSON() })
        found.status = 'completed'
        return route.fulfill({ json: { data: found } })
      }
      if (request.method() === 'PUT') {
        const body = request.postDataJSON() as { status?: Status; items?: { productId: string; variantSize: string; actualQty?: number | null }[] }
        calls.push({ id: found.id, kind: 'update', body })
        if (body.status) found.status = body.status
        for (const line of body.items ?? []) {
          const target = found.items.find((i) => i.productId === line.productId && i.variantSize === line.variantSize)
          if (target) target.actualQty = line.actualQty ?? null
        }
        return route.fulfill({ json: { data: found } })
      }
      if (request.method() === 'GET') return route.fulfill({ json: { data: found } })
    }
    return route.fulfill({ json: { data: [], meta: { total: 0, page: 1, limit: 50 } } })
  })
  const addMovedCount = () => {
    const added = count(MOVED_ID, 'Opname Gerak', [item('p4', 'Parfum D', 10, null)], '2026-01-05')
    added.status = 'in_progress'
    ;(counts as Record<string, typeof added>)[MOVED_ID] = added
  }
  const addLateCount = () => {
    const mark = (n: number, productId: string) => ({
      movementId: `00000000-0000-4000-8f6b-00000000b00${n}`, productId, variantSize: '30ml', qty: n, orderNumber: `TRX-00${n}`,
      soldAt: '2026-01-06T02:00:00Z', arrivedAt: '2026-01-06T05:00:00Z',
    })
    late.marks.push(mark(1, 'p5'), mark(2, 'p6'))
    const added = count(LATE_ID, 'Opname Lewat', [item('p5', 'Parfum E', 10, 8), item('p6', 'Parfum F', 6, 6)], '2026-01-06')
    added.status = 'completed'
    ;(counts as Record<string, typeof added>)[LATE_ID] = Object.assign(added, { lateSales: late.marks })
  }
  const addStartCounts = () => {
    const all = counts as Record<string, ReturnType<typeof count>>
    all[SLOW_ID] = count(SLOW_ID, 'Opname Lambat', [item('p7', 'Parfum G', 3, null)], '2026-01-07')
    all[WH_COUNT_ID] = Object.assign(count(WH_COUNT_ID, 'Opname Gudang', [item('p8', 'Parfum H', 3, null)], '2026-01-08'), { outletId: undefined, warehouseId: WAREHOUSE }) as ReturnType<typeof count>
  }
  return { calls, ingredientSaves, ingredientCount, movedAnswers, addMovedCount, addLateCount, late, uploads, gerak, sent, fault, addStartCounts }
}

export const opnameConfirmFlow = async (page: ScenarioPage) => {
  const results: object[] = []
  const { calls, ingredientSaves, ingredientCount, movedAnswers, addMovedCount, addLateCount, late, uploads, gerak, sent, fault, addStartCounts } = await mockApi(page)
  await openBackoffice(page)
  await deepLink(page, '#/inventori/opname')
  await page.getByRole('heading', { name: 'Opname Produk' }).waitFor()
  const updates = (id: string) => calls.filter((c) => c.id === id && c.kind === 'update')
  const statusOf = (c: Call) => (c.body as { status?: string }).status

  // (a) Mulai asks first. Both counts are planned, so the first Mulai button is the newest ("Opname Uji").
  const startDialog = page.getByRole('alertdialog', { name: 'Mulai opname Opname Uji?' })
  await page.getByRole('button', { name: 'Mulai', exact: true }).first().click()
  await startDialog.waitFor()
  const warned = (await startDialog.textContent()) ?? ''
  check(warned.includes('T1 terakhir') && warned.includes('2 data (penjualan, refund, pembatalan, atau penerimaan) masih menunggu') && warned.includes('Server tidak bisa melihat antrean tablet'), `the dialog warns about the tablets, got: ${warned}`)
  check(warned.includes('1 transfer menunggu persetujuan. Barangnya sudah di rak, tetapi belum masuk stok.'), `the dialog names the waiting receipt, got: ${warned}`)
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'opname-mulai-menunggu', ['bo-1024', 'bo-desktop'])
  await startDialog.getByRole('button', { name: 'Batal', exact: true }).click()
  await startDialog.waitFor({ state: 'detached' })
  check(calls.length === 0, 'Batal on Mulai sends nothing')
  await page.getByRole('button', { name: 'Mulai', exact: true }).first().click()
  await startDialog.getByRole('button', { name: 'Mulai opname', exact: true }).click()
  await page.getByRole('button', { name: 'Selesai', exact: true }).waitFor()
  check(updates(RUN_ID).length === 1 && statusOf(updates(RUN_ID)[0]) === 'in_progress', `one start update, got ${JSON.stringify(calls)}`)
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'b3-opname', BO_SHOT_VIEWPORTS)
  results.push({ step: 'mulai-asks' })

  // (b) an unsaved edit (Parfum A 10 to 4) is saved first, then Selesai names the net the saved count gives
  // (10 to 4 and 5 to 6 = -5) before anything is applied
  const doneDialog = page.getByRole('alertdialog', { name: 'Selesaikan opname Opname Uji?' })
  // F28/F29: a decimal is refused with a message and never saved; the field stays readable in portrait (602x1006).
  const fieldA = page.getByLabel('Jumlah dihitung Parfum A 30ml')
  const updatesBefore = updates(RUN_ID).length
  await fieldA.fill('1.9')
  await fieldA.blur()
  await page.getByText('Hanya bilangan bulat').waitFor()
  await page.waitForTimeout(500)
  check(updates(RUN_ID).length === updatesBefore, 'a decimal count sends nothing')
  await page.getByRole('button', { name: 'Selesai', exact: true }).click()
  await page.getByText('Ada hitungan yang belum tersimpan').waitFor()
  check(!calls.some((c) => c.kind === 'complete'), 'Selesai with a refused value still showing completes nothing')
  await page.setViewportSize({ width: 602, height: 1006 })
  const box = await fieldA.boundingBox()
  check(box !== null && box.width >= 70, `the count field keeps its width in portrait, got ${box?.width}`)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await fieldA.fill('4')
  await page.getByText('Hanya bilangan bulat').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Selesai', exact: true }).click()
  await doneDialog.waitFor()
  const text = (await doneDialog.textContent()) ?? ''
  check(text.includes('selisih bersih -5') && text.includes('berkurang 5 unit') && text.includes('2 baris yang dihitung'), `the dialog states the saved net, got: ${text}`)
  check(!calls.some((c) => c.kind === 'complete'), 'asking completes nothing')
  await doneDialog.getByRole('button', { name: 'Batal', exact: true }).click()
  await doneDialog.waitFor({ state: 'detached' })
  check(!calls.some((c) => c.kind === 'complete'), 'Batal on Selesai completes nothing')
  results.push({ step: 'selesai-names-net-and-batal-completes-nothing' })

  // (c) confirming completes the count exactly once
  await page.getByRole('button', { name: 'Selesai', exact: true }).click()
  await doneDialog.getByRole('button', { name: 'Selesaikan opname', exact: true }).click()
  await doneDialog.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Batalkan opname Opname Uji' }).waitFor({ state: 'detached' })
  check(calls.filter((c) => c.kind === 'complete').length === 1, 'one complete call')
  results.push({ step: 'confirm-completes-once' })

  // (d) cancelling a count asks first; Kembali sends nothing, confirming cancels it
  const dropDialog = page.getByRole('alertdialog', { name: 'Batalkan opname Opname Batal?' })
  await page.getByRole('button', { name: 'Batalkan opname Opname Batal' }).click()
  await dropDialog.waitFor()
  await dropDialog.getByRole('button', { name: 'Kembali', exact: true }).click()
  await dropDialog.waitFor({ state: 'detached' })
  check(updates(DROP_ID).length === 0, 'Kembali on a cancel sends nothing')
  await page.getByRole('button', { name: 'Batalkan opname Opname Batal' }).click()
  await dropDialog.getByRole('button', { name: 'Batalkan opname', exact: true }).click()
  await dropDialog.waitFor({ state: 'detached' })
  check(updates(DROP_ID).length === 1 && statusOf(updates(DROP_ID)[0]) === 'cancelled', 'one cancel update')
  results.push({ step: 'cancel-asks' })

  // (e) ingredient Opname: Simpan sends only the line entered now. Melati (saved 9) and Cendana (never counted) are
  // not in the request, so Selesai later leaves Cendana alone instead of zeroing it.
  settings.recipesEnabled = true
  await deepLink(page, '#/inventori/opname/bahan')
  await page.getByText('Opname Bahan Uji').waitFor()
  await page.getByText('1/3 dihitung').waitFor()
  await page.getByRole('button', { name: 'Simpan', exact: true }).click()
  check(ingredientSaves.length === 0, `Simpan with nothing entered sends nothing, got ${JSON.stringify(ingredientSaves)}`)
  await page.getByRole('button', { name: 'Buka rincian Opname Bahan Uji', exact: true }).click()
  await page.getByLabel('Jumlah dihitung').nth(1).fill('5')
  await page.getByText('2/3 dihitung').waitFor()
  await page.getByRole('button', { name: 'Simpan', exact: true }).click()
  await page.getByText('2/3 dihitung').waitFor()
  check(
    ingredientSaves.length === 1 && ingredientSaves[0].items.length === 1 && ingredientSaves[0].items[0].counted === 5,
    `Simpan sends exactly the one entered line, got ${JSON.stringify(ingredientSaves)}`,
  )
  check(!ingredientSaves[0].items.some((i) => i.itemId === ingredientCount.items[0].id || i.itemId === ingredientCount.items[2].id), 'the saved and the uncounted lines are not sent')
  await page.getByRole('button', { name: 'Simpan', exact: true }).click()
  check(ingredientSaves.length === 1, 'a second Simpan with no new entry sends nothing')
  results.push({ step: 'ingredient-simpan-sends-only-entered-lines' })

  // (f) F33: a typed-but-unsaved quantity is not lost silently. Switching Bahan to Produk asks; "Lanjut edit" keeps the
  // value (also across collapse/reopen), "Tinggalkan dan buang" leaves and drops it. Nothing unsaved: no question.
  const leaveDialog = page.getByRole('alertdialog', { name: 'Tinggalkan hitungan?' })
  const rows = page.getByLabel('Jumlah dihitung')
  await page.locator('[data-tab-key="opname.produk"]').click()
  await page.getByRole('heading', { name: 'Opname Produk' }).waitFor()
  await page.locator('[data-tab-key="opname.bahan"]').click()
  await page.getByText('Opname Bahan Uji').waitFor()
  check((await leaveDialog.count()) === 0, 'a saved count asks nothing when the sub-tab is switched')
  await page.getByRole('button', { name: 'Buka rincian Opname Bahan Uji', exact: true }).click()
  await rows.nth(2).fill('2.5')
  await rows.nth(2).locator('xpath=ancestor::tr[1]').getByText('Belum disimpan').waitFor()
  await page.locator('[data-tab-key="opname.produk"]').click()
  await leaveDialog.waitFor()
  check((await leaveDialog.getByText('1 bahan').count()) === 1, 'the question names the one unsaved row')
  check(await leaveDialog.getByRole('button', { name: 'Lanjut edit', exact: true }).evaluate((el) => el === document.activeElement), 'focus starts on Lanjut edit')
  await page.keyboard.press('Escape')
  await leaveDialog.waitFor({ state: 'detached' })
  check((await rows.nth(2).inputValue()) === '2.5', 'Escape keeps editing and the typed value')
  await page.getByRole('button', { name: 'Tutup rincian Opname Bahan Uji', exact: true }).click()
  await page.getByRole('button', { name: 'Buka rincian Opname Bahan Uji', exact: true }).click()
  check((await rows.nth(2).inputValue()) === '2.5', 'collapse and reopen keeps the unsaved value')
  await page.locator('[data-tab-key="opname.produk"]').click()
  await leaveDialog.getByRole('button', { name: 'Tinggalkan dan buang', exact: true }).click()
  await page.getByRole('heading', { name: 'Opname Produk' }).waitFor()
  check(ingredientSaves.length === 1, 'discarding never saves the entry')
  await page.locator('[data-tab-key="opname.bahan"]').click()
  await page.getByRole('button', { name: 'Buka rincian Opname Bahan Uji', exact: true }).click()
  check((await rows.nth(2).inputValue()) === '', 'the discarded entry is gone')
  results.push({ step: 'ingredient-unsaved-leave-guard' })

  // (g) a line whose stock moved is asked about in its own row; nothing is preselected, "Hitung ulang" throws the
  // number away, and only an answered line sends countedWhen.
  addMovedCount()
  await page.locator('[data-tab-key="opname.produk"]').click()
  await page.getByRole('button', { name: 'Buka rincian Opname Gerak', exact: true }).click()
  const moved = page.getByLabel('Jumlah dihitung Parfum D 30ml')
  const question = page.getByRole('group', { name: 'Waktu hitung Parfum D 30ml' })
  const columnWidths = () => page.getByRole('columnheader').evaluateAll((all) => all.map((th) => Math.round(th.getBoundingClientRect().width)).join(' '))
  const widthsBefore = await columnWidths()
  await moved.fill('8')
  await moved.blur()
  await question.waitFor()
  check((await columnWidths()) === widthsBefore, `the question leaves the columns as they are, got ${widthsBefore} then ${await columnWidths()}`)
  await page.getByText('Jawab pertanyaan di baris itu').waitFor()
  check(movedAnswers.length === 1 && movedAnswers[0].movementSeen === 0 && movedAnswers[0].countedWhen === undefined, `the first save asks, got ${JSON.stringify(movedAnswers)}`)
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'b3-opname-moved', ['bo-1024', 'bo-desktop'])
  await question.getByRole('button', { name: 'Hitung ulang', exact: true }).click()
  await question.waitFor({ state: 'detached' })
  check((await moved.inputValue()) === '' && movedAnswers.length === 1, 'Hitung ulang drops the number and sends nothing')
  await moved.fill('8')
  await moved.blur()
  await question.waitFor()
  await question.getByRole('button', { name: 'Setelah yang terakhir', exact: true }).click()
  await question.waitFor({ state: 'detached' })
  await page.getByText('Jawab pertanyaan di baris itu').waitFor({ state: 'detached' })
  const answered = movedAnswers.at(-1)
  check(movedAnswers.length === 3 && answered?.countedWhen === 'after_movement' && answered.movementSeen === 7, `the answer is sent once, got ${JSON.stringify(movedAnswers)}`)
  results.push({ step: 'moved-line-is-asked' })

  // (g2) "Hitung ulang" on a line that already holds a number clears it on the server too, so the old number is not
  // applied and the next one is asked about again. The question of a line compared before asks only about later moves.
  await moved.fill('9')
  await moved.blur()
  await question.waitFor()
  check(!((await question.textContent()) ?? '').includes('sejak opname dimulai'), 'a line compared before is asked about the later movements only')
  check((await page.getByText('Gagal menyimpan hitungan').count()) === 0 && (await page.getByText('Stok baris ini bergerak').count()) === 0, 'a question is not also a failed save')
  await question.getByRole('button', { name: 'Hitung ulang', exact: true }).click()
  await question.waitFor({ state: 'detached' })
  await page.getByText('0/1 dihitung').waitFor()
  check((await moved.inputValue()) === '' && movedAnswers.at(-1)?.actualQty === null, `the saved number is cleared, got ${JSON.stringify(movedAnswers.at(-1))}`)
  await moved.fill('8')
  await moved.blur()
  await question.waitFor()
  check(((await question.textContent()) ?? '').includes('sejak opname dimulai'), 'a cleared line is asked about every movement')
  await question.getByRole('button', { name: 'Setelah yang terakhir', exact: true }).click()
  await question.waitFor({ state: 'detached' })
  await page.getByText('1/1 dihitung').waitFor()
  results.push({ step: 'recount-clears-the-saved-number' })

  // (g3) a typed number that is not stored (an open question, a refused entry) asks before the screen is left; a save
  // that is only still on its way does not.
  const toBahan = () => page.locator('[data-tab-key="opname.bahan"]').click()
  const backToGerak = async () => {
    await page.locator('[data-tab-key="opname.produk"]').click()
    await page.getByRole('button', { name: 'Buka rincian Opname Gerak', exact: true }).click()
  }
  for (const typed of ['9', '1.5']) {
    await moved.fill(typed)
    await moved.blur()
    if (typed === '9') await question.waitFor()
    await toBahan()
    await leaveDialog.waitFor()
    check(((await leaveDialog.textContent()) ?? '').includes('1 baris'), 'the question counts the unsaved line')
    await leaveDialog.getByRole('button', { name: 'Lanjut edit', exact: true }).click()
    await leaveDialog.waitFor({ state: 'detached' })
    check((await moved.inputValue()) === typed, `keeps ${typed}`)
    await toBahan()
    await leaveDialog.getByRole('button', { name: 'Tinggalkan dan buang', exact: true }).click()
    await page.getByText('Opname Bahan Uji').waitFor()
    await backToGerak()
    check((await moved.inputValue()) === '8' && (await question.count()) === 0, `${typed} is dropped, the saved number stays`)
  }
  gerak.slow = true
  await moved.fill('7')
  await toBahan()
  await page.getByText('Opname Bahan Uji').waitFor()
  check((await leaveDialog.count()) === 0, 'a number that was being saved asks nothing')
  gerak.slow = false
  await backToGerak()
  check((await moved.inputValue()) === '7', 'and it was saved')
  results.push({ step: 'unsaved-product-count-asks-before-leaving' })

  // (h) a scanner file with a moved line applies only after the person says when the shelf was scanned, and the
  // finish dialog carries the tablet warning.
  await page.getByLabel('File hasil scan (CSV)').setInputFiles({ name: 'scan.csv', mimeType: 'text/csv', buffer: Buffer.from('barcode,counted_qty\n9001,7\n') })
  const preview = page.getByRole('dialog', { name: 'Hasil Scan' })
  const apply = preview.getByRole('button', { name: 'Terapkan', exact: true })
  await preview.getByText('Pilih dulu kapan rak discan.').waitFor()
  check(await apply.isDisabled(), 'Terapkan waits for the choice')
  await preview.getByText('Kolom Sistem dan Selisih dihitung dari stok saat opname dimulai.').waitFor()
  const brokenHeadings = await preview.getByRole('columnheader').evaluateAll((all) => all.filter((th) => th.scrollWidth > th.clientWidth || th.getBoundingClientRect().height > 40).map((th) => th.textContent))
  check(brokenHeadings.length === 0, `every heading of the scanner table fits on one line, got ${brokenHeadings.join(', ')}`)
  await page.setViewportSize({ width: 1024, height: 768 })
  const stackedLabel = await preview.getByRole('cell').nth(4).evaluate((td) => getComputedStyle(td, '::before').content)
  check(stackedLabel.includes('Selisih'), `a stacked row names its numbers, got ${stackedLabel}`)
  await page.setViewportSize({ width: 1440, height: 1000 })
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'b3-opname-scan', ['bo-1024', 'bo-desktop'])
  await preview.getByRole('radio', { name: 'Tidak yakin: lewati baris itu dan hitung ulang' }).check()
  await preview.getByText('Tidak ada baris lain yang berubah').waitFor()
  check(await apply.isDisabled(), 'skip with nothing else to store stays off')
  const after = preview.getByRole('radio', { name: 'Setelah stok bergerak', exact: true })
  await after.check()
  fault.applyConflicts = 1
  await apply.click()
  await preview.getByText('Unggahan ini sudah pernah dikirim dengan pilihan lain.').waitFor()
  await preview.getByRole('button', { name: 'Pratinjau ulang', exact: true }).click()
  await preview.getByText('Pilih dulu kapan rak discan.').waitFor()
  check(!(await after.isChecked()) && (await apply.isDisabled()), 'a new preview asks again')
  await after.check()
  await apply.click()
  await preview.getByText('1 baris tersimpan.').waitFor()
  // The table stays after Terapkan, so what its columns compare with stays said.
  await preview.getByText('Kolom Sistem dan Selisih dihitung dari stok saat opname dimulai.').waitFor()
  const applies = uploads.filter((u) => !u.dryRun)
  check(applies.length === 2 && applies.every((u) => u.movedChoice === 'after_movement') && uploads[0].movedChoice === undefined, `the choice goes with the apply, got ${JSON.stringify(uploads)}`)
  check(!!applies[0].key && !!applies[1].key && applies[0].key !== applies[1].key, `a refused key is not reused, got ${JSON.stringify(applies.map((u) => u.key))}`)
  await preview.getByRole('button', { name: 'Selesai', exact: true }).click()
  await preview.waitFor({ state: 'detached' })
  await page.getByRole('button', { name: 'Selesai', exact: true }).click()
  const finish = page.getByRole('alertdialog', { name: 'Selesaikan opname Opname Gerak?' })
  await finish.getByRole('note').waitFor()
  const finishText = (await finish.textContent()) ?? ''
  check(finishText.includes('Penjualan, refund, pembatalan, dan penerimaan transfer yang masuk terlambat akan ditandai') && finishText.includes('T1 terakhir'), `the finish dialog warns, got: ${finishText}`)
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'b3-opname-finish', ['bo-1024'])
  await finish.getByRole('button', { name: 'Batal', exact: true }).click()
  results.push({ step: 'scanner-choice-and-finish-warning' })

  // (i) late sales: the menu and the strip count the lines, "Tampilkan" filters the list, a mark is closed only
  // with a reason, and "Hitung ulang" starts the new count.
  fault.openCount = '7'
  const counted = page.waitForResponse((r) => r.url().endsWith('/late-sales/open-count'))
  await page.evaluate(() => window.dispatchEvent(new Event('mandalika:late-sales-changed')))
  await counted
  await page.waitForTimeout(300)
  check((await page.getByText('baris opname perlu dihitung ulang').count()) === 0, 'an answer that is not a number counts as none')
  fault.openCount = null
  addLateCount()
  await page.evaluate(() => window.dispatchEvent(new Event('mandalika:late-sales-changed')))
  await page.getByText('2 baris opname perlu dihitung ulang.', { exact: true }).waitFor()
  await page.getByLabel('2 baris opname perlu dihitung ulang').first().waitFor()
  await page.getByRole('button', { name: 'Tampilkan', exact: true }).click()
  await page.getByRole('button', { name: 'Buka rincian Opname Uji', exact: true }).waitFor({ state: 'detached' })
  check(late.listFilters.at(-1) === 'open', `the list is filtered, got ${late.listFilters.at(-1)}`)
  await page.getByRole('button', { name: 'Buka rincian Opname Lewat', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Penjualan masuk terlambat' })
  await panel.getByText('TRX-001').waitFor()
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'b3-opname-late', ['bo-1024', 'bo-desktop'])
  await page.setViewportSize({ width: 1440, height: 1000 })
  await panel.getByRole('button', { name: 'Tutup tanda Parfum E 30ml', exact: true }).click()
  const closeDialog = page.getByRole('alertdialog', { name: 'Tutup tanda Parfum E 30ml?' })
  const confirmClose = closeDialog.getByRole('button', { name: 'Tutup tanda', exact: true })
  check(await confirmClose.isDisabled(), 'closing needs a reason')
  await closeDialog.getByLabel('Alasan').fill('sudah dicek di rak')
  await confirmClose.click()
  await panel.getByText('Ditutup: sudah dicek di rak (MV Admin)').waitFor()
  await page.getByText('1 baris opname perlu dihitung ulang.', { exact: true }).waitFor()
  check(late.closes.length === 1, `one close call, got ${JSON.stringify(late.closes)}`)
  await panel.getByRole('button', { name: 'Hitung ulang baris ini', exact: true }).click()
  await page.getByRole('button', { name: 'Buka rincian Opname Uji', exact: true }).waitFor()
  check(late.recounts === 1 && late.listFilters.at(-1) === null, 'one recount, and the whole list is shown again')
  check(sent.close.at(-1) === OUTLET && sent.recount.at(-1) === OUTLET, `close and recount name the count's outlet, got ${JSON.stringify(sent)}`)
  results.push({ step: 'late-sales-are-shown-and-settled' })

  // (j) the tablet check is advice: Mulai still opens when it is missing or does not answer, a warehouse count has
  // none, and the approval form carries it too.
  addStartCounts()
  await deepLink(page, '#/inventori/opname')
  const startOf = async (name: string) => {
    await page.locator('.inventory-count-row').filter({ hasText: name }).getByRole('button', { name: 'Mulai', exact: true }).click()
    const dialog = page.getByRole('alertdialog', { name: `Mulai opname ${name}?` })
    await dialog.waitFor({ timeout: 7500 })
    const body = (await dialog.textContent()) ?? ''
    await dialog.getByRole('button', { name: 'Batal', exact: true }).click()
    await dialog.waitFor({ state: 'detached' })
    return body
  }
  const asked = sent.readiness.length
  const warehouse = await startOf('Opname Gudang')
  check(!warehouse.includes('tablet') && sent.readiness.length === asked, `a warehouse count has no tablet check, got: ${warehouse}`)
  check(warehouse.includes('2 transfer menunggu persetujuan.'), `a warehouse count names the waiting receipts, got: ${warehouse}`)
  for (const readiness of ['missing', 'hanging'] as const) {
    fault.readiness = readiness
    check((await startOf('Opname Lambat')).includes('Status tablet gagal dimuat'), `Mulai opens when the check is ${readiness}`)
  }
  fault.release()
  fault.readiness = 'queued'
  const queued = await startOf('Opname Lambat')
  check(queued.includes('Tablet T1 masih menyimpan 2 data yang belum terkirim.')
    && queued.includes('Laporan antrean bisa terlambat beberapa menit.') && !queued.includes('Server tidak bisa melihat'),
    `a tablet that reports its queue is named, got: ${queued}`)
  fault.readiness = null
  check(sent.readiness.every((outlet) => outlet === OUTLET), `the check names the count's outlet, got ${JSON.stringify(sent.readiness)}`)
  settings.inventoryApprovalRequired = true
  await deepLink(page, '#/inventori/opname')
  await page.getByRole('button', { name: 'Ajukan Persetujuan', exact: true }).click()
  const submitNote = page.getByRole('dialog').getByRole('note')
  await submitNote.waitFor()
  check(((await submitNote.textContent()) ?? '').includes('T1 terakhir'), 'the approval form carries the tablet check')
  settings.inventoryApprovalRequired = false
  results.push({ step: 'tablet-check-is-advice' })

  return results
}
