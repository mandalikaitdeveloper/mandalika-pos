#!/usr/bin/env bash
# Tests for `copy-prod-to-staging.sh`: a copy for staging carries invented customers (mask.sql). A throwaway
# PostgreSQL with the app's real migrations, gcloud stubbed. Run: bash scripts/staging/copy-prod-to-staging.test.sh
set -uo pipefail
# shellcheck source=../lib/pg-test-server.sh
. "$(dirname "${BASH_SOURCE[0]}")/../lib/pg-test-server.sh"
MASK="$SCRIPTS/staging/mask.sql"

# ── Production: the real schema, with marked people. Every name contains "Rahasia", every phone "8127777" ──
sql postgres "CREATE DATABASE prod TEMPLATE src"
sql prod 'DROP TABLE "Odd name (x)"; DROP TABLE odd_lines; DROP TABLE bulk; TRUNCATE customers CASCADE;'
cat >"$WORK/fixture.sql" <<'SQL'
\set o '\'00000000-0000-0000-0000-0000000000a1\''
\set o2 '\'00000000-0000-0000-0000-0000000000a2\''
\set u '\'00000000-0000-0000-0000-0000000000b1\''
INSERT INTO outlets (id, name, phone) VALUES (:o, 'Toko Uji', '0215550100'), (:o2, 'Toko Dua', '0215550101');
INSERT INTO users (id, email, password_hash, display_name, role) VALUES (:u, 'kasir@uji.invalid', 'x', 'Kasir Uji', 'cashier');
INSERT INTO shifts (id, outlet_id, cashier_id, cashier_name, status, opened_at) VALUES ('00000000-0000-0000-0000-0000000000c1', :o, :u, 'Kasir Uji', 'open', now());
INSERT INTO customers (id, name, phone, email, birthday, anniversary, notes, created_at, merged_into, deleted_at) VALUES
 ('00000000-0000-0000-0000-000000000001','Rahasia Satu','0812-7777-001','satu@rahasia.id','1988-02-29','2010-05-05','suka oud, Rahasia', '2026-01-01', NULL, NULL),
 ('00000000-0000-0000-0000-000000000002','Rahasia Dua','+62 8127777002',NULL,NULL,NULL,'', '2026-01-02', NULL, NULL),
 ('00000000-0000-0000-0000-000000000003','Rahasia Satu','628127777001',NULL,NULL,NULL,NULL, '2026-01-03', '00000000-0000-0000-0000-000000000001', NULL),
 ('00000000-0000-0000-0000-000000000004','Pelanggan dihapus','',NULL,NULL,NULL,NULL, '2026-01-04', NULL, now()),
 ('00000000-0000-0000-0000-000000000005','Rahasia Lima','8127777',NULL,NULL,NULL,NULL, '2026-01-05', NULL, NULL);
INSERT INTO customer_dup_candidates (new_customer_id, existing_customer_id, phone, status) VALUES ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001','628127777001','merged');
INSERT INTO customer_merges (keeper_id, dup_id, field_choices, dup_snapshot) VALUES ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000003','{"name":"keeper"}','{"id":"00000000-0000-0000-0000-000000000003","name":"Rahasia Satu","phone":"628127777001","email":"a@rahasia.id","notes":"Rahasia","birthday":"1988-02-29","points":5}');
INSERT INTO promotions (name, type, value) VALUES ('Promo Gajian', 'percentage', 10);
INSERT INTO discount_codes (id, code, type, value, customer_id, is_active, retired_code_hash) VALUES
 ('00000000-0000-0000-0000-0000000000d1','HEMAT10','percentage',10,NULL,true,NULL),
 ('00000000-0000-0000-0000-0000000000d2','RAHASIASATU','percentage',10,'00000000-0000-0000-0000-000000000001',true,NULL),
 ('00000000-0000-0000-0000-0000000000d3','deleted-00000000-0000-0000-0000-0000000000d3','percentage',10,'00000000-0000-0000-0000-000000000004',false,encode(sha256('RAHASIAEMPAT'),'hex')),
 ('00000000-0000-0000-0000-0000000000d4','deleted-00000000-0000-0000-0000-0000000000d4','percentage',10,'00000000-0000-0000-0000-000000000004',false,encode(sha256('RAHASIAENAM'),'hex')),
 ('00000000-0000-0000-0000-0000000000d5','deleted-00000000-0000-0000-0000-0000000000d5','percentage',10,'00000000-0000-0000-0000-000000000004',false,encode(sha256('HEMAT10'),'hex'));
