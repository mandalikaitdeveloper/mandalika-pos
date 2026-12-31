// Receiving goods without the server, and the windows under a keyboard. POS-RECEIVE-TRANSFER: a refused or closed
// approval keeps the counted numbers; a receipt that waits on the tablet is not offered again, and the transfer
// leaves the list once the server took it. posWindows: Menu and Rekap Shift hold the focus and close with Escape.
import type { ScenarioPage } from './fixture';
import { setupPos } from './pos-scenarios';

const CASHIER = { role: 'cashier', permissions: ['create_order'] };

const receiveServer = (page: ScenarioPage) => {
  const state = { refuse: true, received: false, park: false };
  const transfer = {
    id: 'tr-1', transferNo: 'TR-2026-00007', status: 'in_transit', createdAt: '2026-10-26T01:00:00.000Z',
    source: { kind: 'warehouse', id: 'w', name: 'Gudang Sintetis' }, dest: { kind: 'outlet', id: 'o', name: 'Synthetic Outlet' },
    items: [{ productId: '00000000-0000-4000-8300-000000000001', productName: 'Synthetic Scent', variantSize: 'M', sentQty: 5 }],
  };
  const extraRoute = async (route: any, path: string, _method: string, req: any) => {
    if (state.park && path.endsWith('/sync/batch')) {
      const sent = req.postDataJSON();
      page.__a24.writes.push(sent);
      const results = sent.items.map((i: any) => ({ idempotencyKey: i.idempotencyKey, status: 'error', error: 'Synthetic review', code: 'rejected', retryable: false }));
      await route.fulfill({ status: 200, json: { data: { processed: results.length, version: 1, results } } });
      return true;
    }
    if (path.endsWith('/sync/inbound-transfers')) {
      await route.fulfill({ status: 200, json: { data: state.received ? [] : [transfer] } });
      return true;
    }
    if (path.endsWith('/sync/receive-approvers')) {
      await route.fulfill({ status: 200, json: { data: [{ userId: 'spv', displayName: 'Synthetic Approver' }] } });
      return true;
    }
    if (path.endsWith('/sync/transfer-receive-approvals')) {
      if (state.refuse) {
        await route.fulfill({ status: 403, json: { error: 'PIN salah atau penyetuju tidak berwenang' } });
        return true;
      }
      page.__a24.netDown = true; // the network goes right after the approval
      await route.fulfill({ status: 200, json: { data: { approvalGrantId: 'grant-1' } } });
      return true;
    }
    return false;
  };
  return { state, extraRoute };
};

