# 5.10 to 5.12 OTA updates, APK install and update, reports and exports

**In short:** the POS web layer updates over the air (OTA) without a new APK. Native changes need a new APK.
Both paths have gates and rollback rules that protect the offline queue. Reports must agree with each other
and with stock; each report has its own rule for refunds and for the business day.

All OTA and APK cases need the staging app on a test tablet. The staging builds and updates are listed in
`docs/RELEASES.md`.

## 5.10 OTA updates (self-hosted Capgo)

### What the system does

- The POS web bundle is built, zipped, uploaded to the OTA bucket and registered with the server by
  `scripts/ota-release.sh` (`make ota-release VERSION=x.y.z`; for staging add `TARGET=staging`).
- The tablet asks `POST /ota/check` (public, no login, rate limited per IP) with its platform, version name,
  version build, version code and device id. The server answers with a new bundle (version, URL, checksum), or
  "up-to-date", "no update" or "no release" (`backend/internal/ota/decide.go`, `handlers/ota.go`).
- **Min-version guard:** each bundle targets exactly one native versionCode (migration 0049). `/ota/check`
  offers it only to tablets on that APK build. A missing, garbled or non-positive version code gets "no
  release" (fails safe). An update is offered only when the bundle is strictly newer than the device version;
  a bundle running inside the APK ("builtin") counts as older than any release.
- **Release gate:** the script refuses unless the tree is clean, HEAD is pushed, the latest push runs of the
  five required workflows (quality, backend, postgres, browser, dependency-security) are green on that exact
  commit, and the commit is on the target's branch (`staging` for staging, `main` for production). It refuses
  to republish the version that the server would refuse (used before, or not higher than the releases of that versionCode). Staging uses the staging server, bucket `gs://mandalika-pos-ota-staging`, app id
  `com.mandalika.pos.staging` and builds with the staging variables. Production refuses a server address that
  looks like staging.
- **Who publishes:** admins only (publish, release list, open, withdraw, pilot outlet). The server takes a file
  address in its own bucket only, with the build and the version in the path, and a 64-character SHA-256. An
  uploaded file is never overwritten.
- **Pilot first:** a new release reaches only the tablets of the pilot outlet. An admin opens it for everyone or
  withdraws it in the Backoffice (Pengaturan > Tablet POS > Rilis aplikasi). A tablet without an outlet, or with a
  version that does not send its outlet yet, gets open releases only. A tablet that downloaded a withdrawn release
  keeps it until a later release, and may then take a lower number.
- **Journal guard (A35):** the script refuses changes to the offline journal files since the APK's build commit
  unless `OTA_JOURNAL_CHANGE_ACK=1`, and requires that the commit descends from the APK's commit. Rules for
  what may go by OTA are in `RUNBOOK.md` ("Journal rollback-compatibility rule").
- **Apply:** the app shows **"Versi baru siap (x.y.z)"** and applies it only when it is safe: it waits while a
  transaction is saving ("Transaksi sedang disimpan"), a payment is running ("Pembayaran sedang berjalan"), a
  refund is running ("Refund sedang berjalan"), or the cart is not empty ("Keranjang belum kosong").
- **Rollback:** the app confirms a bundle (`notifyAppReady`) after the journal booted and the app first
  rendered. A bundle that is not confirmed on its first launch (about 30 seconds) is rolled back to the
  previous good bundle or the APK's builtin, and that version is not tried again on that tablet: the app keeps
  its version and checksum, so a new download of the same file is queued but not applied. The same goes for a
  bundle that was tried and is queued again without having started, also a good one that was only too slow. Withdraw the
  release and publish a higher version. A bundle that confirmed is never auto-reverted; a later fault needs the
  same steps or an APK.

### Preconditions

- A staging bundle published by the SA, a test tablet on a staging APK whose versionCode matches the bundle,
  and 0 pending items in the queue.

### Test cases

**QA-OTA-01: publish gate refusals** (the SA runs, you witness)

1. Ask the SA to try each refusal and show the output: a dirty tree, an unpushed commit, a commit whose CI is
   not green, a commit not on `staging`, a version that was already released, and (production target only) a
   staging address.

Expected: each is refused with a clear message, and nothing is uploaded.

**QA-OTA-02: check answers**

1. With a test tool call `POST /api/v1/ota/check` on staging for: a builtin device, a device on the previous
   version, a device on the newest version, a device with the wrong version code, a request with no version
   code, garbage versions (for example "abc" in both fields).

Expected: builtin or older gets the update (version, URL, checksum). The newest gets "up-to-date". The wrong
code or no code gets "no release". Garbage gets "no update". The URL points at the **staging** bucket.

