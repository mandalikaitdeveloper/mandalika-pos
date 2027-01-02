# Change log and related documents

## Change log

| Rev. | Date | Change | By |
|---|---|---|---|
| 00 | 2026-12-21 | First issue. Written from `main` `517044e9` and the dated entries of `HANDOFF.md`. | System Analyst, IT Dev |
| 01 | 2026-12-25 | Dependency check also runs weekly. | IT Dev |
| 02 | 2026-12-25 | Daily encrypted database backup job, counter step after a restore, recovery and backup runbooks. | IT Dev |
| 03 | 2026-12-28 | Stock counts: time of sale, marks for late sales, moved-line question, recount (4.4, 5.2, 5.3, 6.7). | IT Dev |
| 04 | 2026-12-28 | Outlet coverage of stock routes, transfer counts that wait for approval, waiting receipts in count readiness (4.4, 5.2, 6.3). | IT Dev |
| 05 | 2026-12-29 | The receipt number is a label and can repeat; the unique keys of an order (4.3, 6.4). | IT Dev |
| 06 | 2026-12-29 | Own password route, emails in lower case, limit on password work (4.6, 5.1, 5.2, 5.3). | IT Dev |
| 07 | 2026-12-30 | Tablet updates: admin-only publishing, server bucket, pilot and withdrawn stages, release list (4, 5, 7.6, 8, 9, 12.1, 12.5, 12.6, 13.4). | IT Dev |
| 08 | 2026-12-30 | Five release gates, every change tested, release with a tested marker and publish commit, actions fixed to a commit (2, 7, 9, 10, 12.2). | IT Dev |
| 09 | 2026-12-30 | Sales saved after a close are marked; checks of cash entries; items without an envelope and the shift (4, 6, 12). | IT Dev |
| 11 | 2026-12-31 | Server answers are not stored and keep their declared content type (3); header tests and header check in the JS/TS quality gate (10). | IT Dev |
| 12 | 2026-12-31 | Picture upload permits: four folders, each with its own permission; a permit for one new picture (3, 7.8). | IT Dev |
| 13 | 2026-12-31 | Queue report on the version check, waiting ERP documents and tablets to look at (4, 6, 7, 11). | IT Dev |
| 14 | 2026-12-31 | Points corrections and raw material receipts keep one Idempotency-Key per opened form (5.3). | IT Dev |
| 15 | 2026-12-31 | Marks on a sale for a price other than the price list, an item not in it and an unconfirmed gift (migration 0127), and their PostgreSQL fixture; current fixture and migration counts (2, 4.6, 6.7, 10). | IT Dev |
| 16 | 2026-12-31 | Sign-in, and renewal with sign-out, are limited separately (3.3, 5.2). | IT Dev |
| 17 | 2026-12-31 | Rights on the app's tables, counters and functions (migration 0132), set again by the restore and the staging copy; gate count (2, 4.6, 8.4, 10). | IT Dev |
| 18 | 2026-12-31 | A repeated sale number is answered by what the sale contains (migration 0134); its PostgreSQL fixture and counts (2, 4.3, 4.6, 5.3, 6.4, 10). | IT Dev |
| 19 | 2026-12-31 | Digital receipt after a cancel or refund, browser POS label in the login history, Backoffice refresh times (3, 7, 11). | IT Dev |
| 20 | 2026-12-31 | A user update can name the rights it is based on; the user list is not cached (5.3). | IT Dev |
| 21 | 2026-12-31 | From which tablet update on a version that failed to start is not tried again (12.5). | IT Dev |
| 22 | 2026-12-31 | Stock counts: marks for refunds, voids and late deliveries, the kind of a mark (4.4, 5.3, 6.7). | IT Dev |
| 23 | 2026-12-31 | A closing can count the whole cash drawer: `drawerMethods`, the drawer figures and sales per method stored on the shift (migration 0135), shown in the Backoffice; its PostgreSQL fixture and counts (2, 4, 6.3, 10). | IT Dev |
| 24 | 2026-12-31 | The pull lists deleted customer ids; `customer_deletions` holds every deleted id (4, 6.2). | IT Dev |
| 25 | 2026-12-31 | Migration 0136 adds customers deleted earlier to `customer_deletions` (4.6). | IT Dev |
| 26 | 2027-01-01 | Stored free units per sale line and the weekly report that leaves them out (4.3); 71 PostgreSQL gate fixtures; migration count. | IT Dev |
| 27 | 2027-01-01 | Change log: table `change_log`, `GET /change-log`, `user` in the request log, boot clean-ups (4, 5, 11). | IT Dev |
| 28 | 2027-01-01 | Yearly loyalty gift: `reward_year` and migration 0131, `replacesOrderId` on the loyalty preview, its PostgreSQL fixture and counts (2, 4, 6.1, 6.7, 10). | IT Dev |
| 29 | 2027-01-01 | Point holds: `loyalty_point_holds` in use, `POST /sync/point-holds`, points and points debt on the sale path (4, 6.1, 6.7). | IT Dev |
| 30 | 2027-01-01 | Staging copies carry invented customers; the staging refresh empties the database first; a new column also gets a decision in `mask.sql` (4, 8, 9, 10). | IT Dev |
| 31 | 2027-01-01 | Checked against the code before the release: chapters 1 to 13, names and counts by script, rules by sample. Counts, packages and settings tables, clean-ups at start, the stale-document list, the style report (10). | IT Dev |
| 32 | 2027-01-01 | When the tablet asks for, renews and releases a point hold (6.7). | IT Dev |
| 33 | 2027-01-01 | A production tablet update names the app file the tablets run (9.4). | IT Dev |
| 34 | 2027-01-02 | Memory of the server (8.1), tests of the journal guard in `quality.yml` (10.1), the PIN for receiving transfers stays (13.3). | IT Dev |
| 35 | 2027-01-02 | Every picture upload permit carries its limits; a request without `forwardsFields` is answered with 400 (7.8). | IT Dev |
| 36 | 2027-01-02 | A shift keeps who closed it (migration 0139), shown in the shift report; 74 test fixtures (2, 4, 6.3, 10). | IT Dev |
| 37 | 2027-01-02 | Warehouses in the change log (4.2); an `Idempotency-Key` for a new product transfer draft (5.3). | IT Dev |
| 38 | 2027-01-02 | Marked sales (migration 0137): the prices that ended, the marks of each line, the check by a second person and the comparison with the price of the time of sale (4, 5.2, 6.7). | IT Dev |
| 39 | 2027-01-02 | `order_items.refund_group` names the lines that are returned only together, also for a promotion on the same products (4). | IT Dev |

