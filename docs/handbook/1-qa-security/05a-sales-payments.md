# 5. Test scenarios for the critical flows

**In short:** every critical flow is written as test cases with an ID. Each case says what to do on staging
and what you must see in the apps, Backoffice, reports and stock. Chapter 5 is split in five files: 5.1
sales and payments (this file), 5.2 refunds and voids, 5.3 offline sync, 5.4 stock, 5.5 ERP, 5.6 auth
(5.7 to 5.9 are private), 5.10 to 5.12 OTA, APK and reports.

## 5.0 How to read the test cases

- **Run on staging.** Use the staging browser POS for sale logic, and the staging APK for anything that
  needs offline durability, printing or updates.
- A case marked **needs the staging app** cannot be run in the browser POS, because it has no native journal,
  printing or updates. Ask the SA for a tablet. Without one, record the case as Blocked.
- "Ask the SA" means the step needs admin access or a change you may not make yourself.
- Use made-up customers. Do not use real names or phone numbers from the copied data.
- Amounts are Indonesian rupiah, whole numbers in practice. The payment tolerance is Rp1.
- Write the order number of every test sale in your notes. You need it to cross-check reports, stock and ERP.
- After each flow, check the **three places**: the Backoffice order or report, the stock card
  ("Inventori" > "Stok Produk" or the stock card of the variant), and the "Integrasi ERP" outbox.

Common preconditions for all POS cases:

1. A QA cashier account (profile Sales) bound to a staging outlet that has stock for the products you sell.
2. A shift open on that outlet ("Buka Shift" with an opening cash amount) unless the case says otherwise.
3. At least two sellable products with a price and stock. Note the stock before you start.
4. The payment methods you need exist and are on (Backoffice "Pengaturan" > "Transaksi", payment methods card).

## 5.1 Sales and payments

### What the system does

- An online sale is `POST /orders` (`backend/internal/service/order.go`). The server keeps the item prices the
  tablet captured, applies promotions, calculates the total, judges the payment, and writes the order, its lines,
  its payment lines (`order_tenders`), the stock movements and the ERP outbox row in one transaction.
- An offline sale is queued in the tablet outbox and arrives through `POST /sync/batch`
  (`backend/internal/sync/`). The server judges it the same way, but never refuses a short payment: it
  accepts and flags it.
- Payment judging (`backend/internal/service/tender.go`, `tender_split.go`): the tolerance is Rp1. A single
  cash line shorter than the total is **refused online** (HTTP 422) and **accepted with a flag**
  (`cash_short`) from the queue. A non-cash line that differs from the total by more than Rp1 is accepted
  and flagged (`noncash_amount_mismatch`). A split sale has at most 4 payment lines (each reference at most
  64 characters), and only one cash line online (a second cash line online is refused with 422; in a queued
  sale the cash lines are merged and flagged `tender_cash_merged`). In a split sale, money that does not
  cover the total is refused online (422) and flagged `tender_short` from the queue; non-cash lines that
  together exceed the total are flagged `noncash_overpay`.
- "Split-Payment" is offered on the tablet only when the setting is on in "Pengaturan" > "Transaksi".
- The Backoffice shows tender warnings with these labels (`apps/backoffice/src/lib/splitPayment.ts`):
  "Tunai kurang dari total" (`cash_short`), "Nominal non-tunai beda dari total" (`noncash_amount_mismatch`),
  "Uang yang diterima kurang dari total" (`tender_short`), "Pembayaran non-tunai melebihi total"
  (`noncash_overpay`), "Beberapa baris tunai digabung jadi satu" (`tender_cash_merged`).

### Test cases

**QA-SALE-01: cash sale, exact amount**

1. Add one product, quantity 1, to the cart. Tap **Bayar**.
2. Choose cash, enter exactly the total. Confirm.

Expected: the sale completes and a receipt number appears. In "Laporan" > "Transaksi" the order shows the
right total, cash method and your outlet. Stock of the variant drops by 1 (stock card shows a sale movement
with that order number). The shift's expected cash rises by the total. An ERP outbox row of kind sale exists
in "Integrasi ERP".