export const posReceiveTransfer = async (page: ScenarioPage) => {
  const assert = (v: unknown, m: string) => { if (!v) throw Error(m); };
  const result: any[] = [];
  const srv = receiveServer(page);
  await setupPos(page, { user: CASHIER, extraRoute: srv.extraRoute });
  page.__a24.ackBatch = true;
  const openList = async () => {
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('button', { name: /^Terima Transfer/ }).click();
    await page.getByRole('heading', { name: 'Terima Transfer', exact: true }).waitFor();
  };
  const row = () => page.getByRole('button', { name: /TR-2026-00007/ });
  const count = page.getByRole('textbox', { name: 'Diterima' });
  const reason = page.getByRole('textbox', { name: /Alasan selisih/ });
  const askApproval = async () => {
    await page.getByRole('button', { name: 'Konfirmasi Penerimaan', exact: true }).click();
    await page.getByLabel('PIN', { exact: true }).fill('123456');
    await page.getByRole('button', { name: 'Setujui', exact: true }).click();
  };

  const network = async (up: boolean) => {
    page.__a24.netDown = !up;
    await page.evaluate((e) => window.dispatchEvent(new Event(e)), up ? 'online' : 'offline');
  };
  const needsServer = page.getByText('Persetujuan penerimaan butuh internet.', { exact: false });

  await openList();
  await row().waitFor();
  assert(await needsServer.count() === 0, 'no notice while online');
  await network(false);
  await needsServer.waitFor();
  await network(true);
  await needsServer.waitFor({ state: 'detached' });
  await row().click();
  await count.fill('3');
  await reason.fill('botol pecah');
  await askApproval();
  await page.getByText('PIN salah atau penyetuju tidak berwenang').waitFor();
  await page.getByRole('button', { name: 'Batal', exact: true }).click();
  assert(await count.inputValue() === '3' && await reason.inputValue() === 'botol pecah', 'a refused approval keeps the count and the reason');
  // Escape goes back to the list, like "Kembali": the numbers stay as long as the panel is open.
  await page.keyboard.press('Escape');
  await row().click();
  assert(await count.inputValue() === '3' && await reason.inputValue() === 'botol pecah', 'leaving the form keeps the count and the reason');
  result.push({ countsKept: true });

  srv.state.refuse = false;
  await askApproval();
  await page.getByRole('heading', { name: /Terima Transfer/ }).waitFor({ state: 'detached' });
  await openList();
  await page.getByText('Menunggu dikirim', { exact: true }).waitFor();
  assert(await row().count() === 0, 'a waiting receipt is not offered again');
  result.push({ waiting: true });

  // Held for review: the transfer is offered again, and a second count of it is saved.
  srv.state.park = true;
  await network(true);
  await page.getByText('Perlu ditinjau', { exact: true }).waitFor();
  await row().click();
  await count.fill('5');
  await askApproval();
  await page.getByRole('heading', { name: /Terima Transfer/ }).waitFor({ state: 'detached' });
  await openList();
  await page.getByText('Menunggu dikirim', { exact: true }).waitFor();
  result.push({ countedAgain: true });

  srv.state.park = false;
  srv.state.received = true;
  await network(true);
  await page.getByText('Tidak ada transfer masuk.').waitFor();
  const sent = page.__a24.writes.flatMap((w: any) => w.items ?? []).filter((i: any) => i.type === 'transfer_receive');
  assert(new Set(sent.map((i: any) => i.idempotencyKey)).size === 2, 'the held receipt and the second count were sent');
  result.push({ sent: sent.length, listCleared: true });
  return result;
};

export const posWindows = async (page: ScenarioPage) => {
  const assert = (v: unknown, m: string) => { if (!v) throw Error(m); };
  await setupPos(page);
  const focusInside = () => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
  const open = async (name: string) => {
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('dialog', { name: 'Menu' }).waitFor();
    if (name !== 'Menu') await page.getByRole('button', { name, exact: true }).click();
    await page.getByRole('dialog', { name }).waitFor();
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      assert(await focusInside(), name + ': Tab stays inside');
    }
  };
  const gone = (name: string) => page.getByRole('dialog', { name }).waitFor({ state: 'detached' });

  // The small shift popover: Escape closes it with the focus still on its chip, and from inside it.
  const chip = page.getByRole('button', { name: /^Shift aktif/ });
  const popover = page.getByRole('button', { name: 'Tutup Shift', exact: true });
  const chipFocused = () => page.evaluate(() => document.activeElement?.getAttribute('title') === 'Detail shift');
  for (const from of ['chip', 'popover']) {
    await chip.click();
    await popover.waitFor();
    if (from === 'popover') await popover.focus();
    await page.keyboard.press('Escape');
    await popover.waitFor({ state: 'detached' });
    assert(await chipFocused(), 'the focus is on the shift chip (' + from + ')');
  }
  await open('Menu');
  await page.keyboard.press('Escape');
  await gone('Menu');
  await open('Rekap Shift');
  await page.keyboard.press('Escape');
  await gone('Rekap Shift');
  // With a count typed, leaving asks first.
  await open('Rekap Shift');
  await page.getByLabel('Terhitung').nth(0).fill('5000');
  await page.keyboard.press('Escape');
  await page.getByText('Hitungan belum disimpan. Tutup?').waitFor();
  await page.keyboard.press('Escape');
  await page.getByText('Hitungan belum disimpan. Tutup?').waitFor({ state: 'detached' });
  assert(await page.getByLabel('Terhitung').nth(0).inputValue() !== '', 'the typed amount stays');
  await page.getByRole('button', { name: 'Kembali ke Kasir' }).click();
  await page.getByRole('button', { name: 'Tutup', exact: true }).last().click();
  await gone('Rekap Shift');
  return { menu: true, recap: true, askedBeforeLeaving: true };
};
