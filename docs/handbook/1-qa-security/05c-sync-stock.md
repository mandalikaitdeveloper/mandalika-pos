# 5.3 Offline outbox and sync, and 5.4 Stock

**In short:** the tablet must keep selling without internet and must never lose or double a financial event.
The server must accept each event once and refuse what is wrong. Stock is a ledger: every change is a
movement, and the balance is the sum of the movements. Test the edges: kills, retries, clashes, caps.

## 5.3 Offline outbox and sync

### What the system does

- The tablet saves every financial event as an item in a durable queue (key `mandalika.pos.outbox`;
  `packages/sync/src/outbox.ts`). Item types: order, refund, void, shift open, shift close, cash flow,
  customer create, transfer receive. Item states: pending, sent, acked, failed.
- On Android the queue is kept in a native journal (`packages/sync/src/journalBoot.ts` and the native
  `OutboxJournalPlugin`). The browser POS does not have it.
- The engine sends the queue to `POST /sync/batch` in chunks of 25 items (`BATCH_MAX_ITEMS` in
  `packages/sync/src/engine.ts`). The server accepts at most 200 items and 8 MiB per request and answers 413
  beyond that (`backend/internal/handlers/batch_envelope.go`).
- Each item has an idempotency key. The server records a receipt per key (migration 0045). Result per item:
  `ok`, `duplicate` or `error`. An error carries a code and a `retryable` flag. Only items refused for a
  business reason are non-retryable and go to review. Anything unclassified (timeouts, dropped connections,
  server bugs) is treated as retryable so that a deploy can fix it.
- Work budget: the server stops after about 20 seconds per batch and answers the rest as retryable "Ditunda".
- **Offline cap (A05).** A tablet offline for more than 12 hours locks new sales, refunds and cash in/out
  until it reconnects. A warning shows from 10 hours; on the main screen it gives the time left. Shift close, shift open and customer create are not
  capped (the drawer must always close). Transfer receive is not capped either; its approval grant expires 12
  hours after it is minted, on the server clock. The server also refuses capped items (sale, refund, void,
  cash flow) it can prove were captured after 12 hours offline (`offline_expired`) and parks them for review. Evidence is a server-signed contact
  time plus the tablet's own offline measure; evidence that does not add up is flagged, never refused on its
  own (`backend/internal/sync/offlinecap.go`).
- The queue chip next to the shift bar shows connection state. Tapping it opens **"Koneksi & antrean"**
  (connection and queue): items saved on the tablet, items in **"Perlu ditinjau"** (needs review), and the
  actions **"Kirim sekarang"** (send now), **"Perbarui data"** (refresh data) and **"Bagikan log"** (share log),
  which reads **"Salin log"** (copy log) on a tablet that has no share window.
- Items the server refuses appear in the Backoffice **"Tinjauan Sinkron"** (tabs "Terbuka" and "Selesai").
  A manager with `resolve_sync_review` decides. The nav badge shows the open count. An entry closes by itself
  when the same item (same kind, same outlet) arrives after all, with the note "Sudah masuk ke server lewat kirim
  ulang."; an entry about different contents under one key stays for a person, and so does a sale's entry whose stored
  contents differ from the sale on the server.
  For such a sale the list and the detail show "Versi lain sudah ada di server", never "Sudah masuk ke server".
- Reference data (catalog, prices, outlets, settings) is pulled automatically while the cart is empty
  (`/sync/pull`, `/sync/version`).
- **What the server knows about a tablet's queue.** Each version check says how many items still wait to be sent
  and how long the oldest has waited (items in "Perlu ditinjau" are not counted). Pengaturan > Tablet POS marks a
  tablet as one to look at in two cases. The outlet's shift is open on the server and the tablet, in touch since it
  opened, has been silent for 3 hours or more: "Shift masih terbuka di server". Or its last report held data that had
  already waited 1 hour: "{n} data belum terkirim", with "saat itu" when the tablet has been away for more than 15
  minutes. The detail shows "Data belum terkirim" as of the last contact, or "Belum dilaporkan" (an app without the
  report, or a tablet whose stored queue was unreadable at some point, while nothing waits). The marks are hints, never proof; nothing is moved, parked or refused.
