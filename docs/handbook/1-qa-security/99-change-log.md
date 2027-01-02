# Change log and related documents

## Change log

| Rev. | Date | Change | By |
|---|---|---|---|
| 00 | 2026-12-21 | First issue. Written against `main` `517044e9`. | System Analyst, IT Dev |
| 01 | 2026-12-25 | Dependency check also runs weekly. | IT Dev |
| 02 | 2026-12-28 | Stock counts: moved lines, late sales and recount (5.3 and cases QA-STK-06, QA-STK-07). | IT Dev |
| 03 | 2026-12-28 | Outlet coverage of stock work, who sends and receives a transfer, approval of a difference at receipt (3.4, 5.4, case QA-STK-08b). | IT Dev |
| 04 | 2026-12-29 | Tablet texts: time left before the offline lock, "Salin log", review entries that close by themselves, receipt numbers can repeat (5.3, 7). | IT Dev |
| 05 | 2026-12-29 | Own password change in the Backoffice, emails in any letter case (3.8, cases QA-AUTH-01 and QA-AUTH-13). | IT Dev |
| 06 | 2026-12-30 | A refused sign-in is answered at a fixed time (case QA-AUTH-01). | IT Dev |
| 07 | 2026-12-30 | Tablet updates: admins only, pilot outlet first, open and withdraw, release list (3, 5.10, 6.6). | IT Dev |
| 08 | 2026-12-30 | Releases need five checks, the dependency check included (5e, 6). | IT Dev |
| 09 | 2026-12-30 | Closing a shift offline and with two tablets, cash in and out needs a shift, automatic opening (cases QA-SYNC-04, 04b, 04c, QA-SALE-14, 14b). | IT Dev |
| 10 | 2026-12-30 | Backoffice in two tabs: shared session, sign-out in all tabs, reload without a server (case QA-AUTH-14). | IT Dev |
| 11 | 2026-12-31 | Tablets report unsent data; tablets to look at, waiting ERP documents, the count check (5c, 5d). | IT Dev |
| 12 | 2026-12-31 | Marks on a sale for an unusual price or an unconfirmed gift: gifts stay in the sale, the "Tanda" filter (cases QA-SALE-09, QA-SALE-17). | IT Dev |
| 13 | 2026-12-31 | Void and replace on the tablet brings back the same sale, gifts included (5.2, case QA-VOID-02b). | IT Dev |
| 14 | 2026-12-31 | A repeated sale number is answered by what the sale contains: 409 on the direct route, a review entry from the tablet queue (cases QA-SALE-15, QA-SYNC-02, 5.3). | IT Dev |
| 15 | 2026-12-31 | Digital receipt of a cancelled, replaced or refunded sale and the time it shows (case QA-SALE-16). | IT Dev |
| 16 | 2026-12-31 | On the tablet a user with "Batalkan Transaksi" can cancel the own sale of the open shift; receiving goods without the server keeps the count (3.4, 5.2, case QA-STK-09). | IT Dev |
| 17 | 2026-12-31 | A tablet update that failed to start is not tried again; the app file's updater contacts only our server (5.10, cases QA-OTA-06 and QA-APK-09, 10.2). | IT Dev |
| 18 | 2026-12-31 | Stock counts: refunds, voids and deliveries stored after a count are marked like late sales (5.4, case QA-STK-06). | IT Dev |
| 19 | 2026-12-31 | A deleted customer leaves the tablet (case QA-SYNC-12). | IT Dev |
| 20 | 2026-12-31 | Closing a shift counts the whole cash drawer on the tablet, the money rules of the drawer, and the automatic opening asks for the opening cash (5.1 and 5.3, cases QA-SALE-13 and 14b). | IT Dev |
| 21 | 2027-01-01 | Weekly achievement: free bottles are not counted; returns take paid bottles off first (5.12, case QA-RPT-06). | IT Dev |
| 22 | 2027-01-01 | Change log "Riwayat Perubahan" for admins: what it records and leaves out (3.3, 4.3, case QA-AUTH-15). | IT Dev |
| 23 | 2027-01-01 | A birthday or anniversary gift is given once a year; 29 February counts on 1 March (cases QA-SALE-11 and QA-REF-10). | IT Dev |
| 24 | 2027-01-01 | Loyalty points are confirmed by the server; a paid sale keeps its points and total; only the balance minus the points debt can be spent; a point is worth at least Rp1 (cases QA-SALE-11 and QA-REF-10). | IT Dev |
| 25 | 2027-01-01 | Loyalty in the Backoffice: the point value in rupiah with its limits, the words of the point and yearly gift marks, the points debt on the customer page and in its history (cases QA-SALE-11 and QA-REF-10). | IT Dev |
| 26 | 2027-01-01 | Staging copies carry invented customers (1, 2.3, 7.6, appendices). | IT Dev |
| 27 | 2027-01-01 | Checked against the code before the release: chapters 1 to 7 and 10, names and counts by script, rules by sample. Sign-in length and renewal, sale prices, refunds of promotions, refunds in "Bandingkan Periode", shared customers, cases that need the staging app, case counts. | IT Dev |
| 28 | 2027-01-01 | Loyalty on the tablet: points confirmed before the sale, a gift that no longer fits leaves the cart, a gift list that could not be loaded says so (case QA-SALE-11). | IT Dev |
| 29 | 2027-01-01 | Check O1 of a tablet update: its target is the app file the tablets run (6.6). | IT Dev |
| 30 | 2027-01-02 | Integrasi ERP: "Alasan" says why a document is held (5, cases QA-ERP-03 and QA-ERP-05). | IT Dev |
| 31 | 2027-01-02 | The shift report names who closed a shift; closing a shift of another outlet answers 404 (case QA-SALE-13). | IT Dev |
| 32 | 2027-01-02 | Warehouses are managed by admins and "Semua Outlet" managers and appear in "Riwayat Perubahan" (3.3, 3.4); a transfer receipt names every line once (5.4). | IT Dev |
| 33 | 2027-01-02 | Marked sales: the list price and the difference in rupiah, the value of a marked gift, the old price, and the check by a second person (cases QA-SALE-09, QA-SALE-17). | IT Dev |
| 34 | 2027-01-02 | Units of a buy-and-get-free promotion on the same product are returned together; a return of a corrected sale pays from the amount the sale ended at (5.2, cases QA-REF-02, QA-REF-03 and QA-RPT-06). | IT Dev |
| 35 | 2027-01-02 | Report groups and the export from Rekap penjualan (4, QA-RPT-01). | IT Dev |