INSERT INTO orders (id, order_number, order_uuid, idempotency_key, outlet_id, cashier_id, cashier_name, customer_id, customer_name, subtotal, total, payment_method, status, shift_id, created_at, notes, discount_code, discount_label, discount_breakdown, applied_discount_codes, applied_discount_code_rows, receipt_snapshot, quoted_total) VALUES
 ('00000000-0000-0000-0000-0000000000e1','AA-1',gen_random_uuid(),'k1',:o,:u,'Kasir Uji','00000000-0000-0000-0000-000000000001','Rahasia Satu (lama)',1,1,'cash','completed','00000000-0000-0000-0000-0000000000c1','2026-02-01','antar ke Rahasia 08127777001','RAHASIASATU','RAHASIASATU','[{"label":"RAHASIASATU","amount":1},{"label":"HEMAT10","amount":2}]','["RAHASIASATU","HEMAT10"]','{"RAHASIASATU":"00000000-0000-0000-0000-0000000000d2","HEMAT10":"00000000-0000-0000-0000-0000000000d1"}','{"x":"Rahasia"}',1),
 ('00000000-0000-0000-0000-0000000000e2','AA-2',gen_random_uuid(),'k2',:o,:u,'Kasir Uji',NULL,'Rahasia Empat',1,1,'cash','completed',NULL,'2026-02-02',NULL,'RAHASIAEMPAT','Promo Gajian','[{"label":"Diskon Manual"},{"label":"Promo Gajian"},{"label":"RAHASIAEMPAT"},{"label":"KODERAHASIA"}]','["RAHASIAEMPAT"]',NULL,NULL,NULL),
 ('00000000-0000-0000-0000-0000000000e3','AA-3',gen_random_uuid(),'k3',:o,:u,'Kasir Uji',NULL,'rahasia empat ',1,1,'cash','completed',NULL,'2026-02-03','',NULL,NULL,'null',NULL,NULL,NULL,NULL),
 ('00000000-0000-0000-0000-0000000000e4','AA-4',gen_random_uuid(),'k4',:o,:u,'Kasir Uji',NULL,NULL,1,1,'cash','completed',NULL,'2026-02-04',NULL,NULL,'Diskon Manual',NULL,NULL,NULL,NULL,NULL);
INSERT INTO point_transactions (customer_id, type, points, balance_after, reason) VALUES ('00000000-0000-0000-0000-000000000001','adjust',5,5,'Gabung dari 628127777001 (Rahasia Satu)');
INSERT INTO order_voids (order_id, outlet_id, business_date, after_close, counted_in_close, source, authority, mode, reason_code, note, original_total, original_payment_method, original_tenders, visit_reversed, codes_released, erp_document_key)
 VALUES ('00000000-0000-0000-0000-0000000000e1', :o, '2026-02-01', false, false, 'pos', 'any', 'none', 'lainnya', 'Rahasia salah bayar', 1, 'cash', '[{"method":"cash","amount":1}]', true, '["RAHASIASATU"]', 'k');
UPDATE orders SET marks_checked_at = now(), marks_checked_by = :u, marks_checked_by_name = 'Kasir Uji', marks_check_note = 'harga untuk Ibu Rahasia' WHERE order_number = 'AA-1';
INSERT INTO order_tenders (order_id, seq, method, amount, tendered, reference) VALUES ('00000000-0000-0000-0000-0000000000e1', 1, 'cash', 1, 1, 'Rahasia 7777');
INSERT INTO receipt_links (id, order_id, outlet_id, token_hash, recipient_masked, recipient_source, created_by, net_salt, net_hash, expires_at)
 VALUES ('00000000-0000-0000-0000-0000000000f1','00000000-0000-0000-0000-0000000000e1', :o, sha256('t'), '****7001', 'typed', :u, substr(sha256('s'),1,16), sha256('n'), now());