**QA-SALE-02: cash sale with change**

1. Sell a product. At payment enter a cash amount larger than the total (for example Rp 100.000 for a
   Rp 85.000 sale).

Expected: the screen shows the change due. The order stores the amount received and the change. The shift
cash rises by the total (not by the amount received).

**QA-SALE-03: non-cash sale**

1. Sell a product and pay with a non-cash method (card, transfer or QRIS, whichever is on). Enter a
   reference if the screen asks.

Expected: the order shows that method and reference. The shift summary counts it as non-cash, not as drawer
cash. The ERP document carries the tender.

**QA-SALE-04: split payment, cash plus non-cash**

1. Make sure "Split-Payment" is on (ask the SA if it is off).
2. Sell items worth Rp 200.000. Choose split. Add a QRIS line of Rp 120.000 and a cash line of Rp 100.000.

Expected: the order shows the split method with both lines; applied amounts sum to the total; change is Rp
20.000 on the cash line. "Laporan" shows the order once, not twice.

**QA-SALE-05: split payment limits**

1. In split mode try to add a fifth payment line.
2. Add a method reference longer than 64 characters.
3. Try two cash lines.

Expected: the tablet blocks the fifth line, the long reference and the second cash line. Over the API
(`POST /orders`) five tender lines or a reference over 64 characters get 400; two cash lines get 422 "Hanya
boleh satu pembayaran tunai per transaksi, gabungkan menjadi satu baris tunai". No order is written.

**QA-SALE-06: cash shortfall**

1. On the tablet, try to pay a Rp 85.000 total with cash of Rp 50.000.
2. Using the API with your token, post an online order with a cash payment smaller than the total.

Expected: the tablet does not let you finish. The API answers 422 with a message that starts "Uang tunai yang
diterima kurang dari total pembayaran" (followed by the amounts), and no order exists.

**QA-SALE-07: non-cash mismatch and overpay**

1. Via the API, post an online sale paid by a non-cash method with an amount more than Rp1 away from the
   total.

Expected: the sale is accepted and flagged `noncash_amount_mismatch` ("Nominal non-tunai beda dari total")
rather than refused. Check the flag shows in the order detail. This is the documented behaviour; if the team decides otherwise it is a policy change,
not a bug.

**QA-SALE-08: percentage and fixed promotions**

1. Ask the SA to create two promotions in "Promosi" for one product: 10 percent off, and Rp 5.000 off.
2. Sell the product on the tablet.

Expected: the cart shows the discount and the correct total. After the sale the order shows the promotion
breakdown. "Laporan" > "Hadiah Promo" and the order agree with the cart. A promotion outside its dates or
for another outlet does not apply. A promotion limited to sizes ("Varian Spesifik") discounts only those sizes,
and a fixed amount never exceeds what those lines cost.

**QA-SALE-09: buy-X-get-Y, tiered and bundle promotions**

1. With the SA, create a buy-two-get-one promotion, a tiered discount (more units, bigger discount) and a
   bundle in "Produk" > "Bundle".
2. Sell the matching items.

Expected: the tablet price equals the server price (they use the same rules; any difference is a bug).
Stock drops for every unit including the free one. A bundle consumes the stock of its component variants. A gift line does not count as a bought unit for
buy-one-get-one or for a buy-X-get-Y on the same products. Gift and bundle promotions use the outlet's own
price where it has one.

3. Switch a gift promotion off (or change it) on the server while a tablet is offline, then sell with the gift and
   let the tablet send.

Expected: the gift stays in the sale at the captured price, its stock moves and the total does not change. In
"Laporan" > "Transaksi" the sale carries the mark "Hadiah", and the detail says why. The same holds for a loyalty
gift that cannot be proven. Under the gift line the detail shows "Hadiah: ..." with the reason and "Nilai menurut
daftar harga Rp ..."; the message at the top adds "Nilai hadiah bertanda".

4. Switch a tablet offline, ask the SA to change the price of a bundle ("Produk" > "Bundle", "Harga bundle"), then
   sell that bundle on the tablet and let it send.

