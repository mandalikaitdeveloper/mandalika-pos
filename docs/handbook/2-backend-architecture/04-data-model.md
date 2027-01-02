# 4. Data model and migrations

In short: 115 tables in PostgreSQL, created by 136 forward-only SQL files that the server applies at every
boot. Three ideas hold the model together: an append-only stock ledger with an ERP queue written in the same
transaction, durable idempotency records so a retried write has one effect, and a per-outlet content version that
tells tablets when reference data changed. This chapter lists the table families, their key invariants, and the
procedure for adding a migration. It is not an ERD; read the migration files for columns.

## 4.1 Conventions

- Money is `numeric(14,2)` in rupiah. The generated Go and TypeScript types must never carry money as 32-bit
  floats; contract tests guard this.
- Timestamps are `timestamptz`. Business dates (the day a sale belongs to) are computed in the outlet's time zone
  (`internal/bizday`; columns such as `orders.business_date`, `order_refunds.refund_business_date`).
- Primary keys are `uuid` (`gen_random_uuid()`), except natural keys (for example `outlet_variant_stock (outlet_id, product_id, variant_size)`).
- Stock is keyed by outlet, product and variant size text. Stock may go negative: an oversold sale is accepted and
  recorded in `sale_stock_exceptions` for an auditor to acknowledge, instead of blocking the cashier.
- History tables carry no foreign keys to things that can be deleted (`stock_movements`, `erp_outbox` have none to
  products or locations), so history survives deletes.

## 4.2 Table families