**QA-OTA-03: checksum**

1. Download the zip from the URL and compute its SHA-256 checksum.

Expected: equal to the checksum in the check answer.

**QA-OTA-04: update on the tablet**

1. On the tablet, wait for "Versi baru siap". With a non-empty cart, try to apply. Empty the cart and apply.

Expected: with a cart, the update waits and shows the reason. When clear, the app restarts into the new
version. "Pengaturan" > "Tablet POS" shows the new version for this tablet (that screen also marks tablets that may
still hold unsent data, 5c). The queue, session and shift are
intact.

**QA-OTA-05: update with items in the queue**

1. Make an offline sale, then let the update apply (do not clear the queue first).

Expected: the queued sale survives the restart and syncs once. (The safe rule is to confirm 0 pending before an
update; this case checks the app is safe anyway. A lost item is critical.)

**QA-OTA-06: failed bundle rolls back**

1. Ask the Frontend developer to publish a staging bundle that fails to mount the app. Let the tablet check.
2. With another broken version: during the empty page press Home, come back within 30 seconds and wait. Then close
   the app and start it again.

Expected: an empty page for up to 30 seconds, once, then the previous good bundle or builtin is back and the
queue is as before. That version is not tried again, also while it is still offered: the next starts have no
empty page and no "Versi baru siap" for it. A higher version published afterwards is offered to the pilot outlet,
and to every tablet once opened. This holds when the version the tablet goes back to has this rule (tablet
update 2.38.0 or later, or an APK built from the same code).

**QA-OTA-07: environment separation**

1. Check that the staging app never receives a production bundle: compare the app id and bucket in the
   staging `/ota/check` URL, and confirm the staging release table was emptied by the neutralise step.
2. Read the target rules in `scripts/ota-release.sh` (production refuses a staging-looking address; staging
   needs the staging server, bucket, app id and a commit on `staging`). Do not call production to prove the
   other direction; the SA checks it on the production release leg.

Expected: separate buckets, separate app ids, no cross offering.

**QA-OTA-08: journal-change acknowledgement**

1. When a release changes a journal file, check the release notes list the files and the acknowledgement was
   given on purpose, and that the release was watched on the first tablets.

Expected: no unacknowledged journal change.

### Negative and edge cases

- A bundle whose versionCode does not match any tablet is offered to nobody.
- Rolling a tablet back to a bundle older than 2.2.0 cannot reprint receipts archived in the newer format
  (fails closed: no money moves). Reprint from the Backoffice instead.
- Version strings with a leading "v", a pre-release suffix or two-part versions ("2.1") compare as the rules
  in `decide.go` say. A bundle "2.10.0" is newer than "2.9.0".

### Offline and sync side effects to verify

- No queued item is lost, duplicated or re-ordered by an update or a rollback.
- The app sends its version to the server (shown under "Tablet POS" and in "Riwayat Login").

## 5.11 APK install and update

### What the system does

- The APK is built by `.github/workflows/android-release.yml` (manual dispatch only). Inputs: server address,
  app environment (`production` or `staging`), staging Backoffice address, release type (`test` or
  `production`). The build waits for the quality, database, backend, browser and dependency workflows.
- Guards: `app_env` must match the server address (staging needs the staging server, production the live
  one); a production app is never built from the `staging` branch. `release_type=production` runs
  `scripts/ci/release_debug_gate_cli.mjs`, which fails on any debug setting. `test` keeps debug settings.
- Output: the APK plus `release-manifest.json` (commit, run id, release type, app environment, application id,
  server address, version, APK SHA-256). Verify the signature with `apksigner verify --print-certs`.