Expected: the sale is accepted at the price paid and carries the mark "Harga": "Harga bundle berbeda dari harga bundle
saat transaksi diterima server. Bisa terjadi bila harga bundle atau grup harga outlet baru diubah." Each of the three
lines shows "Bagian harga bundle sekarang Rp ..." with its difference. A bundle sold honestly can be marked for three
reasons: its price changed before the sale arrived, the outlet got another price group, or a piece was changed so that
the three no longer make a bundle. In the last case each line is compared with the price of the single item instead,
and the detail says "Isi bundle tidak cocok dengan aturan, jadi tiap barang dibandingkan dengan harga satuannya."

**QA-SALE-10: stacking and discount codes**

1. Apply a discount code in the promotion panel ("Masukkan kode…"). Try a valid code, an expired code, a
   code over its per-customer cap, and a code assigned to another customer.
2. Combine a code with an automatic promotion that is allowed to stack, and with one that is not.

Expected: valid codes apply once; invalid ones show a clear message and change nothing; combinations follow
the promotion's stacking rule. "Laporan" > "Kode Diskon" counts the redemption. A personal code belongs to one
customer record. After two records were merged, the kept customer gets a new code by hand.

**QA-SALE-11: customer, points and loyalty**

1. Create a made-up customer on the tablet. Sell with the customer attached.
2. Sell again and redeem points if the loyalty setting allows.

Expected: points are earned on the first sale and spent on the second; the second sale total falls by the
points value. Redemption never gives money credit for zero points. While the tablet is offline the checkout shows
"Butuh internet" (needs internet) beside points redemption; check that new points cannot be entered then.

Points on the tablet: the customer picker, the profile, the chip and the checkout show the balance minus the points
debt (the chip and the checkout of a correction offer at least what the corrected sale used). The slip of a correction shows
the estimated points earned and no point balance. With the checkout open the tablet has the server hold the entered
points and says "Memeriksa poin…", then "Poin dikonfirmasi". Until then "Konfirmasi" refuses the sale with points,
and in a split payment no line can be added; taking the points off always lets the sale go on. With fewer points
free than asked the number is lowered and the cashier is told. Confirmed points stay when the connection drops
(they can be taken off with "Hapus poin"); unconfirmed ones are removed.

Gifts on the tablet: a picked loyalty gift that no longer fits the cart is removed and named. When the gift list cannot
be loaded the tablet says "Hadiah belum bisa diperiksa" with "Coba lagi"; a gift that cannot be checked is removed at
"Konfirmasi". With loyalty switched off none of this appears and a sale with a customer is as before.

Yearly gift (with a birthday or anniversary product gift switched on): sell to a customer whose date is today and
take the gift, then sell to the same customer again. Expected: the gift is not offered a second time in the same
year. A sale that still carries it (made before the tablet could ask) is stored as sent and marked. A date of 29
February counts on 1 March in a year without one. "Batalkan & perbaiki" in the Backoffice keeps the gift of the
corrected sale and the customer page lists it once. A correction to another customer gives that customer no gift
history; a correction back to the first customer lists the gift again.

Points (server side). "Nilai 1 poin" is rupiah per point, at least
Rp1. Before a sale uses points the server can confirm and reserve them (`POST /api/v1/sync/point-holds`): it holds at
most the balance minus the points debt minus what other sales hold, for 30 minutes; after that other sales may hold
the points, and the hold still confirms its own sale. The points a paid tablet sale used are never cut to the
customer's balance; the server uses no more of them than its own total needs, and none when loyalty is off or the
customer was deleted. The server calculates the total, with the points at the value of the confirmation, or at
today's value without one. Without a matching confirmation the sale is marked `points_unconfirmed`; points the balance
does not cover become points debt and the sale is marked `points_debt`.