| Family | Main tables | Purpose and key invariants |
|---|---|---|
| Outlets and devices | `outlets`, `warehouses`, `pos_devices`, `devices`, `content_versions`, `outlet_stock_seq`, `app_settings`, `pos_layouts`, `receipt_templates`, `receipt_test_prints` | `content_versions` has one row per outlet with a `version` and a `data_manifest` of per-resource counters. Backoffice writes bump it; tablets compare it. `outlet_stock_seq` is a gapless per-outlet counter of stock changes. `app_settings` is a single row (id 1). `pos_devices` keeps a tablet's last contact, its app version and its last word about unsent data (`queue_count`, `queue_oldest_at`, `queue_seen_at`; NULL = not known). |
| Users and access | `users`, `user_permissions`, `custom_roles`, `custom_role_permissions`, `user_outlets`, `refresh_tokens`, `login_events`, `sales_staff`, `sales_staff_outlets`, `receive_pin_attempts`, `receive_pin_lockouts` | Roles `admin`, `manager`, `cashier`. `users.perm_version` rises on every rights change and drives instant revocation. A manager's outlets live in `user_outlets` (explicit list) or an all-outlets flag. Sales staff are people on the sales team without a login. The `receive_pin_*` tables belong to the transfer-receive approval step-up (A08). |
| Change log | `change_log` | "Riwayat Perubahan" (migration 0129): one row per change of users and rights, prices, promotions, discount codes, outlets, warehouses and settings, written by `internal/changelog` in the transaction of the change, from a fixed list of fields. No password, PIN, hash or customer personal data; a sale writes nothing; a save that changes nothing writes no row. Kept 24 months: older rows are never shown and are removed at server start. A deleted customer's codes have their rows emptied. |
| Catalog | `products`, `product_variants`, `categories`, `tags`, `outlet_variant_price`, `price_history`, `outlet_product_availability`, `bottle_sizes` | A variant is one size of a product. `product_variants.erp_slug` links a variant to its ERP finished good; `sku` is the ERP code. Per-outlet price and availability override the base. `price_history` (migration 0137) has one row per price that ended: the general price of a variant, or an outlet's own price (`price` NULL: the outlet had none until then), valid until `valid_until`. Triggers on `product_variants` and `outlet_variant_price` write it, so every writer is covered; it has no foreign keys, so rows outlive the product. Prices that ended before the migration are not known. |
| Bundles and price groups | `bundles`, `bundle_items`, `bundle_prices`, `bundle_price_revision`, `price_groups` | Bundle prices are per price group. The bundle catalog shown on the POS is derived in Go (`internal/bundles`), never in the client. |
| Promotions and loyalty | `promotions`, `discount_codes`, `promo_reward_grants`, `outlet_giveaways`, `loyalty_settings`, `loyalty_conditions`, `loyalty_condition_applications`, `loyalty_point_holds`, `point_transactions` | Promotions are server-evaluated at sale time and again to check the tablet's quote. A personal code belongs to one customer record; a merge does not move it, so the kept customer gets a new code by hand. Points have a transaction trail. A deleted customer's personal code keeps a switched-off row without its text (`retired_code_hash`), so that a tablet sale made with it before the delete keeps its discount. `orders.applied_discount_code_rows` records which row each code of a sale was. `loyalty_condition_applications.reward_year` is the year, on the outlet's clock, a gift was given in (NULL = not known, the year of the row's time counts). `loyalty_point_holds` (migration 0131) is one row per sale uuid for points confirmed online: points, point value, outlet, who asked, `expires_at` (30 minutes; only frees the points for other sales) and `used_at` (set by the sale). A merge moves the rows to the kept customer. `orders.points_redeemed` is what the sale used; the part the balance did not cover is in `customers.points_debt` and in the `debt_delta` of the sale's `redeem` row. |
| Customers (CRM) | `customers`, `customer_tags`, `customer_segments`, `customer_interactions`, `customer_merges`, `customer_dup_candidates`, `customer_deletions`, `order_ratings`, `receipt_links`, `import_runs` | Customers are never auto-merged; duplicates become candidates that an admin merges. Phones are normalised (`internal/phone`) and looked up by a normalised column. `receipt_links` hold the public receipt tokens; ratings point at a link. Deleting a customer blanks the personal data of the record and of everything merged into it and keeps the empty rows (`deleted_at`); `customer_deletions` lists every deleted customer id (blanked records and rows removed from the table itself), with no name; the tablet pull reads the last 90 days of it. |
| Sales | `orders`, `order_items`, `order_counters`, `order_tenders`, `sale_stock_exceptions`, `processed_keys`, `operation_receipts` | See 4.3. |
| Shifts and cash | `shifts`, `shift_corrections`, `cash_flows` | A partial unique index allows only one open shift per outlet. A shift close stores a snapshot that is never recomputed. A sale saved after its shift was closed is marked in `orders.arrived_after_close`; NULL means not known, and the void rules then compare the times. The snapshot also holds the net sales per method (`sales_by_method`) and, when the closing named its drawer methods, what the drawer should have held (`drawer`); NULL means no drawer comparison. Both are empty on shifts closed before migration 0135. A close also keeps who closed the shift (`closed_by`, `closed_by_name`, migration 0139); NULL means not known, never the opener. |
| Refunds and returns | `order_refunds`, `order_refund_items`, `store_returns`, `store_return_lines`, `cross_outlet_lookups` | See 4.3. `store_returns` is "Retur ke Gudang" (store return to warehouse). |
| Voids | `order_voids`, `order_void_items`, `order_void_followups` | "Batalkan Transaksi". One void per order (`order_voids.order_id` is unique). The sale becomes `cancelled`; a void never writes `order_refunds`. |
| Stock ledger and inventory | `stock_movements`, `outlet_variant_stock`, `warehouse_variant_stock`, `warehouse_stock_adjustments`, `goods_receipts` (+items), `stock_counts` (+items), `stock_count_late_sales`, `stock_io_documents`, `stock_io_lines`, `stock_requisitions` (+items), `stock_adjustment_requests`, `transfers` (+items), `transfer_receive_approvals`, `transfer_receive_requests`, `inventory_doc_events`, `doc_sequences` | See 4.4. |
| Recipes and ingredients | `recipes`, `recipe_versions`, `recipe_ingredients`, `ingredients`, `ingredient_*` tables | A separate module, switched on in settings; routes return 404 when off. Ingredients have their own stock, receipts, transfers and counts. |
| Targets | `outlet_bottle_targets`, `bottle_sizes` | Weekly achievement report: daily bottle targets per outlet and month. |
| ERP integration | `erp_outbox`, `erp_sync_runs`, `integration_watermarks` | See chapter 7. |
| OTA | `ota_releases`, `ota_settings` | Release metadata: platform, version, URL, checksum, size, APK build (`target_version_code`; `native_version_code` only while offered to every tablet), `commit_sha`, stage times. `ota_settings` is one row: the pilot outlet. |
| Sync review and ops | `sync_logs`, `sync_review_items`, `error_logs` | Refused tablet items wait in `sync_review_items` for head-office review. `error_logs` keeps 60 days. |