INSERT INTO order_ratings (order_id, link_id, outlet_id, business_date, stars, comment) VALUES ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000000f1', :o, '2026-02-01', 5, 'Terima kasih, Rahasia');
INSERT INTO sync_review_items (idempotency_key, outlet_id, op_type, payload, client_created_at, reported_by) VALUES ('k9', :o, 'order', '{"customerName":"Rahasia"}', now(), :u);
INSERT INTO cross_outlet_lookups (user_id, outlet_id, query_kind, query_value) VALUES (:u, :o, 'phone', '7001');
INSERT INTO error_logs (source, message) VALUES ('sync', 'gagal untuk Rahasia');
INSERT INTO login_events (result, app, email) VALUES ('success', 'pos', 'kasir@uji.invalid');
INSERT INTO change_log (source, entity_type, action, entity_label) VALUES ('user', 'discount_code', 'update', 'RAHASIASATU');
-- Stored answers: a whole document kept as text, and the receipt of a new customer.
INSERT INTO operation_receipts (idempotency_key, op_type, scope, fingerprint, outcome) VALUES
 ('k-dokumen', 'stock_io', 's', 'sidik-dokumen', to_jsonb('{"note":"untuk Ibu Rahasia 08127777001"}'::text)),
 ('dev:00000000-0000-0000-0000-000000000001', 'customer_create', 's', 'sidik-pelanggan', '{"orderId":"00000000-0000-0000-0000-0000000000e1","name":"Rahasia Satu"}'),
 ('k-batal', 'void', 's', 'sidik-batal', '{"orderId":"o1","refundState":"full","replacementOrderId":"o2","ok":true,"name":"Rahasia Satu"}');
INSERT INTO processed_keys (idempotency_key, order_id, sale_fingerprint) VALUES ('k1', '00000000-0000-0000-0000-0000000000e1', 'sidik-penjualan');
INSERT INTO import_runs (kind, idempotency_key, file_name, file_sha256, delimiter, total_rows, summary, result)
 VALUES ('customers', 'imp-1', 'pelanggan Rahasia.csv', 'sidik-berkas', ',', 1, '{}', '{"fileSha256":"sidik-berkas","kind":"customers"}');
INSERT INTO stock_count_late_sales (movement_id, outlet_id, stock_count_id, product_id, variant_size, qty, sold_at, arrived_at, resolved_at, resolution, note)
 VALUES (gen_random_uuid(), :o, gen_random_uuid(), gen_random_uuid(), '30ml', 1, now(), now(), now(), 'closed', 'sudah dihitung Rahasia');
INSERT INTO transfers (id, source_outlet_id, dest_outlet_id, note) VALUES ('00000000-0000-0000-0000-000000000071', :o, :o2, 'antar Rahasia');
INSERT INTO transfer_receive_requests (transfer_id, status, items, discrepancy_reason, received_via, requested_by, decision_note)
 VALUES ('00000000-0000-0000-0000-000000000071', 'rejected', '[]', 'kurang, kata Rahasia', 'pos', :u, 'Rahasia salah hitung');
INSERT INTO transfer_receive_approvals (outlet_id, transfer_id, receipt_key, fingerprint, requested_by, approver_id, pin_set_at, expires_at)
 VALUES (:o2, '00000000-0000-0000-0000-000000000071', 'rk-1', 'sidik-transfer', :u, :u, now(), now());
SQL
psql -X -q -v ON_ERROR_STOP=1 "$(url prod)" -f "$WORK/fixture.sql" || { echo "FAIL: the sample rows did not load" >&2; exit 1; }

# ── The logins, the secrets and the targets ───────────────────────────────────────────────────────────
for r in postgres.stgref postgres.prodref; do sql postgres "CREATE ROLE \"$r\" LOGIN PASSWORD '$PW'"; done
sql postgres "CREATE ROLE anon; CREATE ROLE authenticated"
sql prod "GRANT USAGE ON SCHEMA public TO \"postgres.prodref\"; GRANT SELECT ON ALL TABLES IN SCHEMA public TO \"postgres.prodref\"; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO \"postgres.prodref\""
mkdir "$WORK/bin" "$WORK/tmp" "$WORK/oldpg"
cat >"$WORK/bin/gcloud" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  *--secret=DATABASE_URL_SUPABASE*) printf '%s' "$FAKE_PROD" ;;
  *--secret=DATABASE_URL_STAGING*) printf '%s' "$FAKE_STAGING" ;;
  *--secret=DATABASE_URL*) printf '%s' "postgres://o:x@neon.invalid/n" ;;