In the Backoffice, "Pelanggan" > "Loyalitas" shows the field "Nilai 1 poin (Rp)" with its limits (Rp 1 to Rp 100.000)
and an example that follows what is typed; while points are on, a value outside the limits cannot be saved, and a
stored value below Rp 1 is named. A sale with a point mark has the chip "Diskon", with the words in its detail: "Poin
dipakai tanpa konfirmasi server saat transaksi." or "Saldo poin kurang. Kekurangannya menjadi utang poin pelanggan."
The filter "Tanda" > "Diskon perlu dicek" in "Transaksi" lists both. A repeated yearly gift has the chip "Hadiah". The
customer page shows "Utang poin" beside the points while there is a debt.

**QA-SALE-12: guest sale**

1. Sell with no customer attached.

Expected: the sale completes. Guest sales are allowed.

**QA-SALE-13: shift lifecycle and cash**

1. Open a shift with a counted opening cash (for example Rp100.000). Make two cash sales and one non-cash sale.
   Use "Kas masuk/keluar" to add and take out cash with a reason. Cancel ("Batalkan") one of the cash sales before
   the closing and give the money back.
2. In "Rekap Shift", count all the money in the drawer, the opening cash included, and enter it under "Uang di
   laci". Enter the non-cash amount. Type a drawer amount that differs from the expected one. Press "Tutup Shift".

Expected: there is one field for all cash, and it cannot be left empty. With blind count on, no cash sales, expected
amount or difference shows before every field is filled. Then the row shows "Kas awal", "Penjualan tunai", "Kas
masuk", "Kas keluar", "Refund tunai" and "Seharusnya di laci" = opening + cash sales + cash in - cash out - cash
refunds; the cancelled sale is in none of them. "Laporan" > "Shift" lists the shift with the same numbers under
"Laci kas saat tutup". A shift cannot be closed twice. A second device cannot open a second shift for the same
cashier and outlet while one is open (it is refused or the existing shift is reused; record which). Tablets before
this version compare sales only, and "Laporan" > "Shift" shows no drawer breakdown for their shifts.

Who closed it: open the shift as one account and close it as another. "Laporan" > "Shift" shows the opener in "Kasir"
with "Ditutup oleh" and the closer under the name, the detail shows "Dibuka oleh" and "Ditutup oleh", "Unduh CSV" has
the closer in "Ditutup Oleh", and "Cari kasir" finds the shift by either name. A shift closed before this version
shows "Penutup tidak tercatat", never the opener. Closing through the API a shift of another outlet answers 404
"Shift tidak ditemukan di outlet ini." and leaves the shift open.

**Money rules of the drawer**

1. A refund made in the Backoffice with money handed out by the cashier: record it as "Kas Keluar".
2. A cancelled sale of the shift that is still open: give the money back and record nothing. The app already takes
   the sale out.
3. A cancelled or replaced sale of a closed shift: record "Kas Keluar" or "Kas Masuk" only for money that really
   moves today. "Buat pengganti" always has the amount already received, so usually nothing moves.
4. A cash entry cannot be changed. Record the opposite entry with the reason "koreksi", for example "Kas Masuk"
   45.000 after 50.000 instead of 5.000.

**QA-SALE-14: no shift, no sale**

1. Sign in without opening a shift. Try to sell and try to refund.
2. Still without a shift, open "Kas Masuk/Keluar" from the menu.

Expected: selling is blocked until a shift is open (record the exact message); the refund path says "Buka
shift dulu" (open a shift first). Cash in and out needs an open shift too: "Buka shift dulu, lalu catat kas
masuk/keluar." A shift whose opening is still waiting to be sent counts as open. Entries that were saved
without a shift (older app versions) are in no shift recap; the Backoffice lists them under "Laporan" >
"Shift", "Kas masuk/keluar tanpa shift", for the outlet and period shown.

**QA-SALE-14b: "Buka shift otomatis"**

1. Switch the setting on. Start the app, or sign in, while no shift is open and the tablet is online.
2. Press "Batal", wait, then add a product to the cart.
3. Type the opening cash and press "Buka".
4. Two tablets at one outlet: leave the window open on the first, open a shift on the second, then press "Buka" on
   the first.
5. Close the shift and wait a minute. Repeat with the closing done offline, then reconnect.

