// Riwayat Perubahan (Sistem): rows render in words, also a long one and one whose content is gone, Jenis reaches
// the API, a row opens its detail, and a failed read says so instead of showing an empty list (synthetic API,
// no real backend).
import type { ScenarioPage } from './fixture'
import { deepLink, openBackoffice } from './fixture'
import { BO_SHOT_VIEWPORTS, captureShot } from './shots'

const id = (n: number) => `00000000-0000-4000-8f6e-${String(n).padStart(12, '0')}`
const entry = (n: number, over: Record<string, unknown>) => ({
  id: id(n), occurredAt: `2026-12-02T07:${String(60 - n).padStart(2, '0')}:11Z`, source: 'user', actorId: id(900),
  actorName: 'Rey SPV', entityType: 'user', action: 'updated', entityId: id(100 + n), entityLabel: '', changes: [], ...over,
  changeCount: (over.changeCount as number | undefined) ?? (over.changes as unknown[] | undefined)?.length ?? 0,
})
const ENTRIES = [
  entry(1, {
    entityLabel: 'Budi Santoso', changes: [
      { field: 'permissions', key: null, old: ['view_reports'], new: ['manage_products', 'view_reports'] },
      { field: 'role', key: null, old: ['cashier'], new: ['manager'] },
    ],
  }),
  entry(2, {
    entityType: 'product', entityLabel: 'Sunset in Bali Extrait de Parfum', changes: [
      { field: 'price', key: '30ml', old: ['145000'], new: ['155000'] },
      { field: 'price', key: '50ml', old: ['215000'], new: ['230000'] },
      { field: 'description', key: null, old: ['Aroma hangat'], new: ['Aroma hangat dengan vanila, amber, dan kayu cendana. '.repeat(12).trim()] },
    ],
  }),
  entry(3, { entityType: 'discount_code' }),
  entry(4, {
    entityType: 'product', action: 'pulled', source: 'erp', actorName: '', entityId: null, changeCount: 412,
    changes: [{ field: 'items', key: null, old: null, new: ['FG-001 ONLY THE BRAVE', 'FG-002 BLACK OPIUM', 'FG-003 SAUVAGE'] }],
  }),
  entry(5, { entityType: 'customer', action: 'deleted' }),
]

export const changeLogFlow = async (page: ScenarioPage) => {
  const results: object[] = []
  const check = (ok: boolean, msg: string) => { if (!ok) throw new Error(msg) }
  const user = { id: 'synthetic-admin', displayName: 'MV Admin', role: 'admin', outletId: null, permissions: [] }
  const listCalls: URLSearchParams[] = []
  let failing = true

  await page.unrouteAll({ behavior: 'wait' })
  await page.route('http://127.0.0.1:59999/api/v1/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path.includes('/auth/')) return route.fulfill({ json: { data: { access: 'SYNTHETIC-NON-TOKEN', refresh: 'SYNTHETIC-NON-TOKEN', user } } })
    if (path.endsWith('/change-log')) {
      listCalls.push(url.searchParams)
      if (failing) return route.fulfill({ status: 500, json: { error: 'synthetic' } })
      const type = url.searchParams.get('type')
      const data = type ? ENTRIES.filter((e) => e.entityType === type) : ENTRIES
      return route.fulfill({ json: { data, meta: { total: data.length, page: 1, limit: 50 } } })
    }
    return route.fulfill({ json: { data: [], meta: { total: 0, page: 1, limit: 50 } } })
  })
  await openBackoffice(page)
  await deepLink(page, '#/riwayat-perubahan')

  await page.getByRole('heading', { name: 'Riwayat Perubahan', exact: true }).waitFor()
  await page.getByText('Riwayat perubahan gagal dimuat.', { exact: true }).waitFor()
  check(await page.getByText('Belum ada perubahan pada periode ini').count() === 0, 'a failed read is not an empty list')
  failing = false
  await page.getByRole('button', { name: 'Coba lagi' }).click()

  const rights = page.getByRole('row', { name: /Budi Santoso/ })
  await rights.getByText('Izin: Ditambah: Kelola Produk', { exact: true }).waitFor()
  await rights.getByText('+1 lainnya', { exact: true }).waitFor()
  await rights.getByText('2026-12-02 14:59:11').waitFor()
  await page.getByRole('row', { name: /Isi dihapus bersama data pelanggan/ }).getByText('Kode diskon', { exact: true }).waitFor()
  const pulled = page.getByRole('row', { name: /ERP \(jadwal\)/ })
  await pulled.getByText('412 produk: FG-001 ONLY THE BRAVE, FG-002 BLACK OPIUM, …', { exact: true }).waitFor()
  await page.getByRole('row', { name: /Pelanggan dihapus/ }).getByText('Tanpa rincian', { exact: true }).waitFor()
  await page.getByText('Riwayat disimpan 24 bulan.', { exact: true }).waitFor()
  const first = listCalls[listCalls.length - 1]
  check(!!first.get('from') && !!first.get('to') && !first.get('type'), `first query ${first.toString()}`)
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'riwayat-perubahan', BO_SHOT_VIEWPORTS)
  results.push({ step: 'rows-in-words', query: first.toString() })

  await rights.getByRole('button', { name: /Budi Santoso/ }).click()
  const detail = page.getByRole('dialog', { name: 'Detail perubahan' })
  await detail.getByRole('row', { name: /Peran Kasir Manajer/ }).waitFor()
  await detail.getByText('Ditambah: Kelola Produk', { exact: true }).waitFor()
  if (process.env.A34C_RUN_DIR) await captureShot(page, 'riwayat-perubahan-detail', BO_SHOT_VIEWPORTS)
  await detail.getByRole('button', { name: 'Tutup detail' }).click()
  await detail.waitFor({ state: 'detached' })
  results.push({ step: 'detail' })

  await page.getByLabel('Jenis', { exact: true }).selectOption('user')
  await pulled.waitFor({ state: 'detached' })
  check(listCalls.some((q) => q.get('type') === 'user'), 'type=user not sent')
  await rights.waitFor()
  results.push({ step: 'type-filter' })
  return results
}