esac
STUB
# A pg_restore from before protected mode: its help does not name --restrict-key.
cat >"$WORK/oldpg/pg_restore" <<'STUB'
#!/usr/bin/env bash
[ "${1:-}" != --help ] || { umask >"$UMASK_SEEN"; echo "old pg_restore"; exit 0; }
exec "$REAL_PG_RESTORE" "$@"
STUB
chmod +x "$WORK/bin/gcloud" "$WORK/oldpg/pg_restore"
export PATH="$WORK/bin:$PATH" CLOUDSDK_CONFIG="$WORK/no-account"
# Nothing below may run with the real gcloud: it would hand out the addresses of the real databases.
[ "$(command -v gcloud)" = "$WORK/bin/gcloud" ] || { echo "FAIL: the gcloud stand-in is not first on PATH; nothing was started" >&2; exit 1; }
FAKE_PROD="$(url prod postgres.prodref)"; export FAKE_PROD
# copy <target database> <subcommand...>
copy() { TMPDIR="$WORK/tmp" TRGM_SCHEMA=public CRYPTO_SCHEMA=extensions FAKE_STAGING="$(url "$1" postgres.stgref)" run bash "$SCRIPTS/staging/copy-prod-to-staging.sh" "${@:2}" <<<stgref; }
# Like Supabase: whatever the login creates in schema public is open to the web roles.
target() {
  sql postgres "CREATE DATABASE $1 OWNER \"postgres.stgref\""
  local kind
  for kind in TABLES SEQUENCES FUNCTIONS; do sql "$1" "ALTER DEFAULT PRIVILEGES FOR ROLE \"postgres.stgref\" IN SCHEMA public GRANT ALL ON $kind TO anon, authenticated"; done
}
no_leftover() { is "$(ls -A "$WORK/tmp")" ""; }
empty_target() { is "$(tables_in "$1")" 0; }

# ── A copy ────────────────────────────────────────────────────────────────────────────────────────────
copy none dump "$WORK/prod.dump"; check "dump works" worked
target staging
copy staging restore "$WORK/prod.dump"; check "restore works" worked
list_matches() { worked && ! said "not in this database"; }
check "the list of mask.sql matches the migrations" list_matches
check "no readable work file is left behind" no_leftover
check "the rows that were replaced are cleared away" is "$(sql staging "SELECT last_vacuum IS NOT NULL, last_analyze IS NOT NULL FROM pg_stat_user_tables WHERE relname = 'customers'")" "t|t"

MARKERS='rahasia|8127777'
text_of prod "$WORK/prod.txt"; text_of staging "$WORK/staging.txt"
source_marked() { grep -qiE "$MARKERS" "$WORK/prod.txt"; }
no_marker() { ! grep -iE "$MARKERS" "$WORK/staging.txt" | cut -c1-160 | head -n 5 | grep .; }
check "the source holds the marked people" source_marked
check "no marked name or phone arrives in staging" no_marker
check "nor in the planner statistics" is "$(sql staging "SELECT count(*) FROM pg_stats WHERE schemaname = 'public' AND concat(most_common_vals::text, histogram_bounds::text) ~* '$MARKERS'")" 0

# ── The same person, the same number ──────────────────────────────────────────────────────────────────
phone() { sql staging "SELECT phone FROM customers WHERE id = '00000000-0000-0000-0000-00000000000$1'"; }
P1="$(phone 1)"
check "an invented number" grep -qE '^0840[0-9]{8}$' <<<"$P1"
check "one number for a person however it was written" is "$(sql staging "SELECT string_agg(DISTINCT p, ',') FROM (
  SELECT phone AS p FROM customers WHERE id = '00000000-0000-0000-0000-000000000003'
  UNION ALL SELECT phone FROM customer_dup_candidates UNION ALL SELECT dup_snapshot->>'phone' FROM customer_merges) x")" "$P1"
check "other people have other numbers" is "$(sql staging "SELECT count(DISTINCT phone) FROM customers WHERE phone <> ''")" 3
check "phone_norm follows" is "$(sql staging "SELECT count(*) FROM customers WHERE phone <> phone_norm")" 0
check "names, the deleted record keeps its own" is "$(sql staging "SELECT string_agg(name, '|' ORDER BY created_at) FROM customers")" \
  "Pelanggan Uji 0000001|Pelanggan Uji 0000002|Pelanggan Uji 0000003|Pelanggan dihapus|Pelanggan Uji 0000005"
order() { sql staging "SELECT $2 FROM orders WHERE order_number = 'AA-$1'"; }
check "a linked sale carries the customer's name" is "$(order 1 customer_name)" "Pelanggan Uji 0000001"
check "sales without a record share one name per old name" is "$(order 2 customer_name)|$(order 3 customer_name)" "Pembeli Uji 0000001|Pembeli Uji 0000001"

# ── Codes ─────────────────────────────────────────────────────────────────────────────────────────────
CODE="$(sql staging "SELECT code FROM discount_codes WHERE id = '00000000-0000-0000-0000-0000000000d2'")"
check "a personal code gets an invented text" grep -qE '^PRIBADI-[0-9]{7}$' <<<"$CODE"
check "the same text in every place" is "$(sql staging "SELECT concat_ws(' ', discount_code, discount_label, discount_breakdown->0->>'label',
  applied_discount_codes->>0, (SELECT k FROM jsonb_object_keys(applied_discount_code_rows) k WHERE k <> 'HEMAT10'), (SELECT codes_released->>0 FROM order_voids))
  FROM orders WHERE order_number = 'AA-1'")" "$CODE $CODE $CODE $CODE $CODE $CODE"