## 4.3 Sales, payments and refunds: invariants

- **One order, one idempotency key.** `orders` has a unique client `order_uuid` and a unique
  `idempotency_key` (`<device id>:<order uuid>`). `order_number` (the receipt number) is a label and can repeat: a
  lookup returns every match, told apart by time and amount. `processed_keys` is the durable idempotency ledger, and for a sale it also
  keeps a fingerprint of the sale's contents (migration 0134; empty on older sales).
- **Order numbers** are built on the tablet as `{OUTLET}-{DEVICE}{SEQ}`; the device code comes from `pos_devices`
  (registered once per install and outlet) and `order_counters`.
- **Tenders.** A sale has one or more `order_tenders` rows (sequence 1 to 8 in the table, 4 on the wire). The
  applied amounts sum to `orders.total` (within Rp 1). The method `split` is reserved and never a line. An order
  with no tender rows (every sale before migration 0079) is read as one synthetic line from `orders.payment_method`;
  there is deliberately no backfill.
- **Refunds.** Each refund is a row in `order_refunds` with a per-order sequence, a scope (`full`, `partial`,
  `legacy_full`), the amount of record (capped at what the order still had left), the tablet's claim kept apart
  (`claimed_amount`) and a unique `ledger_document_key` so a stock document is booked once. Line detail lives in
  `order_refund_items`. A trigger inserts a refund row when an order flips to `refunded` by the legacy path.
  `order_items.refund_group` names the lines that are returned only together, for example `set:<n>` for a bundle
  and `same:<promotion id>:1` for a promotion on the same products.
- **Cross-outlet returns** (A18, online only) book the stock and the shift payout at the returning outlet; the
  returning outlet's drawer pays out and the original outlet's net sales drop.
- **Exactly-once keyed writes.** `operation_receipts` records the outcome of keyed writes (refund, shift open and
  close, cash flow, customer create) inside the same transaction as the effect, so a retry replays the stored outcome.
- **Marks and their check.** `order_items.list_price` (migration 0127) is the list price a marked line was compared
  with (for a piece of a bundle sold at another price, its share of the set price), `mark_reason` what the line is marked
  for (migration 0137, as are the columns after it), `gift_list_price` the unit list price of a marked gift and `old_price_until` when the earlier price a line was
  sold at ended. `orders.marks_checked_at`, `marks_checked_by`, `marks_checked_by_name` and `marks_check_note` hold the
  check of the price and gift marks by a second person; NULL means not checked. A check needs a person and a reason, and
  a trigger refuses any change of a closed check or of its price and gift reasons.
- **Free units.** `order_items.free_quantity` (migration 0128) is how many units of a line the customer got for free:
  a gift line at Rp 0 and units whose whole price a promotion or code took off. NULL means not known (older sales); the
  weekly bottle report then leaves out only Rp 0 lines known to be gifts (`sold_as_gift` or `reward_promotion_id`). A
  Backoffice correction copies the number of the line it replaces.

## 4.4 The stock ledger and the ERP queue