- Application ids: `com.mandalika.pos` (production) and `com.mandalika.pos.staging` (staging, "Mandalika POS
  Staging"), so both can be on one tablet.
- Build rule: push first (the workflow builds from origin), and raise `versionCode` for each build. One OTA
  bundle targets one versionCode.
- Install rule: `adb install -r`, never uninstall while sales are pending. The signing key cannot be
  regenerated; the SA holds it.

### Test cases

**QA-APK-01: identity and manifest**

1. Read `release-manifest.json` of the staging build. Install on the test tablet.

Expected: app environment staging, application id `com.mandalika.pos.staging`, the staging server address, a
checksum equal to the APK's. The home screen shows "Mandalika POS Staging". The live app (if installed) is
untouched.

**QA-APK-02: upgrade in place**

1. With 0 pending, install a newer staging APK with `adb install -r`. Open it.

Expected: session, shift and settings survive; the queue is intact; the version is shown under "Tablet POS".

**QA-APK-03: upgrade with pending items**

1. Queue two offline sales. Install the new APK over the app (do not uninstall).

Expected: the two items are still there and sync. Any loss is critical. A first-launch migration that fails must
show an error, never an empty queue.

**QA-APK-04: first launch and binding**

1. Install fresh. Sign in. Register the device.

Expected: a device code is issued once and becomes the receipt prefix; the tablet binds to the outlet; sign out
works only through "Lepas terminal".

**QA-APK-05: "Perlu APK baru"**

1. With a tablet on an older versionCode than the newest bundle, check "Pengaturan" > "Tablet POS".

Expected: the tablet's row in the Backoffice shows "Perlu APK baru", and the tablet is not offered a bundle
for a newer versionCode.

**QA-APK-06: build guards** (the SA triggers; you read the run)

1. Dispatch with `app_env=staging` and the production address; with `app_env=production` from the `staging`
   branch; with `release_type=production` while debug settings are on.

Expected: the first two fail in the guard step. The third fails the debug gate
(`scripts/ci/release_debug_gate.mjs`). Each costs CI minutes, so batch them.

**QA-APK-07: printing**

1. Pair the Bluetooth receipt printer. Print a receipt, reprint from Riwayat, and run "Tes Cetak" from the
   receipt designer.

Expected: the receipt matches the screen (items, discounts, tenders, rounding, free items, points). A reprint
equals the original. A printer error shows a clear message and does not block the sale.

**QA-APK-08: signing**

1. Run `apksigner verify --print-certs` on the APK.

Expected: the certificate is the project's release certificate and the same across builds (a changed
certificate would break updates; report it privately).

**QA-APK-09: the app contacts only our server, the update storage and the picture host**

1. On an APK built from code with the empty updater addresses in `capacitor.config.ts`, watch the tablet's connections (the SA sets up the log on the test network).
   Start the app, sign in, sell, let an update download and leave the app in the background once.

Expected: only our server, the update storage bucket and the picture host.

### Negative and edge cases

- Install the APK on a tablet whose clock is wrong: sign-in still works; the sync code handles the skew.
- Low storage: the install or update fails cleanly.
- Never uninstall to "fix" an issue while items are pending. Pull the queue out with the SA first.

## 5.12 Reports and exports

### What the system does

Reports are read endpoints scoped to the caller's outlets. The rules that matter:

- **Business day:** a sale belongs to the day of its shift's opening date in the outlet's time zone (WIB,
  WITA or WIT). Report date filters use it.
- **"Ringkasan"** shows **Omzet** (gross sales on the sale day) in the first card, comparison, chart and table.
  "Refund" uses the refund day. "Penjualan setelah refund" subtracts those refunds from turnover for the period.
  Payment method amounts also deduct refunds. When the order API lacks refund data, check the warning and the
  "Penjualan" label for completed sales.
- **"Bandingkan Periode":** net sales follow the refund day, like "Ringkasan" (owner decision 2026-12-03).
  "Item terjual" and "Per produk" take refunded units off the sale's own period.
- **"Jam Ramai":** a refund comes off the sale's own hour, so its total can differ from "Ringkasan".
- **"Pencapaian Mingguan"** (weekly achievement; bottle targets vs bottles sold per outlet): refunds on the
  refund day at the selling outlet; voids are not counted, and neither are free bottles:
  gifts at Rp 0 (promotion, spin wheel, loyalty) and units whose whole price a promotion or code took off. When part
  of a sale is returned, its paid bottles come off first; a returned free bottle that gave no money back takes nothing
  off. A bottle that a manual discount or points paid for counts as sold. Sales from before the free number was stored
  leave out only Rp 0 lines known to be gifts. A correction on the tablet whose cart comes back without the promotion
  counts the free bottle again, and a payment correction of an older sale can change the figure of its past day; today
  counts once the outlet has closed its shift; an outlet counts from its first sale. Targets are four daily numbers per outlet
  and month (S-K, J, S, M groups), with date exceptions, set by admins and "Semua Outlet" managers. "Ukuran
  botol" says which size labels count (19 seeded, 11 counted). Cashiers are refused.
- Lists and exports page through all rows (the 50-row truncation bug was fixed, A26). Exports are CSV or XLSX.
  Export file names and the "Cakupan" line name the active outlet. Non-switchers get no outlet list.

### Preconditions

- Two outlets with a known set of sales: at least 60 orders in the period (to pass the 50-row boundary), a mix of
  cash and non-cash, one split payment, one refund on the same day, one refund on a later day, one void, one
  promotion sale, and one bundle sale. Keep a spreadsheet of what you did.