- **The number of tablets to look at** (sidebar badge on "Pengaturan", "Tablet POS (n)" on the tab, warning above the
  table) counts marked tablets of active outlets with a contact in the last 30 days. The badge and the tab number
  refresh every 5 minutes, the table and its warning every 12 seconds, so they can differ for a short time.
- **What the marks cannot see.** A tablet that has been offline since before the shift was opened. A tablet whose shift
  another tablet closed: the silent mark goes at once, even when the tablet still holds sales. A tablet whose cashier
  signed out looks silent, because it reports only while signed in. A queue that has just been sent can still show for
  up to 5 minutes.
- **A broken tablet.** Note which tablet it is and write down the cash count, then close the shift from another tablet
  and tell head office which sales may still be on the broken one. Closing the shift clears "Shift masih terbuka di
  server". Only a mark for old unsent data stays on the row; it leaves the number 30 days after the last contact.

### Preconditions

- The staging app on a tablet (most cases need it) and a QA cashier account bound to one outlet.
- The tablet at 0 items in the queue before each case.

### Test cases

**QA-SYNC-01: offline sale, reconnect, one order** (needs the staging app)

1. Open a shift online. Turn on airplane mode. Make three sales (cash, non-cash, one with a promotion).
2. Look at the chip: it shows offline and a count of saved items.
3. Turn airplane mode off. Wait, or tap **Kirim sekarang**.

Expected: the count falls to 0. Each sale appears once in "Laporan" > "Transaksi" with the offline capture time
and the right outlet. Stock fell by the right units. ERP outbox has three sale rows. Compare each order total,
tender and promotion breakdown with the same cart sold online; they must match.

**QA-SYNC-02: duplicate delivery** (needs the staging app)

1. Make an offline sale. Reconnect, and kill the app while the batch is in flight (or cut the connection
   after the request leaves). Restart and let it send again.

Expected: one order only. The second send returns `duplicate`. Stock and shift cash moved once. Using the API,
replay the same `POST /sync/batch` body twice and check the same.

3. Through the API, send the key of a stored sale again in `POST /sync/batch` with another quantity, twice.

Expected: both answers are `duplicate` with the first sale's id, nothing is sold, and "Tinjauan Sinkron" holds one
open entry "Nomor unik sudah dipakai transaksi lain" with the badge "Versi lain sudah ada di server". Close it at
the end.

**QA-SYNC-03: kill and restart with a full queue** (needs the staging app)

1. Make five offline sales. Force-stop the app. Reopen it offline.
2. Reboot the tablet. Reopen.

Expected: all five items are still in the queue after each restart and sync once online. No empty queue after a
failure. (A boot problem must show an error, never an empty queue.)

**QA-SYNC-04: order of events** (needs the staging app)

1. Open a shift online (opening needs the server), then go offline. Sell twice, add a cash flow, open
   "Rekap Shift", enter the counts and press "Tutup Shift". Reconnect.

Expected: the server applies them so that the shift, its sales and its close agree. A close that arrives
before an earlier sale is held ("Tutup shift ditunda") until the sale is stored, then applied. The shift
recap equals the sum of the events.

**What the closing screen shows without a fresh answer of the server** (offline, or online when the answer
takes longer than 1.5 seconds, or while this tablet still has a sale, refund, void or cash entry of the shift
to send). It is the shift of the header, never an older copy of another shift:

| Situation | Screen |
|---|---|
| The tablet has a copy of this shift | Shift, count fields, "Tutup Shift", a banner "Angka sementara: data server terakhir (date, time) …". Sales and cash entries of this tablet that are not in the copy are added. |
| No copy, or only one from before this shift | The same, with the banner "… data server untuk shift ini belum ada …". Only this tablet's transactions are counted. |
| The opening is still waiting to be sent | The shift shows, "Tutup Shift" is off, with the reason. |
| Closed, not yet sent | "Tutup Shift sudah tersimpan di tablet …", no count fields. "Buka Shift Baru" only when online. |
| No shift | "Buka Shift Baru" if the tablet has a stored answer, else the load error. |

Refunds that were sent after the copy stay taken off, also refunds of older sales and of another outlet's
sales, in the method they were paid out in. One case is missing until the next load: a part refund of a sale of
which another tablet had refunded a part before. Without a copy, only refunds made on this tablet are taken off.
Once everything of this shift has been sent, the figures of the server are loaded again.

Sales that need review are named and not counted. Lines under "Total seharusnya" say how many sales are not
sent yet; with blind count the money shows only after all counts are entered. A difference shown offline is
not final: do not change a right count.

**QA-SYNC-04b: closing offline, and two tablets**

1. Online, open "Rekap Shift" once. Go offline, make one cash sale and one "Kas keluar", then open "Rekap
   Shift" again. Enter right counts and close. Reconnect.
2. Two tablets at one outlet: keep "Rekap Shift" open on the first with counts typed, close the shift on the
   second, then press "Tutup Shift" on the first. Repeat with a new shift opened on the second.

Expected: step 1 shows no difference for right counts, and the Backoffice shows the same totals after
reconnecting; no new shift opens by itself. Step 2: nothing is closed with the first tablet's counts. The
first tablet says that the shift changed, shows the shift that is open now (or "Buka Shift Baru"), and its
count fields are empty.

**QA-SYNC-04c: refunds and unsent sales in the provisional figures**

1. Open "Rekap Shift" once. Refund in cash a sale of an earlier shift and wait until the badge shows nothing
   left to send. Go offline and open "Rekap Shift" again.
2. Make one sale offline. Reconnect while the server still cannot take it (or open "Rekap Shift" before it is
   sent).

Expected: step 1 has the refund taken off "Total seharusnya", so a right count shows no difference. Step 2 keeps
the sale in the total, shows the "Angka sementara" banner and asks a count for every method; the banner goes
once the sale is sent.

**QA-SYNC-05: clash goes to review**

1. Two tablets (or one tablet and the API) at the same outlet: refund the same sale's units twice while one is
   offline. Reconnect the offline one.

Expected: the second refund is refused and parked. The tablet shows it under "Perlu ditinjau" with a plain
sentence and "Detail teknis". The Backoffice "Tinjauan Sinkron" > "Terbuka" shows it with who, when and why.
A manager resolves it; the item moves to "Selesai". Nothing is deleted by the system. A receipt number can belong
to more than one sale: compare the time and the amount too.

**QA-SYNC-06: offline cap** (needs the staging app)

1. Leave a tablet offline past 10 hours (overnight is simplest). Check the warning at 10 hours.
2. After 12 hours try a sale, a refund, a cash flow, and a shift close.

Expected: sale, refund and cash flow are locked with "Tablet offline lebih dari 12 jam…". Shift close works.
After reconnecting, sales are possible again and existing queued items remain safe. Do not "test" this by
moving the tablet clock: a changed clock is a different test (`QA-SYNC-07`).

**QA-SYNC-07: clock changes** (needs the staging app)

1. Move the tablet clock forward a day, sell offline (once with a promotion applied), reconnect, then restore
   the clock.

Expected: sales are accepted, but the server logs the evidence as inconsistent. A `clock_skew` discount
warning is added to the order only when a promotion or code was applied. The sale's business day is its
shift's date; with no shift, the tablet's capture time counts only between 7 days before and 5 minutes
after the server's receive time, otherwise server time wins (migration `0059`). Record what you see.

**QA-SYNC-08: batch limits (API)**