`stock_movements` is append-only: one row per non-zero stock change with `qty`, `qty_before`, `qty_after` (a check
enforces `after = before + qty`), the document it belongs to, a `kind`, the location (outlet or warehouse) and the
reference (order, transfer, receipt, count and so on). A Go guard test forbids any UPDATE or DELETE on it. Kinds include `sale`, `refund`, `transfer_out`, `transfer_in`,
`transfer_cancel`, `receipt`, `adjust`, `count`, `opening`, `write_off` and `void` (stock a voided sale returns; its
ERP document goes out as a refund).

`internal/ledger` is the single door for stock records:

1. A caller starts a transaction, changes the stock rows itself, and calls the ledger with a document (key, kind,
   location, lines).
2. The ledger writes the `stock_movements` rows. It reads stock but never writes the stock tables; the caller does.
3. In the same transaction it inserts an `erp_outbox` row for each document part (a document over 200 lines is
   split into parts). The row only names the document; the payload is built at the first send and then frozen.
4. As the last stock statement of the transaction the caller calls `ledger.BumpStockSeq` for each affected outlet,
   exactly once.
   Lock order is fixed: content versions, then `outlet_stock_seq` in outlet order, with stock rows locked before both.

Consequences: a document is queued if and only if its movements commit. A POS write never waits on the ERP. A sale
and a refund always bump the counter once even if no line moved stock, because tablets count "one own sale equals one
bump" to tell their own changes from foreign ones. Do not "fix" that.

A sale, refund or void movement also keeps `sold_at`, when it was made on the server's clock (NULL: not known). One
made before a completed count weighed its line, but stored after it, gets one row in `stock_count_late_sales` (no
foreign key, so a sale never locks the count). A transfer receipt booked late gets such a row for a line weighed after
the goods were first counted in (the earliest of `transfer_receive_requests.requested_at` and
`transfer_receive_approvals.issued_at`) and before they were booked. The row is only a mark to count again or to close
with a reason; stock is not changed, and a mark that cannot be written is only logged.

After any database restore, advance `outlet_stock_seq` past its pre-restore maximum (migration 0057 explains why).

## 4.5 Content versions (the sync wall)

Backoffice writes to reference data run inside `write.Repo.tx`, which bumps `content_versions` for every outlet
(`bumpVersion`) or only for chosen outlets (`bumpVersionOutlets`), and stamps the changed resource in the
manifest. Tablets read the version from `GET /sync/version` and pull when it changed (chapter 6). A new write path
that changes data a tablet caches must bump the version or tablets will not notice.

## 4.6 Migrations

- **Where.** `backend/internal/db/migrations/`, 136 files from `0001_init.sql` to `0139_shift_closed_by.sql`. They are
  embedded in the binary.
- **Runner.** `db.Migrate` creates `schema_migrations(name, applied_at)` and applies files in lexical filename
  order. Each file runs in its own transaction that first takes a transaction-scoped advisory lock and re-checks that
  the file is not yet applied, so several instances starting together apply a file once. The lock is
  transaction-scoped on purpose: it works behind a pooler.
- **When.** At every server start (and in `cmd/seed`). A no-traffic Cloud Run revision therefore already migrates
  the shared database. Migrations are forward-only; there is no down step.
- **Tracked by name, not number.** The number is only a sort key. Two files carry `0005`, there is no `0067`
  (kept reserved for a planned global SKU uniqueness index, see `docs/runbooks/erp-catalog-sync.md` section 5), and
  production applied `0058` to `0063` before `0057` existed, while a fresh database runs `0057` first. Never rename or renumber an applied file; production tracks the old name.
- **Lock timeout.** Every file from 0105 onward starts with `SET LOCAL lock_timeout = '5s';`. Older files set it
  only sometimes (about 30 do, for example 0057; 0100 and 0104 do not); treat it as the rule for new files. Hot-table changes take their strongest locks first in one statement (see
  `0077_*` and `0079_*`) to avoid deadlocks with a still-serving old revision.
- **One transaction per file** means `CREATE INDEX CONCURRENTLY` cannot be used. Keep new indexes on small or new
  tables, or plan a maintenance window.