### Test cases

**QA-RPT-01: totals tie out**

1. For one day, compute gross sales, refunds, net, order count and tender totals from your sheet.
2. Compare with "Ringkasan", "Laporan" > "Transaksi", "Shift", the export from "Unduh data", and
   "Performa Sales".

Expected: all agree, allowing the documented basis differences. Any other difference is a bug.

**QA-RPT-02: refund basis**

1. Refund yesterday's sale today. Compare "Ringkasan" for both days, "Refund", "Jam Ramai" and "Bandingkan
   Periode" for yesterday and today.

Expected: "Omzet" stays unchanged on both days. Today's "Penjualan setelah refund" drops by the refund
amount, as does today's net in "Bandingkan Periode". "Jam Ramai" shows the drop in yesterday's hour.
With a refund of Rp 20.000 and no sales today, check Rp 0 turnover, Rp 20.000 refunded and a negative
Rp 20.000 after refunds. The page must still show the trend and totals.

**QA-RPT-03: completeness**

1. With more than 50 orders, page through "Transaksi" and run the export. With a customer list, run an
   export on staging only for fake customers (never export real customers).

Expected: row counts equal the source. No silent cut at 50. "Semua" does not hang the screen.

**QA-RPT-04: export safety**

1. Create a customer or product whose name starts with `=`, `+`, `-` or `@`, and one with a comma, quote and
   newline. Export to CSV and XLSX and open in a spreadsheet program.

Expected: in CSV, text cells that start with `=`, `@`, tab, carriage return, or `+`/`-` followed by something
other than a plain number get a leading apostrophe (`apps/backoffice/src/lib/csvUtils.ts`), so they open as
text. Check the XLSX file the same way. Quotes and newlines survive. The file is
UTF-8. Phone numbers keep their leading 0. A formula that runs is a medium severity finding.

**QA-RPT-05: scope**

1. As a manager with two covered outlets, open each report; switch outlet; try an uncovered outlet by changing
   the URL or header.

Expected: only covered data; uncovered outlet 403; the analyst cannot reach screens beyond reports.

**QA-RPT-06: weekly achievement**

1. As an all-outlets manager set targets for an outlet and month. Sell bottles across a week, refund one
   bottle, void one sale, sell a Rp 0 promotion item. Also sell buy 2 get 1 of one product, buy one get one on two
   scents, and a loyalty gift next to a paid bottle.
2. Open "Pencapaian Mingguan" before and after closing the outlet's shift.

Expected: the refund counts on the refund day, the void and the Rp 0 item do not count; buy 2 get 1
counts 2; the two scents count 1, and returning either one brings that sale to 0; the loyalty gift does not count;
today appears once the shift closes. Cashier access is refused; a manager with ticked outlets sees only those.

**QA-RPT-07: time zone**

1. For an outlet set to WITA, sell just before and after local midnight.

Expected: the business day follows the shift opening date and the outlet zone, not the server's.

**QA-RPT-08: comparison math**

1. In "Bandingkan Periode", compare 1 to 30 November against the previous month, and 28 February against
   28 January.

Expected: the month shift follows the rule in the build notes: both ends move back one month and clamp; the
earlier end is the target month's last day only when the range is whole months.

**QA-RPT-09: report speed (observation only)**

1. Run a full-year report on staging.

Expected: staging data is small, so it will be fast and prove nothing about production-size data. Reports
at 500,000 customers and a million orders were measured on a local load copy
(`docs/qa/2026-12-16-weekly-achievement-speed.md` and others); read those instead.

**QA-RPT-10 — Ringkasan with long lists**

1. Select an outlet with 377 depleted variants, 30 unused promotions and no sales or refunds today.
2. Choose "Hari ini". Open "4 dari 377 varian", find the last variant, then close with Escape.
3. Choose "Lihat 7 hari terakhir" for a week with sales. Switch between "Grafik" and "Tabel".

Expect one empty message, a four-row stock preview and no rows for unused promotions. Focus returns
to the stock button. The outlet stays selected. The chart and table show turnover for the same days.
Check that a failed read offers "Coba lagi" and never appears as zero sales.

### Negative and edge cases

- Empty period: zero rows, no error, no negative total.
- A day with only refunds: totals are negative or zero as the basis rule says; no crash.
- A variant renamed after sales: old sales keep the old label.
- A discount code or promotion deleted after use: the report still shows the redemption.

### Offline and ERP side effects to verify

- A sale made offline appears in reports only after it syncs, on the business day of its shift.
- Report totals for items must equal net stock movement of sales and refunds for the same range.