check "a code for everybody stays" is "$(order 1 "discount_breakdown->1->>'label'")/$(order 1 "applied_discount_codes->>1")" "HEMAT10/HEMAT10"
check "a retired code is still recognised" is "$(sql staging "SELECT retired_code_hash = encode(sha256(convert_to((SELECT discount_code FROM orders WHERE order_number = 'AA-2'), 'UTF8')), 'hex')
  FROM discount_codes WHERE id = '00000000-0000-0000-0000-0000000000d3'")" t
retired() { sql staging "SELECT retired_code_hash = encode(sha256(convert_to($2, 'UTF8')), 'hex') FROM discount_codes WHERE id = '00000000-0000-0000-0000-0000000000$1'"; }
check "a retired code that no sale carries gets a new hash" is "$(retired d4 id::text)" t
check "a retired code whose text is a code for everybody keeps its hash" is "$(retired d5 "'HEMAT10'")" t
check "a code that stands only in a label is replaced" grep -qE '^PRIBADI-[0-9]{7}$' <<<"$(order 2 "discount_breakdown->3->>'label'")"
check "manual discount and promotion names stay" is "$(order 2 "concat_ws('/', discount_breakdown->0->>'label', discount_breakdown->1->>'label', discount_label)")/$(order 4 discount_label)" \
  "Diskon Manual/Promo Gajian/Promo Gajian/Diskon Manual"

# ── Stored answers, fingerprints, notes, emptied tables ───────────────────────────────────────────────
receipt() { sql staging "SELECT $2 FROM operation_receipts WHERE op_type = '$1'"; }
check "a stored document becomes a plain ok" is "$(receipt stock_io outcome::text)" '{"ok": true}'
check "a stored answer keeps only the ids the server reads" is "$(receipt customer_create outcome::text)" '{"orderId": "00000000-0000-0000-0000-0000000000e1"}'
check "all four ids the server reads stay" is "$(receipt void "outcome = '{\"orderId\":\"o1\",\"refundState\":\"full\",\"replacementOrderId\":\"o2\",\"ok\":true}'::jsonb")" t
check "a receipt's fingerprint comes from its key" is "$(receipt customer_create "fingerprint = encode(sha256(convert_to(idempotency_key, 'UTF8')), 'hex')")" t
check "a sale's fingerprint is cleared" is "$(sql staging "SELECT count(*), count(sale_fingerprint) FROM processed_keys")" "1|0"
check "other fingerprints of typed text are replaced" is "$(sql staging "SELECT (SELECT count(*) FROM import_runs WHERE file_sha256 = 'sidik-berkas') + (SELECT count(*) FROM transfer_receive_approvals WHERE fingerprint = 'sidik-transfer')")" 0
check "the stored report carries the file's new hash" is "$(sql staging "SELECT result->>'fileSha256' = file_sha256, result->>'kind' FROM import_runs")" "t|customers"
check "typed notes become one sentence" is "$(sql staging "SELECT string_agg(DISTINCT n, ',') FROM (
  SELECT note AS n FROM stock_count_late_sales UNION ALL SELECT decision_note FROM transfer_receive_requests
  UNION ALL SELECT discrepancy_reason FROM transfer_receive_requests UNION ALL SELECT note FROM order_voids
  UNION ALL SELECT reference FROM order_tenders UNION ALL SELECT reason FROM point_transactions) x")" "Catatan disamarkan"
check "the note of a checked mark too, its checker stays" is "$(order 1 "marks_check_note, marks_checked_by_name")" "Catatan disamarkan|Kasir Uji"
check "an empty note stays empty" is "$(order 3 "notes = ''")" t
check "logs, links, the change history and parked items arrive empty" is "$(sql staging "SELECT (SELECT count(*) FROM cross_outlet_lookups) + (SELECT count(*) FROM error_logs)
  + (SELECT count(*) FROM change_log) + (SELECT count(*) FROM login_events) + (SELECT count(*) FROM receipt_links) + (SELECT count(*) FROM sync_review_items)")" 0
check "ratings stay, without their link" is "$(sql staging "SELECT count(*), count(link_id) FROM order_ratings")" "1|0"