Expected: step 1 shows the window "Buka Shift Baru" once and opens nothing by itself. "Buka" is off while "Kas
Awal" is empty; 0 is an answer. While another window or panel is open, the question waits until it is closed. Step 2:
no shift is open, the window does not return by itself, and the next sale asks again. Step 3 opens one shift with
that "Kas Awal"; while the button says "Membuka…", the window cannot be left. A server
that does not answer is given up after 10 seconds: the offline message shows, the amount stays, nothing is queued. Step 4: the first tablet says "Shift sudah dibuka di perangkat lain. Kas awal Rp …", shows that
shift and queues nothing. Step 5: the window never comes after a closing. It has one chance per app start or
sign-in, used up also when a shift is already showing, the setting is off, a closing is saved, a shift is opened by
hand, or a sale, refund, void or cash entry is saved under a shown shift. A shift that was opened with 0 shows "Kas
awal Rp 0. …" in "Rekap Shift": money already in the drawer is recorded as "Kas Masuk". Tablets before this version
still open the shift silently with Rp0.

**QA-SALE-15: double submit and idempotency**

1. On the tablet, double-tap **Bayar** quickly. Separately, replay the same `POST /orders` body with the same
   `Idempotency-Key` twice through the API.

Expected: exactly one order exists. The replay returns the first order and writes nothing new (check stock
fell once, and one ERP outbox row exists). A `POST /orders` without the header gets 400 "Idempotency-Key
header required".

2. Send the same `Idempotency-Key` again with another quantity (subtotal and payment adjusted), then another key with
   the same `orderUuid` and the changed contents.

Expected: both get 409 "kunci idempotensi sudah dipakai untuk operasi lain"; the first sale and its stock are
unchanged. A sale stored before migration 0134 is returned as before, with nothing compared.

**QA-SALE-16: receipt link and rating page**

1. After a sale, create the WhatsApp receipt link. Open the public link `/r/<token>` in a private window.
2. Submit a rating, with and without problem tags at 1 to 3 stars.
3. Make three more sales and create a link for each. Then cancel the first, cancel and replace the second, and refund
   part of the third. Open the three links.

Expected: the page shows the receipt (no script on the page) and accepts one rating. A bad token shows
"Tautan tidak berlaku" (404). Repeated rating posts from one address are rate limited (429, as HTML).
"Laporan" > "Performa Sales" shows the rating. Use a made-up customer; the sample phone number must be fake.

After step 3 the cancelled sale says "Pesanan ini sudah dibatalkan" and has no rating form. The replaced sale names
the new receipt number and asks the customer to request a new link; when the replacement is itself cancelled or
refunded in full, no number is named. The refunded sale says "Direfund sebagian" with the amount and can still be
rated. "Waktu" on the page is the time of the sale, also for a sale that was made offline and sent later.

**QA-SALE-17: input abuse on the sale**

1. Through the API, post an order with: a negative quantity, quantity 0, a price field that differs from the
   catalog price, a non-existent product, a very large quantity, an unknown JSON field, an empty cart.

The units of all lines of one sale together may not exceed 10,000; more is wrong data on both routes, and a
tablet's sale goes to "Tinjauan Sinkron".