How this part is kept current: when a release changes the architecture, the environments, the release procedure, the
CI gates or the known limits, update the matching chapter in the same sitting, raise the revision number, and add a
row above. Chapter 13.8 lists the facts that still need an owner's confirmation; close them as they are verified.

## Related documents (repository paths)

| Path | Used for |
|---|---|
| `RUNBOOK.md` | Production release, rollback, backups, monitoring, per-feature release notes (fixed 2026-12-21, PR #233) |
| `HANDOFF.md` | Current state and dated progress entries (very long lines: search by date) |
| `AGENTS.md` | Project working rules |
| `AUDIT_REPORT.md`, `docs/AUDIT_COVERAGE_TRACKER.md`, `docs/audits/2026-10-20-pre-reaudit-status.md` | Audit findings A01 to A44 and their status |
| `docs/runbooks/staging.md` | Staging operator guide |
| `docs/plans/2026-12-20-staging-plan.md` | Staging design history and guards |
| `docs/runbooks/erp-relay.md` | ERP stock-document relay |
| `docs/runbooks/erp-catalog-sync.md` | ERP catalog pull, SKU mapping, Scheduler jobs |
| `docs/runbooks/erp-standin-demo.md`, `docs/runbooks/erp-standin-demo-checklist.md` | ERP stub rehearsal |
| `docs/runbooks/ci-mirror-org.md` | Private CI mirror (fixed 2026-12-21, PR #233) |
| `docs/runbooks/outlet-go-live.md` | Outlet go-live opening stock |
| `docs/runbooks/brand-builds.md` | Brand selection at build time |
| `docs/integration/2026-10-21-serah-terima-erp-pos.md` | ERP and POS contract |
| `scripts/ci/README.md` | CI runners and the PostgreSQL gate (fixed 2026-12-21, PR #233) |
| `scripts/deploy-backend.sh`, `scripts/promote-backend.sh`, `scripts/ota-release.sh`, `scripts/lib/` | Release tooling |
| `backend/api/openapi.yaml`, `backend/api/oapi-codegen.yaml` | API contract and generator configuration |
| `docs/qa/2026-11-10-load-test-local.md`, `loadtest/README.md` | Load-test results and harness |
| Part 1 of this handbook (QA & Security) | Test scenarios |
| Part 3 of this handbook (Frontend & UI/UX) | Outbox, journal, OTA inside the app, Backoffice structure |