# ── Nothing lost by loading in sections ───────────────────────────────────────────────────────────────
schema_of() { pg_dump -s --no-owner --no-acl --schema=public -T _staging_copy "$(url "$1")" | tr -d '\r' | grep -v -E '^\\(un)?restrict ' >"$2"; }
same_structure() { schema_of prod "$WORK/a"; schema_of staging "$WORK/b"; diff "$WORK/a" "$WORK/b" | head -n 6; cmp -s "$WORK/a" "$WORK/b"; }
check "the structure is production's" same_structure
check "all triggers are on" is "$(sql staging "SELECT count(*) FILTER (WHERE tgenabled = 'O') = count(*) AND count(*) > 0 FROM pg_trigger WHERE NOT tgisinternal")" t
# A NULL function list means PUBLIC may run it, so the defaults are read too. Members of extensions are left out.
check "PUBLIC and the web roles have no right on the app's objects" is "$(sql staging "
  WITH web AS (SELECT 0::oid AS id UNION ALL SELECT oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated')),
  obj AS (
    SELECT c.relname::text AS name, coalesce(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END::\"char\", c.relowner)) AS acl
      FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
    UNION ALL
    SELECT p.proname::text, coalesce(p.proacl, acldefault('f', p.proowner))
      FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e'))
  SELECT count(*) FROM obj, LATERAL aclexplode(obj.acl) a WHERE a.grantee IN (SELECT id FROM web)")" 0

copy staging neutralise; check "neutralise works afterwards" worked

# ── Refusals, all before the first write ──────────────────────────────────────────────────────────────
untouched() { is "$(tables_in "$1")|$(sql "$1" "SELECT count(*) FROM pg_extension WHERE extname <> 'plpgsql'")" "0|0"; }
copy staging restore "$WORK/prod.dump"; check "a filled staging is refused" refused_saying "already holds tables"
check "and stays as it was" is "$(phone 1)" "$P1"

sql prod "DELETE FROM schema_migrations WHERE name = '0121_order_customer_warning.sql'"
pg_dump --no-owner --no-acl -Fc --schema=public -f "$WORK/old.dump" "$(url prod)"
target old
copy old restore "$WORK/old.dump"; check "a dump from before migration 0121 is refused" refused_saying "older than migration 0121"
check "before anything is written" untouched old
copy none dump "$WORK/old2.dump"; check "dump says so while staging is still filled" refused_saying "older than migration 0121"
check "and keeps no file" test ! -e "$WORK/old2.dump"
sql prod "INSERT INTO schema_migrations (name) VALUES ('0121_order_customer_warning.sql')"

target oldtools
umask 022; export UMASK_SEEN="$WORK/umask"
PATH="$WORK/oldpg:$PATH" copy oldtools restore "$WORK/prod.dump"; check "PostgreSQL programs without protected mode are refused" refused_saying "17.6 or newer"
check "before anything is written" untouched oldtools
check "restore keeps its files to the operator" is "$(cat "$UMASK_SEEN")" 0077

# ── Something new that nobody decided about ───────────────────────────────────────────────────────────
sql prod "ALTER TABLE outlets ADD COLUMN contact_person text, ADD COLUMN contact_birthday date, ADD COLUMN contact_extra jsonb; CREATE TABLE loyal_friends (id uuid); GRANT SELECT ON loyal_friends TO \"postgres.prodref\""
copy none dump "$WORK/new.dump"; target undecided
copy undecided restore "$WORK/new.dump"; check "an undecided column stops the copy" refused_saying "outlets.contact_person"
check "and an undecided date column" said "outlets.contact_birthday"
check "and an undecided JSON column" said "outlets.contact_extra"
check "and an undecided table" said "loyal_friends (the whole table)"
check "no table arrives" empty_target undecided
check "no readable work file is left behind after a refusal" no_leftover
sql prod "ALTER TABLE outlets DROP COLUMN contact_person, DROP COLUMN contact_birthday, DROP COLUMN contact_extra; DROP TABLE loyal_friends"

# ── A production that is older than this checkout ─────────────────────────────────────────────────────
sql prod "DROP TABLE outlet_bottle_targets; ALTER TABLE processed_keys DROP COLUMN sale_fingerprint"
copy none dump "$WORK/older.dump"; target older
copy older restore "$WORK/older.dump"; check "an older production can be copied" worked
check "with a warning" said "not in this database: outlet_bottle_targets"

# ── The list itself ───────────────────────────────────────────────────────────────────────────────────
sql postgres "CREATE DATABASE every TEMPLATE src"
sql every 'DROP TABLE "Odd name (x)"; DROP TABLE odd_lines; DROP TABLE bulk; TRUNCATE customers CASCADE;'
sql every "CREATE SCHEMA t; CREATE TABLE t.decided (tab text PRIMARY KEY, emptied boolean, keep text, note text, own text)"
{ echo 'INSERT INTO t.decided VALUES'; sed -n '/^INSERT INTO pg_temp.decided VALUES/,/);\r\{0,1\}$/p' "$MASK" | sed 1d; } >"$WORK/decided.sql"
psql -X -q -v ON_ERROR_STOP=1 "$(url every)" -f "$WORK/decided.sql" || bad "the list of mask.sql could not be read"

# A column that sounds like typed text, or holds JSON, may stay only with a reason here.
cat >"$WORK/kept.txt" <<'TXT'
app_settings.payment_methods the payment methods of the company
app_settings.receipt the company's receipt layout
app_settings.receipt_page text of the company's receipt page
bundles.description describes a product
categories.description describes a category
content_versions.data_manifest version numbers
erp_outbox.erp_response the ERP's answer about stock documents
erp_outbox.hold_reason why a stock document is held, the ERP's message about it
erp_outbox.payload articles, amounts and staff ids
import_runs.result counts and codes, without the values of the file
import_runs.summary counts
ingredients.notes describes a raw material
inventory_doc_events.data numbers and reason codes
loyalty_condition_applications.reward_product_ids product ids
loyalty_conditions.active_days week days
loyalty_conditions.applicable_product_ids product ids
loyalty_conditions.reward_product_ids product ids
orders.customer_warning_reason fixed code words
orders.discount_warning_reason fixed code words
orders.gift_warning_reason fixed code words
orders.price_warning_reason fixed code words
order_items.mark_reason fixed code words
orders.quote_warning_reason fixed code words
orders.tender_warning_reason fixed code words
order_voids.original_tenders methods and amounts
outlet_bottle_targets.overrides numbers per day
pos_layouts.config screen layout
products.description describes a product
products.images picture addresses
promotions.active_days week days
promotions.applicable_product_ids product ids
promotions.applicable_variant_keys product sizes
promotions.applicable_variant_sizes bottle sizes
promotions.bundle_config promotion rules
promotions.bundle_discount_config promotion rules
promotions.bxgy_config promotion rules
promotions.combinable_with promotion ids
promotions.description describes a promotion
promotions.outlet_ids outlet ids
promotions.spin_wheel_config promotion rules
promotions.tiered_config promotion rules
receipt_templates.blocks the company's receipt layout
receipt_test_prints.blocks the company's receipt layout
receive_pin_attempts.outcome one of five fixed words
recipe_versions.notes describes a recipe
refresh_tokens.revoke_reason one of four fixed words
shifts.counted_by_method amounts per payment method
shifts.drawer amounts and one time
shifts.refunds_paid_by_method amounts per payment method
shifts.sales_by_method amounts per payment method
sync_logs.counts counts
customer_merges.field_choices which record each field came from
transfer_receive_requests.items products, sizes and counts
users.password_hash employees sign in with it
users.receive_pin_hash employees approve with it
TXT
LC_ALL=C sort "$WORK/kept.txt" | cut -d' ' -f1 >"$WORK/kept.want"
sql every "SELECT d.tab || '.' || a.attname FROM t.decided d
  CROSS JOIN LATERAL unnest(string_to_array(d.keep, ' ')) w(col)
  JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || d.tab) AND a.attname = w.col
 WHERE a.atttypid = 'jsonb'::regtype OR a.attname ~ '(note|notes|reason|reason_text|comment|description|message|reference|outcome|fingerprint|hash)\$'" | LC_ALL=C sort >"$WORK/kept.got"
reasons_match() { diff "$WORK/kept.want" "$WORK/kept.got"; }   # < listed here only, > kept by mask.sql without a reason here
check "every kept text or JSON column has its reason" reasons_match

# Every column: one row in every table with a marker everywhere, without keys and checks.
cat >"$WORK/every.sql" <<'SQL'
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT conrelid::regclass AS t, conname FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype IN ('f', 'c') LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.t, r.conname); END LOOP;
  FOR r IN SELECT c.oid::regclass AS t,
      string_agg(quote_ident(a.attname), ', ') AS cols,
      string_agg(CASE
        WHEN c.relname || '.' || a.attname = 'customer_merges.dup_snapshot' THEN '''{"name":"RAHASIA","phone":"08127777009","notes":"RAHASIA"}'''
        WHEN c.relname || '.' || a.attname = 'orders.applied_discount_code_rows' THEN '''{"RAHASIA":"x"}'''
        WHEN c.relname || '.' || a.attname = 'orders.discount_breakdown' THEN '''[{"label":"RAHASIA"}]'''
        WHEN c.relname || '.' || a.attname = 'discount_codes.retired_code_hash' THEN 'NULL'
        WHEN c.relname || '.' || a.attname = 'promotions.name' THEN '''Promo'''
        WHEN a.atttypid = 'text'::regtype THEN '''RAHASIA'''
        WHEN a.atttypid = 'jsonb'::regtype THEN '''["RAHASIA"]'''
        WHEN a.atttypid = 'text[]'::regtype THEN '''{RAHASIA}'''
        WHEN a.atttypid = 'uuid[]'::regtype THEN '''{}'''
        WHEN a.atttypid = 'bytea'::regtype THEN 'convert_to(''RAHASIA'', ''UTF8'')'
        WHEN a.atttypid = 'date'::regtype THEN '''1988-08-08'''
        WHEN a.atttypid = 'uuid'::regtype THEN 'gen_random_uuid()'
        WHEN a.atttypid = 'bool'::regtype THEN 'false'
        WHEN a.atttypid = 'timestamptz'::regtype THEN 'now()'
        ELSE '1' END, ', ') AS vals
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname <> 'schema_migrations'
   GROUP BY c.oid LOOP
    EXECUTE format('ALTER TABLE %s DISABLE TRIGGER USER', r.t);
    EXECUTE format('TRUNCATE %s', r.t);
    EXECUTE format('INSERT INTO %s (%s) OVERRIDING SYSTEM VALUE VALUES (%s)', r.t, r.cols, r.vals);
  END LOOP;
END $$;
SQL
psql -X -q -v ON_ERROR_STOP=1 "$(url every)" -f "$WORK/every.sql" || bad "the marked rows did not load"
# Prints the listed columns, outside "keep", that still hold a marker.
cat >"$WORK/marked.sql" <<'SQL'
SELECT format('SELECT %L WHERE EXISTS (SELECT 1 FROM public.%I WHERE %s)', d.tab || '.' || w.col, d.tab,
    CASE WHEN a.atttypid = 'date'::regtype THEN format('%I = ''1988-08-08''', a.attname)
         ELSE format('%I::text ~ ''RAHASIA|8127777''', a.attname) END)
  FROM t.decided d
  CROSS JOIN LATERAL unnest(string_to_array(concat_ws(' ', nullif(d.note, ''), nullif(d.own, '')), ' ')) w(col)
  JOIN pg_attribute a ON a.attrelid = to_regclass('public.' || d.tab) AND a.attname = w.col
\gexec
SQL
marked() { psql -X -q -At -v ON_ERROR_STOP=1 "$(url every)" -f "$WORK/marked.sql" | tr -d '\r' | LC_ALL=C sort; }
marked >"$WORK/before"
# retired_code_hash starts empty here; the sample rows above cover it.
sql every "SELECT count(*) FROM t.decided d CROSS JOIN LATERAL unnest(string_to_array(concat_ws(' ', nullif(d.note, ''), nullif(d.own, '')), ' ')) w" >"$WORK/listed"
check "each listed column held the marker before" is "$(($(wc -l <"$WORK/before") + 1))" "$(cat "$WORK/listed")"
# Both refusals undo their transaction, so the real run below starts from the same rows.
run psql -X -q -v ON_ERROR_STOP=1 --single-transaction -f "$MASK" "$(url every)"
check "mask.sql refuses a database without the marker" refused_saying "this is not a copy for staging"
sed "s/'0840' ||/'0841' ||/" "$MASK" >"$WORK/other-prefix.sql"
differs() { ! cmp -s "$MASK" "$WORK/other-prefix.sql"; }
check "the changed copy of mask.sql differs" differs
run psql -X -q -v ON_ERROR_STOP=1 --single-transaction -c "CREATE TABLE public._staging_copy (restored_at timestamptz)" -f "$WORK/other-prefix.sql" "$(url every)"
check "a phone number that was not replaced stops the copy" refused_saying "a phone number was not replaced"
run psql -X -q -v ON_ERROR_STOP=1 --single-transaction -c "CREATE TABLE public._staging_copy (restored_at timestamptz)" -f "$MASK" "$(url every)"
check "mask.sql runs over a row in every table" worked
check "no listed column keeps the marker" is "$(marked | tr '\n' ' ')" ""
check "the emptied tables are empty" is "$(sql every "SELECT string_agg(tab, ' ') FROM t.decided WHERE emptied AND (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', tab), false, true, '')))[1]::text <> '0'")" ""

finish