### Procedure: add a migration

1. Find the highest number in the folder and on open branches. Use the next free number (today `0140`). If two
   branches pick the same number, both run, in filename order; agree on the order before merging.
2. Name the file `NNNN_short_snake_case.sql`. Start with a comment that says what it does, that it is additive, and
   the rollback stance (what the previous revision does with the new objects).
3. Add `SET LOCAL lock_timeout = '5s';`. If you alter a table that sales or refunds touch, lock all affected tables
   up front in one `LOCK TABLE ... IN ACCESS EXCLUSIVE MODE` statement (see 0079).
4. Write additive changes only: new tables, new nullable columns or columns with defaults, `IF NOT EXISTS`. Do not
   drop or rename a column that an older revision still uses. Put contract changes in a later release.
5. For a new column, trace every place that reads or writes the row: the read query, the JSON shape, the INSERT
   and the UPDATE paths. A column that is only added to the read side silently never saves.
   On new tables, counters and functions neither Supabase's web roles (`anon`, `authenticated`) nor `PUBLIC` have a
   right (migration 0132); `service_role` keeps the rights that Supabase gives it by name. Never grant anything to
   `anon`, `authenticated` or `PUBLIC`; the gate `TestTableRightsPostgres` fails if a migration does. Functions of the
   extensions stay runnable for everybody on purpose.
   A migration with a new table, or a new column of words, dates or JSON, also gets a decision in
   `scripts/staging/mask.sql`; `scripts/staging/copy-prod-to-staging.test.sh` names what is missing.
6. Add or update Go tests. If the change touches locking or transactions, run the PostgreSQL gate locally
   (`python3 -B scripts/ci/postgres_gate.py ...`).
7. Run it against a scratch local database: `go run ./cmd/seed` applies everything from empty. Check first that
   `DATABASE_URL` (environment or `backend/.env`) points at your local Compose database on port 5433, because `seed`
   migrates whatever database it is given.
8. Merge to `staging`, deploy to staging with a `stg-` tag (the migration runs at the no-traffic revision), check the
   log shows the migration and no restart loop, then release to production per [chapter 9](09-release-flow.md).
9. After the release, record the revision and the migration number in `HANDOFF.md`.

If a migration fails at boot, the new revision never becomes ready and the old revision keeps serving. Fix forward
with a new file; do not edit the failed one if it already ran anywhere.

One exception, `0132_table_rights.sql`: if it ran on staging and fails on production, correct that same file.
Databases that have it skip it by name, and a new file with a higher number would never be reached, because the runner
stops at the failed one. If staging needs the change too, repeat it in a new file (0132 is safe to run twice). Never
write a row into `schema_migrations` by hand.

## 4.7 Database access outside the server

- Production and staging databases are Supabase projects. Use the session pooler address stored in Secret Manager:
  the secret `DATABASE_URL_SUPABASE` for production and `DATABASE_URL_STAGING` for staging. Never use the secret
  literally named `DATABASE_URL`: it is the retired Neon database.
- Direct database writes (data fixes, restores) need the System Analyst's go-ahead. A staging data refresh goes
  through `scripts/staging/copy-prod-to-staging.sh` (chapter 8). Read-only checks use a single read-only transaction
  with the connection string injected from Secret Manager, never pasted into chat or files.
- `scripts/db-backup.sh` and `scripts/db-restore.sh` make and restore a portable backup file. The backup reads the
  environment variable `DATABASE_URL`; fill it from one of the two secrets above, never from the secret named
  `DATABASE_URL`. The restore reads `TARGET_DATABASE_URL`, which must be a new, empty database: it refuses anything
  else. Backup files hold customer data: keep them private and outside the repo. Steps: `RUNBOOK.md`, "Backups and
  restore". The daily encrypted copy in Google Cloud Storage is made by the job in `ops/backup/`
  (`docs/runbooks/backup.md`).
