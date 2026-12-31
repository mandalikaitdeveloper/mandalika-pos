// Loyalty on the tablet: points the server holds, gifts that still fit, and a sale while loyalty is off.
import type { ScenarioPage } from './fixture'
import { setupPos } from './pos-scenarios'

export const posLoyalty = async (page: ScenarioPage) => {
  const out: string[] = []
  const assert = (v: unknown, m: string) => { if (!v) throw Error(m) }
  // What the synthetic server answers next.
  const server = { hold: 'held' as 'held' | 'not_enough' | 'down', gifts: true, holds: [] as any[], previews: 0 }
  await setupPos(page, {
    splitTender: true,
    extraRoute: async (route: any, path: string, _method: string, req: any) => {
      if (path.endsWith('/sync/point-holds')) {
        const body = req.postDataJSON()
        server.holds.push(body)
        if (server.hold === 'down') { await route.abort('failed'); return true }
        const refused = server.hold === 'not_enough' && body.points > 30
        await route.fulfill({ status: 200, json: { data: { held: !refused && body.points > 0, reason: refused ? 'not_enough' : '', available: refused ? 30 : 0 } } })
        return true
      }
      if (path.endsWith('/sync/loyalty-preview')) {
        server.previews++
        const gift = page.__a24.products[1]
        await route.fulfill({ status: 200, json: { data: server.gifts ? [{ conditionId: 'loyalty-one', conditionName: 'Customer gift', rewardProductIds: [gift.id], products: [gift] }] : [] } })
        return true
      }
      return false
    },
  })
  const box = () => page.evaluate(() => JSON.parse(localStorage.getItem('mandalika.pos.outbox') || '[]'))
  const body = () => page.locator('body').innerText()
  const fresh = async () => {
    await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith('mandalika.pos.openCart.')) localStorage.removeItem(k) })
    await page.reload()
    await page.getByRole('button', { name: /^Synthetic Scent/ }).first().waitFor()
    await page.getByRole('searchbox').fill('SYN-M')
    await page.getByRole('searchbox').press('Enter')
    await page.getByRole('button', { name: '+ Pelanggan', exact: true }).click()
    const search = page.getByRole('textbox', { name: 'Cari pelanggan dengan nomor telepon' })
    await search.fill(page.__a24.customer.phone)
    await search.press('Enter')
    await page.getByRole('button').filter({ hasText: 'Synthetic Customer' }).click()
  }
  const pay = async () => {
    await page.getByRole('button', { name: 'Bayar', exact: true }).click()
    await page.getByRole('button', { name: 'QRIS', exact: true }).click()
  }
  const usePoints = async () => {
    await page.getByRole('button', { name: /^Tukar [0-9]+ poin/ }).click()
    await page.getByRole('button', { name: 'Semua', exact: true }).last().click()
  }
  const confirm = () => page.getByRole('button', { name: /^Konfirmasi Rp/ }).click()
  const sold = async () => {
    await page.getByRole('heading', { name: 'Pembayaran Berhasil', exact: true }).waitFor()
    return (await box()).at(-1)
  }

  // Held points: the hold names the uuid the sale is queued with, and nothing is asked after the tap.
  await fresh(); await pay(); await usePoints()
  await page.getByText('Poin dikonfirmasi', { exact: true }).waitFor()
  await confirm()
  let item = await sold()
  assert(item.payload.pointsRedeemed === 100, 'held points are redeemed')
  assert(server.holds.at(-1).orderUuid === item.payload.orderUuid && server.holds.at(-1).points === 100, 'the hold names the sale')
  const asked = server.holds.length
  await page.waitForTimeout(1000)
  assert(server.holds.length === asked, 'no hold after the sale')
  out.push('held')

  // The connection drops after the server confirmed: the sale keeps its points and the total that was shown.
  await fresh(); await pay(); await usePoints()
  await page.getByText('Poin dikonfirmasi', { exact: true }).waitFor()
  page.__a24.netDown = true
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await page.getByRole('button', { name: 'Hapus poin', exact: true }).waitFor()
  await confirm()
  item = await sold()
  assert(item.payload.pointsRedeemed === 100 && item.payload.quotedTotal === 90000, 'the confirmed points stay offline: ' + item.payload.quotedTotal)
  assert((await body()).replace(/\s+/g, ' ').includes('TOTAL Rp 90.000'), 'the success view shows the total that was paid')
  out.push('offline-confirmed')
  page.__a24.netDown = false
  await page.evaluate(() => window.dispatchEvent(new Event('online')))

  // A split payment restored after a reload keeps its uuid, so the points entered again find the same hold.
  await fresh(); await page.getByRole('button', { name: 'Bayar', exact: true }).click(); await usePoints()
  await page.getByRole('button', { name: 'Split-Payment', exact: true }).click()
  await page.getByRole('button', { name: 'QRIS', exact: true }).click()
  await page.getByLabel('Jumlah pembayaran ini').fill('50000')
  await page.getByText('Poin dikonfirmasi', { exact: true }).waitFor()
  const add = page.getByRole('button', { name: '+ Tambah pembayaran', exact: true })
  await add.click()
  const uuid = server.holds.at(-1).orderUuid
  await page.reload()
  await page.getByRole('button', { name: 'Lanjutkan', exact: true }).click()
  await page.getByText('Sisa tagihan', { exact: true }).waitFor()
  await usePoints()
  await page.getByText('Poin dikonfirmasi', { exact: true }).waitFor()
  assert(server.holds.at(-1).orderUuid === uuid, 'the restored sale asks for the hold under its own uuid')
  await page.getByRole('button', { name: 'Tunai', exact: true }).click()
  await add.click()
  await confirm()
  item = await sold()
  assert(item.payload.orderUuid === uuid && item.payload.pointsRedeemed === 100, 'the restored split is queued with its points')
  out.push('restored-split')

  // Fewer points than asked: the number is lowered and confirmed.
  server.hold = 'not_enough'
  await fresh(); await pay(); await usePoints()
  await page.getByText('Saldo poin sekarang 30.', { exact: false }).waitFor()
  await page.getByText('Poin dikonfirmasi', { exact: true }).waitFor()
  assert((await body()).includes('Tersedia 30 poin'), 'the card offers what can be held')
  await confirm()
  item = await sold()
  assert(item.payload.pointsRedeemed === 30, 'the lowered number is redeemed')
  out.push('lowered')

  // No answer: the sale with points waits, and goes through without them.
  server.hold = 'down'
  await fresh(); await pay(); await usePoints()
  await page.getByText('Poin belum bisa diperiksa.', { exact: true }).waitFor()
  const before = (await box()).length
  await confirm()
  await page.getByText('Poin belum dikonfirmasi server.', { exact: false }).waitFor()
  assert((await box()).length === before, 'unconfirmed points are not queued')
  await page.getByRole('textbox', { name: 'Jumlah poin yang ditukar' }).or(page.getByRole('spinbutton', { name: 'Jumlah poin yang ditukar' })).fill('0')
  await confirm()
  item = await sold()
  assert(item.payload.pointsRedeemed === null, 'the sale goes through without points')
  out.push('unanswered')

  // A gift the checkout no longer lists is taken out and named.
  server.hold = 'held'
  await fresh(); await page.getByRole('button', { name: 'Bayar', exact: true }).click()
  await page.getByRole('button').filter({ hasText: 'Customer gift' }).click()
  await page.getByRole('button', { name: /Synthetic Tester · M/ }).click()
  await page.getByRole('heading', { name: 'Bayar', exact: true }).locator('..').getByRole('button', { name: 'Kembali' }).click()
  server.gifts = false
  await page.getByRole('button', { name: 'Bayar', exact: true }).click()
  await page.getByText('Hadiah Synthetic Tester dihapus karena syaratnya tidak terpenuhi lagi.', { exact: false }).waitFor()
  await page.getByRole('button', { name: 'QRIS', exact: true }).click()
  await confirm()
  item = await sold()
  assert(item.payload.items.length === 1, 'the gift is not sold')
  out.push('gift-removed')

  // Loyalty off: a sale with a customer asks nothing and carries no points.
  server.gifts = true
  page.__a24.snapshot.loyaltySettings.enabled = false
  page.__a24.version++
  await page.evaluate(() => localStorage.clear())
  await page.evaluate(() => localStorage.setItem('mandalika.pos.refresh', 'SYNTHETIC-NON-TOKEN'))
  await page.reload()
  await page.getByRole('button', { name: /^Synthetic Scent/ }).first().or(page.getByRole('heading', { name: 'Pilih outlet terminal ini' })).first().waitFor()
  const { passTerminalPicker } = await import('./pos-scenarios')
  await passTerminalPicker(page)
  await page.getByRole('button', { name: /^Shift aktif/ }).waitFor()
  const calls = [server.holds.length, server.previews]
  await fresh(); await pay()
  assert(!(await body()).includes('Hadiah & Poin'), 'no loyalty card')
  await confirm()
  item = await sold()
  assert(item.payload.customerId === page.__a24.customer.id && item.payload.pointsRedeemed === null, 'a plain sale with its customer')
  assert(server.holds.length === calls[0] && server.previews === calls[1], 'nothing is asked while loyalty is off')
  out.push('loyalty-off')
  return out
}