Expected: a bad quantity or empty cart is refused with 400 or 422 and no order or stock movement is written. So
is a missing or malformed `orderUuid` (400). An unknown JSON field is ignored, not refused: `POST /orders` decodes
its body loosely (`decodeWrite` in `backend/internal/handlers/writes.go`), so check only that it changes nothing.
A product or size that does not exist is accepted: it is listed in "Stok Minus" and the sale gets the mark "Harga".
A price that differs from the price list (the outlet's price first) is accepted as sent: the
line and the total stay as captured and the sale gets the mark "Harga". Under the line the detail shows "Harga daftar
Rp ... · lebih rendah Rp ..." (or "lebih tinggi"), or "Tidak ada di daftar harga, selisih tidak diketahui"; the message
at the top adds up "Lebih rendah dari daftar" and "Lebih tinggi dari daftar". The filter "Tanda" on
"Laporan" > "Transaksi" finds the marked sales. (The audit backlog item about malformed financial bodies is marked
fixed; treat any accepted zero or default value without a mark as a high severity bug.)

2. Old price. Leave the tablet (or the browser POS, which you must not reload during this step) online for a minute
   after the products have loaded, then switch it offline. Ask the SA to change the price of a product. Now sell one
   unit at the price the device still shows, go online and let it send.
3. The same the other way round: sell while offline first, ask for the price change afterwards, then go online.

Expected: step 2 is accepted at the price paid, with the mark "Harga" and under the line "Harga lama, berlaku sampai
..." followed by "Tablet mungkin belum memuat harga baru." Step 3 carries no mark.

4. Second check. Use the marked sales of the steps above and sign in to the Backoffice as a Supervisor who did not sell
   them.

Expected:

- The number next to "Laporan" includes the sales whose price or gift mark is open (together with the open "Stok Minus"
  entries). "Laporan" shows "Transaksi (... belum dicek)", which opens every open sale of all dates. In "Transaksi" the
  message "... transaksi dengan tanda harga atau hadiah belum dicek." has the button "Tampilkan semua", and the filter
  "Tanda" > "Belum dicek" ticks "Semua tanggal". A manager with several outlets sees the number of the active outlet.
- The detail of an open sale has the section "Pemeriksaan" with "Alasan" (required) and the button "Tandai sudah dicek".
  Afterwards it shows "Dicek oleh ..." with the time and the reason, the chip reads "Harga · dicek" or "Hadiah · dicek",
  the sale moves to "Sudah dicek" and the number drops by one. Nobody can change the check afterwards. Price, total and
  stock stay as they are.
- A mark can be closed by an admin, or by a supervisor or manager with "Batalkan Transaksi", never by the cashier of the
  sale (an admin who made the sale included) and never by the person who corrected it. The cashier of the sale reads "Tanda
  ini harus dicek orang lain karena Anda kasir transaksi ini." Somebody without the right reads "Belum dicek.
  Pemeriksaan butuh izin Batalkan Transaksi."
- When two people have the same sale open, the second one reads "Tanda ini sudah dicek oleh ... . Muat ulang transaksi
  untuk melihat alasannya."
- A cancelled sale leaves "Belum dicek"; its detail says "Transaksi dibatalkan, jadi tandanya tidak perlu dicek."
- "Diskon" marks need no check.

5. Correct a marked sale with "Batalkan & perbaiki", once in the Backoffice and once on the tablet. For the Backoffice
   take a marked sale without a bundle: a sale with a bundle is corrected on the tablet only.

Expected: the new sale is open until another person checks it, also when the first one was already checked. Whoever
corrected it cannot close it. After a correction in the Backoffice the new sale keeps the cashier of the first one;
for the person who corrected (not that cashier) the button answers "Tanda ini harus dicek orang lain, bukan kasir
transaksi ini atau orang yang memperbaikinya." After a correction on the tablet the person who corrected is the cashier
of the new sale and reads "Tanda ini harus dicek orang lain karena Anda kasir transaksi ini.", without a button. A
replacement made on the tablet at the list price says "Transaksi ini menggantikan transaksi yang bertanda.", with
"Termasuk penyesuaian koreksi" when it has a correction amount.

### Negative and edge cases to add

- Sell the last unit, then try to sell it again from a second tablet: stock goes negative and the sale is
  recorded with an oversell exception ("Stok Minus" tab). That is the documented behaviour (A44). Check the
  exception shows and can be acknowledged.
- Sell a variant that was deactivated by the ERP pull; it must not appear on the tablet after the next pull.
- Sell near midnight on an outlet in WITA or WIT: the sale's business day follows the shift opening date and
  the outlet time zone, not the server's.

### Offline, sync and ERP side effects to verify

- Every sale creates one ERP outbox row of kind sale. Its status moves from "Menunggu" to "Terkirim" within a
  few minutes (the relay runs every 2 minutes). Variants without an ERP mapping give "Ditahan" (held).
- The ERP rule is: a sale has negative quantity lines. A refund has positive quantity lines.
- A queued (offline) sale must produce exactly the same order and ERP document as an online one. Compare
  them for the same cart (see `QA-SYNC-01`).