1. Post a batch with 201 items, a body above 8 MiB, an item with an unknown field, an item with a missing
   idempotency key, and a malformed envelope.

Expected: 201 items and an oversize body get 413 "batch too large". A missing or blank idempotency key, or a
malformed envelope, gets 400 "invalid body" for the whole batch, and nothing in it is applied. An unknown
field on an item is ignored, not refused (only `type`, `idempotencyKey`, `payload` and `envelope` are read;
`backend/internal/handlers/batch_envelope.go`). Use throwaway items (such as an empty-cart attempt) so you
do not create real sales.

**QA-SYNC-09: tablet bound to a user and outlet**

1. Queue items as cashier A. Try to sign in on the same tablet as cashier B with items still queued. Use
   **Lepas terminal** with items queued.

Expected: queued events keep their original actor and outlet; B cannot send A's items as B. "Lepas terminal"
(in Pengaturan on the tablet) stays disabled while items wait to be sent ("Tunggu sampai terkirim") or a
review item has no owner stamp ("Hubungi admin untuk yang perlu ditinjau"). Review items that carry an
owner stamp stay in the queue and do not block it (`apps/pos/src/lib/queueGuard.ts`).

**QA-SYNC-10: reference data pull**

1. In the Backoffice change a product price and add a product. On the tablet, with the cart empty, wait.
2. Offline: sell, reconnect, and check the stock shown on the tablet.

Expected: the tablet picks up the change without a restart (or after **Perbarui data**). Sold stock does not
reappear after reconnect (the server stock sequence prevents a stale pull from restoring units).

**QA-SYNC-11: bad parent**

1. Queue an order that points at a customer not yet created on the server (create the customer offline too).

Expected: both sync in order. A missing parent is retried, not sent to review.

**QA-SYNC-12: a deleted customer leaves the tablet** (needs the staging app)

1. With a made-up customer: find and attach them once, then save a cart for them as a held order. Put the tablet
   in airplane mode.
2. Delete the customer in the Backoffice (admin). Reconnect the tablet and wait for the pull.

Expected: the customer is gone from "Terakhir dilayani di tablet ini" and from the phone search. The held order
has no customer, and if it was named after them it is now "Pesanan HH:MM"; its items, promotions and notes stay.
A code that was theirs alone is gone from it. A cart saved as held after the pull, with that customer still
selected, is stored the same way.
A customer already selected on the open sale stays, with the same total, and the sale can be finished. Waiting
items are sent as they were. "Lepas terminal" empties the list of recent customers and the saved copies of
Riwayat and the recap; held orders stay. The tablet forgets only at a pull, so one that stays offline still shows
the customer.

### Negative and edge cases