## Related documents

Repository paths used by this part:

| Path | Used for |
|---|---|
| `docs/runbooks/staging.md` | Environments, data copy, release flow |
| `docs/plans/2026-12-20-staging-plan.md` | Staging design, CORS origins, shared secrets, cost notes |
| `docs/runbooks/erp-relay.md` | Relay states, retries, triggers |
| `docs/runbooks/erp-catalog-sync.md` | Catalog pull rules (fixed 2026-12-21, PR #233) |
| `docs/integration/stock-documents.v1.yaml` | ERP stock document contract |
| `docs/qa/2026-11-18-erp-staging-joint-test.md` | Example ERP documents and rules |
| `docs/qa/2026-11-10-role-test-local.md` | Role matrix method and findings |
| `docs/plans/2026-11-23-multi-outlet-coverage-design.md` | Outlet coverage rules |
| `docs/plans/2026-11-26-a18-cross-outlet-returns-spec.md` | Cross-outlet return rules |
| `docs/plans/2026-10-28-c4-per-line-refund.md` | Per-line refund |
| `docs/plans/2026-11-24-void-policy-plan.md`, `docs/plans/2026-11-12-void-design.md` | Void rules |
| `docs/plans/2026-10-19-a05-offline-cap.md` | Offline cap |
| `docs/plans/2026-11-10-instant-permission-revoke.md` | Rights revocation (LIVE; status line added 2026-12-21) |
| `RUNBOOK.md` | Release steps, OTA rules, tablet upgrade, monitoring |
| `scripts/ci/README.md`, `scripts/lib/require-green-ci.sh` | CI gates and the release check |
| `scripts/smoke/README.md`, `tests/browser/README.md`, `loadtest/README.md` | Test tools |
| `AUDIT_REPORT.md`, `docs/audits/2026-10-20-pre-reaudit-status.md` | Audit findings and status |
| `docs/DEPENDENCY_SECURITY.md`, `scripts/ci/dependency-policy.json`, `scripts/ci/dependency-exceptions.json` | Dependency security |
| `HANDOFF.md` | Dated release and smoke records |

Other handbook parts: [Part 0](../0-start-here/README.md) (start here), [Part 2](../2-backend-architecture/README.md) (Backend & Architecture), [Part 3](../3-frontend-ui-ux/README.md) (Frontend & UI/UX).