- Queue 60 items to test chunking (3 batches of 25 at most). Everything arrives once, in order.
- A very slow network (throttle the tablet's connection): items stay queued, no duplicates, no data loss.
- Server error mid-batch (ask the backend dev for a way to induce a 5xx on staging): the items become
  retryable and finish later.
- Corrupt queue rows are moved to a quarantine key, never deleted.

### ERP side effects to verify

- A queued sale creates its ERP outbox row when the server stores it, not when the tablet captured it.
- A duplicate delivery creates no second ERP row.

## 5.4 Stock

### What the system does

- Stock is a ledger. `ledger.Record` (`backend/internal/ledger/ledger.go`) is the single door: every sale,
  refund, void, receipt, adjustment, write-off, count, transfer and stock-in/out writes movements inside the
  caller's transaction, with ids derived from dedupe keys. The balance equals the sum of the movements.
- The "Stok Produk" view, the stock card ("Kartu stok") and the exports read the ledger.
- **Guard D13:** renaming or deleting a variant, deleting a product or deleting a warehouse is refused with 409
  while stock is non-zero.
- **Stok Masuk/Keluar** (stock in/out, under "Inventori"): a document with up to 500 lines, each with a
  direction and a reason code. In reasons: factory delivery, warranty, found, data entry, other. Out reasons:
  damaged, expired, lost, tester or sample, gift or promo, data entry, other. The flow is draft, submit,
  approve (a different person) or reject (needs a note). The person who touched a document cannot approve it;
  the submitter cannot reject it (use cancel). A document may be dated up to 7 days back, but not before the
  outlet's last stock count. The reason code goes to the ERP as the flag `reason:<code>`.
- **Adjustments** need approval (the adjustment request flow in "Persetujuan Stok") only while the inventory
  approval setting is on (`inventory_approval_required`, default off, migration `0072`). Then a direct
  adjustment answers 409 `approval_required`, and every count with a difference also waits for approval.
  With the setting off, an adjustment applies at once. Approve routes have their own rate bucket.
- **Approvers** (adjustments, counts, Stok Masuk/Keluar, store returns): an admin, or a user whose role is
  listed in the approver-roles setting (`receive_approver_roles`, default empty, so admins only) and who
  covers the outlet. Nobody who took part in the document may approve it, admins included
  (`backend/internal/write/inventory_approval.go`).
- **Stock count ("Opname")**: freeze, count, submit with a reason, approve. A completed count applies deltas
  against the frozen or baseline quantity, so later sales are not overwritten (A14). Saving a line whose stock moved
  since the count started asks when the shelf was counted (before or after the movement, or count again); a scanner
  file asks once for all moved lines and can skip them. The question only covers stock that moved after the count was
  started, so the shelf is counted after "Mulai", never before; the time it names for a transfer receipt is when the
  goods were first counted in, not when they were booked. A sale sold before its line was counted and stored after it
  is marked "perlu dihitung ulang": the count shows it, and a person who counts stock either starts a recount of the
  marked lines or closes the mark with a reason. A refund or void made on a tablet before the line was counted and stored
  after it marks the line the same way, one mark per returned item. So does a transfer receipt booked after its goods were
  first counted in (a tablet that was stuck, or a count that waited for approval) when the line was counted in between.
  Stock is never corrected by itself. Before starting or finishing an
  outlet count the Backoffice lists tablets without recent contact, tablets that reported unsent data and sales, refunds,
  voids and receipts waiting in "Tinjauan Sinkron". The last line is "Server tidak bisa melihat antrean tablet. ..."; only when at least one tablet
  is listed, all are in contact and all have reported their queue it reads "Laporan antrean bisa terlambat beberapa
  menit. ...". Either way, check on each tablet that everything is sent. Before
  starting, finishing or submitting a count, of an outlet or a warehouse, it also names the transfer receipts that
  wait for approval there: their bottles are on the shelf but not yet in the stock.
- **Transfers** (product): create, send, receive, cancel. A concurrency fix (A13) stops two receivers from
  applying the same transfer twice. The POS can receive a transfer (queued item type `transfer_receive`). Who may
  send, take back and receive follows outlet coverage (3.4); the buttons show only to a person who may press them,
  everybody else reads who acts next ("Menunggu dikirim oleh ...", "Menunggu diterima oleh ..."). A receipt names
  every line of the transfer exactly once, with 0 for what did not arrive.
- **A transfer received with a difference** while stock approval is on waits for a second person. The transfer stays
  "Dikirim", no stock moves (also not for the lines that match), and it can be neither received nor cancelled until
  decided. The decision is in "Persetujuan Stok" (kind "Penerimaan Transfer"), by an approver who covers the
  receiving outlet (the sending one when a warehouse receives). Whoever counted it can neither
  approve nor reject; whoever typed the PIN, created or sent it can reject but not approve. Rejecting (with a note) lets it be received again.
  A tablet gets the receipt accepted, with no receipt slip (Tanda Terima), and the transfer leaves its list; an app
  with this update also says "Penerimaan dengan selisih menunggu persetujuan. Stok bertambah setelah disetujui."
  A Retur ke Gudang check-in does not wait (it has its own approval), and ingredient transfers never wait.
- **Permintaan Barang** (requisition) and **Retur ke Gudang** (store return) are requested by an outlet and
  approved by a different person.
- **Stock levels:** the "Stok rendah" and "Stok berlebih" views use the min and max per outlet.
- **Oversell:** a sale that drives stock below zero is accepted and recorded as an exception (A44). The "Stok
  Minus" report tab and the badge in the sidebar show it until it is acknowledged.

### Preconditions

- Two or more outlets and at least one warehouse with stock; two supervisor accounts that both have
  `manage_inventory`; an admin (ask the SA) for approvals that need it.
- Ask the SA what staging has for the approver-roles setting and the inventory approval setting (not
  verified). A supervisor can approve only if `manager` is in the approver roles; otherwise the second
  person must be an admin.
- Note the starting stock of every product you use at every location.

### Test cases

**QA-STK-01: sale and refund movements**

1. Sell 2 of product P at outlet A. Refund 1. Open the stock card of P at A.

Expected: two movements (sale -2, refund +1), each with the order number, in time order, with a running
balance that matches "Stok Produk". The ledger export for the same range sums to the same net.

**QA-STK-02: goods receipt ("Barang Masuk")**

1. Receive 10 units of P into warehouse W through "Barang Masuk" and then into outlet A.

Expected: W rises by 10 (stock card: receipt). A document number is assigned. The ERP outbox row for a
warehouse document stays "ditahan" (held) for the real ERP (warehouse documents are not accepted yet; this is
expected).

**QA-STK-03: Stok Masuk/Keluar, happy path**

1. As supervisor 1 create a document with one "in" line (reason "found") and one "out" line (reason "damaged"),
   a note, and today's date. Submit.
2. As supervisor 2 (an approver, see Preconditions) open "Persetujuan Stok" and approve.

Expected: stock changes only after approval. The stock card shows the movements with the document number and
reason. The ERP outbox has stock documents carrying `reason:<code>` flags.

**QA-STK-04: Stok Masuk/Keluar, rules**

1. Try: approve your own document; reject your own; reject with no note; a line with a reason from the wrong
   direction; 501 lines; a date 8 days back; a date before the outlet's last stock count; a note over 500
   characters; zero lines.

Expected: each is refused with a clear message. No stock changes.

**QA-STK-05: adjustment with approval** (needs the inventory approval setting on; ask the SA)

1. Create an adjustment request (for example -3 on P). Reject one request and approve another. Click approve
   many times fast.

Expected: stock changes only on approval and only once. A burst of approvals is rate limited with 429.

**QA-STK-06: stock count lifecycle**

1. Create a count for outlet A. Count some items with a variance. Make a sale of one counted item after the
   freeze. Submit with a count reason. Have a second person approve.

Expected: saving the line of the sold item asks when the shelf was counted, and the delta follows the answer
(before the sale: against the frozen quantity; after it: against the stock at save time). The sale made after the
freeze is not undone. The approved count shows in the stock card as a count movement. A completed count cannot be
edited again. Reject and cancel paths leave stock unchanged.

2. With a tablet offline, sell one item of outlet A. Count and complete that item (the count includes the sale's
   effect on the shelf). Bring the tablet online.

Expected: the sale is accepted and takes its stock; the count shows "perlu dihitung ulang" for the line, on the
Inventori menu as well. "Hitung ulang baris ini" starts a count of only that line; completing it clears the mark.
"Tutup tanda" needs a reason and changes no stock. A sale made after the line was counted is not marked.

3. With a tablet offline, refund one item sold earlier (the bottle goes back on the shelf). Count and complete that item.
   Bring the tablet online.

Expected: the refund is accepted and returns its stock; the count lists it as "Refund <nomor>" (a void as "Batal
<nomor>") for a recount. An online refund made after the count is not marked.

**QA-STK-07: stock count import**

1. Import a CSV count file with a bad row, then a good file. Re-upload the same good file.

Expected: the preview lists errors per row. Apply is all or nothing. A retry does not duplicate.

2. Start a count, sell one of its items, then upload a file that counts it.

Expected: the preview says how many lines moved and "Terapkan" stays off until one of the three answers is chosen.
"Lewati" stores the other lines only; "Setelah" compares the moved line with the stock now, "Sebelum" with the
stock at the start.

**QA-STK-08: transfer**

1. Create a transfer from warehouse W to outlet A. Send it. Receive on the POS (or Backoffice). Try to receive
   twice, from two sessions at once.

Expected: stock leaves W on send, arrives at A on receive, once. A second receive is refused. Cancel before
send restores nothing because nothing moved; cancel after send follows the documented rule (record it).

**QA-STK-08b: transfer between two outlets, with a difference**

1. Turn stock approval on. Create a transfer from outlet A to outlet B. As a manager of B only, look for "Kirim".
2. As a manager of A, send it. As the same person, look for "Terima".
3. As a manager of B, receive one bottle less than sent. Look at the stock of B, then start (and cancel) a count at B.
4. As the counter, open "Persetujuan Stok". As another approver of B, reject, receive again with a difference, approve.

Expected: B cannot send and A cannot receive (each reads who acts next). The stock of B does not change until the
approval, the count's start dialog names the waiting transfer, the counter has no "Setujui" or "Tolak", and after the
approval the stock of B holds exactly the counted number.

**QA-STK-09: transfer receive offline** (needs the staging app)

1. Cut the network. Open "Terima Transfer", open a transfer and change a count.
2. Press "Konfirmasi Penerimaan", then "Tutup" on the approval window.
3. Reconnect. Press "Konfirmasi Penerimaan" again, get the approval, and cut the network right after it.
4. Reconnect.

Expected: offline the list and the form say that the approval needs the internet, and the counted numbers and the
reason are still there after the approval window is closed. The approved receipt is saved on the tablet and applies
once after step 4. A competing receive is parked for review, not retried forever (A03).

**QA-STK-10: requisition and store return**

1. As an outlet user with `request_stock` create a "Permintaan Barang" and send it. As a different manager
   approve it. Do a "Retur ke Gudang" from the outlet.

Expected: the requester cannot approve their own request. Stock moves follow the documents. The ERP row for a
warehouse side stays held.

**QA-STK-11: min and max**

1. Set a par (min) and a max for P at A. Sell down below the min. Stock above max.

Expected: "Stok rendah" and "Stok berlebih" views list P correctly. Changes to par or max need `manage_inventory`.

**QA-STK-12: guard on delete and rename**

1. Try to delete a variant that has stock, rename a linked variant, delete a product with stock, delete a
   warehouse with stock.

Expected: 409 for each. Variants linked to the ERP also lock size and SKU.

**QA-STK-13: oversell exception**

1. Sell more units than are in stock.

Expected: the sale is accepted, stock goes negative, an exception row appears in "Stok Minus" and the badge
in the sidebar. Acknowledge it. A later refund of that sale behaves (check the stock card).

**QA-STK-14: ledger invariant**

1. After a day of tests, compare for three products: "Stok Produk" balance, the stock card running balance,
   and the sum of the ledger export.

Expected: all three agree. Any difference is a high severity bug. Also compare with the ERP document totals
for the same product (see 5.5).

### Negative and edge cases

- Two users approve the same document in the same second: one wins, the other is refused.
- Backdated documents must not change the stock of the days already counted.
- A very large stock count import (several thousand rows) finishes or fails cleanly; it is limited to 50,000
  rows and 16 MiB.

### Offline, sync and ERP side effects to verify

- Every movement that matters to the ERP creates an `erp_outbox` row in the same transaction. Check the
  count of outbox rows against the count of documents you made.
- Warehouse documents stay "ditahan" (held) on the real ERP by design.
