-- Replace the customers of a copy by invented ones. Run by copy-prod-to-staging.sh restore, inside the
-- transaction that loads the copy: after the rows, before indexes, keys and triggers. No BEGIN or COMMIT here.
-- Every table of schema public has a line below. keep: no customer data. note: typed text, replaced by one
-- sentence. own: replaced by a statement further down. true: the table goes empty. A table, or a column of
-- words, dates, JSON, lists or bytes, that is missing here stops the copy: decide it, then add it.
CREATE TEMP TABLE decided (tab text PRIMARY KEY, emptied boolean, keep text, note text, own text) ON COMMIT DROP;
INSERT INTO pg_temp.decided VALUES
  ('app_settings', false, 'rounding_type rounding_direction payment_methods receipt receive_approver_roles documents_logo_url documents_brand_name documents_address_lines documents_phone documents_npwp wa_receipt_template receipt_page', '', ''),
  ('bottle_sizes', false, 'size', '', ''),
  ('bundle_items', false, 'product_name variant_size', '', ''),
  ('bundle_price_revision', false, '', '', ''),
  ('bundle_prices', false, 'line size updated_by', '', ''),
  ('bundles', false, 'name description image_url', '', ''),
  ('cash_flows', false, 'type cashier_name pending_shift_open_key', 'description', ''),
  ('categories', false, 'name description', '', ''),
  ('change_log', true, '', '', ''),
  ('content_versions', false, 'data_manifest', '', ''),
  ('cross_outlet_lookups', true, '', '', ''),
  ('custom_role_permissions', false, 'permission', '', ''),
  ('custom_roles', false, 'name', '', ''),
  ('customer_deletions', false, '', '', ''),
  ('customer_dup_candidates', false, 'status', '', 'phone'),
  ('customer_interactions', false, 'type interaction_date created_by_name', 'note', ''),
  ('customer_merges', false, 'field_choices moved_order_ids performed_by_name', '', 'dup_snapshot'),
  ('customer_segments', false, 'name color', '', ''),
  ('customer_tags', false, '', '', ''),
  ('customers', false, '', 'notes', 'name phone email birthday anniversary'),
  ('devices', false, 'label', '', ''),
  ('discount_codes', false, 'type start_date end_date', '', 'code retired_code_hash'),
  ('doc_sequences', false, 'kind', '', ''),
  ('erp_outbox', false, 'doc_key kind location_type ref_type ref_number status last_error hold_reason payload payload_sha256 erp_response', '', ''),
  ('erp_sync_runs', false, 'resource mode status error', '', ''),
  ('error_logs', true, '', '', ''),
  ('goods_receipt_items', false, 'variant_size', '', ''),
  ('goods_receipts', false, 'supplier source', 'note', ''),
  ('import_runs', false, 'kind idempotency_key delimiter summary status result', 'file_name', 'file_sha256'),
  ('ingredient_categories', false, 'name', '', ''),
  ('ingredient_goods_receipt_items', false, '', '', ''),
  ('ingredient_goods_receipts', false, 'supplier', 'note', ''),
  ('ingredient_outlet_stock', false, '', '', ''),
  ('ingredient_stock_adjustments', false, '', 'reason', ''),
  ('ingredient_stock_count_items', false, 'ingredient_name ingredient_unit', '', ''),
  ('ingredient_stock_counts', false, 'name status planned_date', 'notes', ''),
  ('ingredient_transfer_items', false, '', '', ''),
  ('ingredient_transfers', false, 'transfer_no status surat_jalan_no tanda_terima_no', 'note discrepancy_reason cancel_reason', ''),
  ('ingredient_warehouse_stock', false, '', '', ''),
  ('ingredients', false, 'name unit notes sku', '', ''),
  ('integration_watermarks', false, 'resource last_status last_error', '', ''),
  ('inventory_doc_events', false, 'doc_type action data', 'note', ''),
  ('login_events', true, '', '', ''),
  ('loyalty_condition_applications', false, 'condition_name trigger reward_type reward_product_ids', '', ''),
  ('loyalty_conditions', false, 'name type trigger reward_type reward_product_ids campaign_start_date campaign_end_date active_days applicable_product_ids', '', ''),
  ('loyalty_point_holds', false, '', '', ''),
  ('loyalty_settings', false, '', '', ''),
  ('operation_receipts', false, 'idempotency_key op_type scope', '', 'fingerprint outcome'),
  ('order_counters', false, 'day', '', ''),
  ('order_items', false, 'product_name variant_size refund_group bundle_role bundle_line bundle_size mark_reason', '', ''),
  ('order_ratings', false, 'salesman_name business_date tags', 'comment', ''),
  ('order_refund_items', false, '', '', ''),
  ('order_refunds', false, 'scope amount_warning payment_method reason_code refunded_by_name device_id ledger_document_key refund_business_date payout_source', 'reason', ''),
  ('order_tenders', false, 'method', 'reference', ''),
  ('order_void_followups', false, 'kind actor_name', 'note', ''),
  ('order_void_items', false, 'movement_key variant_size choice', '', ''),
  ('order_voids', false, 'business_date source authority mode reason_code voided_by_name device_id original_payment_method original_tenders erp_document_key', 'note', 'codes_released'),
  ('orders', false, 'order_number idempotency_key cashier_name salesman_name discount_type payment_method status surcharge_type discount_warning_reason tender_warning_reason refunded_by_name quote_warning_reason business_date refund_business_date pending_shift_open_key customer_warning_reason price_warning_reason gift_warning_reason marks_checked_by_name', 'notes refund_reason marks_check_note', 'customer_name discount_code discount_label discount_breakdown applied_discount_codes applied_discount_code_rows receipt_snapshot'),
  ('ota_releases', false, 'platform version url checksum commit_sha release_type', '', ''),
  ('ota_settings', false, '', '', ''),
  ('outlet_bottle_targets', false, 'month overrides', '', ''),
  ('outlet_giveaways', false, 'variant_size', '', ''),
  ('outlet_product_availability', false, '', '', ''),
  ('outlet_stock_seq', false, '', '', ''),
  ('outlet_variant_price', false, 'variant_size', '', ''),
  ('outlet_variant_stock', false, 'variant_size', '', ''),
  ('outlets', false, 'name address phone code logo_url timezone erp_slug erp_code', '', ''),
  ('point_transactions', false, 'type created_by_name', 'reason', ''),
  ('pos_devices', false, 'code app_version', '', ''),
  ('pos_layouts', false, 'name config updated_by', '', ''),
  ('price_groups', false, 'name', '', ''),
  ('price_history', false, 'variant_size', '', ''),
  ('processed_keys', false, 'idempotency_key', '', 'sale_fingerprint'),
  ('product_variants', false, 'size sku barcode erp_slug erp_name erp_category', '', ''),
  ('products', false, 'name brand description image_url upc images erp_group_key', '', ''),
  ('promo_reward_grants', false, 'product_name variant_size', '', ''),
  ('promotions', false, 'name description type applicable_product_ids applicable_variant_keys applicable_variant_sizes outlet_ids combinable_with active_from_hour active_to_hour active_days start_date end_date bxgy_config tiered_config bundle_config bundle_discount_config spin_wheel_config', '', ''),
  ('receipt_links', true, '', '', ''),
  ('receipt_templates', false, 'name blocks updated_by', '', ''),
  ('receipt_test_prints', false, 'blocks created_by', '', ''),
  ('receive_pin_attempts', false, 'device_id outcome doc_type', '', ''),
  ('receive_pin_lockouts', false, 'subject_kind', '', ''),
  ('recipe_ingredients', false, 'name_at_save unit_at_save', '', ''),
  ('recipe_versions', false, 'notes', '', ''),
  ('recipes', false, '', '', ''),
  ('refresh_tokens', false, 'revoke_reason', '', ''),
  ('sale_stock_exceptions', false, 'order_number product_name variant_size kind channel cashier_name acknowledged_by_name', 'acknowledge_note', ''),
  ('sales_staff', false, 'name', '', ''),
  ('sales_staff_outlets', false, '', '', ''),
  ('schema_migrations', false, 'name', '', ''),
  ('shift_corrections', false, 'kind method', '', ''),
  ('shifts', false, 'outlet_name cashier_name status counted_by_method refunds_paid_by_method business_date drawer sales_by_method closed_by_name', '', ''),
  ('stock_adjustment_requests', false, 'number status variant_size reason_code', 'reason_text decision_note', ''),
  ('stock_count_items', false, 'product_name variant_size sku reason_code', 'reason_text', ''),
  ('stock_count_late_sales', false, 'variant_size order_number resolution', 'note', ''),
  ('stock_counts', false, 'name status planned_date reason_code type', 'notes reason_text rejected_note', ''),
  ('stock_io_documents', false, 'number status transaction_date', 'note decision_note', ''),
  ('stock_io_lines', false, 'variant_size direction reason_code', 'note', ''),
  ('stock_movements', false, 'dedupe_key kind location_type variant_size ref_type ref_number ref_line actor device_id flags', '', ''),
  ('stock_requisition_items', false, 'variant_size', 'note', ''),
  ('stock_requisitions', false, 'number status needed_by', 'note decision_note', ''),
  ('store_return_lines', false, 'variant_size reason_code', 'note', ''),
  ('store_returns', false, 'number status', 'note decision_note check_in_note', ''),
  ('sync_logs', false, 'cashier_name counts', '', ''),
  ('sync_review_items', true, '', '', ''),
  ('tags', false, 'name color', '', ''),
  ('transfer_items', false, 'variant_size', '', ''),
  ('transfer_receive_approvals', false, 'receipt_key device_id consumed_key', '', 'fingerprint'),
  ('transfer_receive_requests', false, 'status items received_via idempotency_key', 'discrepancy_reason decision_note', ''),
  ('transfers', false, 'transfer_no status received_via received_idempotency_key surat_jalan_no tanda_terima_no', 'note discrepancy_reason', ''),
  ('user_outlets', false, '', '', ''),
  ('user_permissions', false, 'permission', '', ''),
  ('users', false, 'email password_hash display_name role photo_url receive_pin_hash', '', ''),
  ('warehouse_stock_adjustments', false, 'variant_size reason_code', 'reason', ''),
  ('warehouse_variant_stock', false, 'variant_size', '', ''),
  ('warehouses', false, 'name code address phone logo_url erp_slug', '', '');

DO $$
DECLARE t text; r record;
BEGIN
  IF to_regclass('public._staging_copy') IS NULL THEN
    RAISE EXCEPTION 'public._staging_copy is missing: this is not a copy for staging, refusing';
  END IF;
  SELECT string_agg(x, ', ' ORDER BY x) INTO t FROM (
    SELECT c.relname || CASE WHEN d.tab IS NULL THEN ' (the whole table)' ELSE '.' || a.attname END AS x
      FROM pg_catalog.pg_class c
      LEFT JOIN pg_temp.decided d ON d.tab = c.relname
      LEFT JOIN pg_catalog.pg_attribute a ON d.tab IS NOT NULL AND a.attrelid = c.oid AND a.attnum > 0
           AND NOT a.attisdropped AND a.attgenerated = ''
           AND a.atttypid NOT IN ('uuid'::regtype, 'int2'::regtype, 'int4'::regtype, 'int8'::regtype, 'numeric'::regtype,
                                  'float4'::regtype, 'float8'::regtype, 'bool'::regtype, 'timestamptz'::regtype)
           AND a.attname <> ALL (string_to_array(concat_ws(' ', d.keep, d.note, d.own), ' '))
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'm', 'f') AND c.relname <> '_staging_copy'
       AND (d.tab IS NULL OR (NOT d.emptied AND a.attname IS NOT NULL))) u;
  IF t IS NOT NULL THEN
    RAISE EXCEPTION 'nobody decided yet whether these hold personal data of customers: %. Add them to scripts/staging/mask.sql', t;
  END IF;
  FOR r IN   -- production may be older than this file: only a warning (the restore hides notices)
    SELECT d.tab || coalesce('.' || w.col, '') AS x
      FROM pg_temp.decided d
      LEFT JOIN LATERAL unnest(string_to_array(concat_ws(' ', nullif(d.keep, ''), nullif(d.note, ''), nullif(d.own, '')), ' ')) AS w(col) ON true
     WHERE to_regclass('public.' || quote_ident(d.tab)) IS NULL
        OR (w.col IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
             WHERE a.attrelid = to_regclass('public.' || quote_ident(d.tab)) AND a.attname = w.col AND NOT a.attisdropped))
     ORDER BY 1
  LOOP RAISE WARNING 'not in this database: %', r.x; END LOOP;
END $$;

-- 1. Tables that go empty. Ratings stay, without their link (the foreign key does not exist yet).
UPDATE public.order_ratings SET link_id = NULL WHERE link_id IS NOT NULL;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tab FROM pg_temp.decided WHERE emptied AND to_regclass('public.' || quote_ident(tab)) IS NOT NULL LOOP
    EXECUTE format('TRUNCATE public.%I', r.tab);
  END LOOP;
END $$;

-- 2. Typed notes: one sentence. Empty stays empty. 10 to 64 characters, see the checks on order_voids and order_tenders.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT d.tab, string_agg(format('%1$I = CASE WHEN btrim(%1$I) <> '''' THEN ''Catatan disamarkan'' ELSE %1$I END', w.col), ', ') AS sets,
           string_agg(format('btrim(%I) <> ''''', w.col), ' OR ') AS cond
      FROM pg_temp.decided d
      CROSS JOIN LATERAL unnest(string_to_array(nullif(d.note, ''), ' ')) AS w(col)
      JOIN pg_catalog.pg_attribute a ON a.attrelid = to_regclass('public.' || quote_ident(d.tab)) AND a.attname = w.col AND NOT a.attisdropped
     GROUP BY d.tab
  LOOP EXECUTE format('UPDATE public.%I SET %s WHERE %s', r.tab, r.sets, r.cond); END LOOP;
END $$;

-- 3. People. One invented number per real number, however it was written; the counters follow the creation
-- date, so older customers keep theirs in a later copy.
CREATE FUNCTION pg_temp.phone_key(raw text) RETURNS text LANGUAGE sql IMMUTABLE AS
  $$ SELECT coalesce(nullif(public.normalize_phone(raw), ''), nullif(btrim(raw), '')) $$;
CREATE TEMP TABLE phone_map ON COMMIT DROP AS
SELECT key, '0840' || lpad((row_number() OVER (ORDER BY min(seen), key))::text, 8, '0') AS fake
  FROM (SELECT pg_temp.phone_key(phone) AS key, created_at AS seen FROM public.customers
        UNION ALL SELECT pg_temp.phone_key(phone), created_at FROM public.customer_dup_candidates
        UNION ALL SELECT pg_temp.phone_key(dup_snapshot->>'phone'), created_at FROM public.customer_merges) p
 WHERE key IS NOT NULL GROUP BY key;
ALTER TABLE pg_temp.phone_map ADD PRIMARY KEY (key);

CREATE TEMP TABLE person ON COMMIT DROP AS
SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM public.customers;
ALTER TABLE pg_temp.person ADD PRIMARY KEY (id);
CREATE FUNCTION pg_temp.person_name(n bigint) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'Pelanggan Uji ' || lpad(n::text, 7, '0') $$;
CREATE FUNCTION pg_temp.person_email(n bigint) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'pelanggan' || lpad(n::text, 7, '0') || '@contoh.invalid' $$;
CREATE FUNCTION pg_temp.person_birthday(n bigint) RETURNS date LANGUAGE sql IMMUTABLE AS $$ SELECT date '1990-01-01' + (n * 37 % 365)::int $$;
CREATE FUNCTION pg_temp.person_anniversary(n bigint) RETURNS date LANGUAGE sql IMMUTABLE AS $$ SELECT date '2015-01-01' + (n * 53 % 365)::int $$;

UPDATE public.orders o SET customer_name = pg_temp.person_name(p.n)
  FROM pg_temp.person p WHERE p.id = o.customer_id AND btrim(o.customer_name) <> '';
-- Sales without a customer record (never linked, or the customer was deleted): the same name gets the same invented name.
WITH loose AS (
  SELECT lower(btrim(customer_name)) AS key, row_number() OVER (ORDER BY min(created_at), lower(btrim(customer_name))) AS n
    FROM public.orders o WHERE btrim(customer_name) <> '' AND NOT EXISTS (SELECT 1 FROM pg_temp.person p WHERE p.id = o.customer_id)
   GROUP BY 1)
UPDATE public.orders o SET customer_name = 'Pembeli Uji ' || lpad(l.n::text, 7, '0')
  FROM loose l WHERE l.key = lower(btrim(o.customer_name)) AND NOT EXISTS (SELECT 1 FROM pg_temp.person p WHERE p.id = o.customer_id);

UPDATE public.customer_merges m SET dup_snapshot = jsonb_strip_nulls(jsonb_build_object(
    'id', m.dup_snapshot->'id', 'points', m.dup_snapshot->'points', 'pointsDebt', m.dup_snapshot->'pointsDebt',
    'totalSpent', m.dup_snapshot->'totalSpent', 'visitCount', m.dup_snapshot->'visitCount', 'lastVisit', m.dup_snapshot->'lastVisit',
    'name', CASE WHEN m.dup_snapshot->>'name' <> '' THEN coalesce(pg_temp.person_name(p.n), 'Pelanggan Uji') END,
    'phone', (SELECT f.fake FROM pg_temp.phone_map f WHERE f.key = pg_temp.phone_key(m.dup_snapshot->>'phone'))))
  FROM public.customer_merges s LEFT JOIN pg_temp.person p ON p.id = s.dup_id
 WHERE s.id = m.id AND m.dup_snapshot <> '{}'::jsonb;
UPDATE public.customer_dup_candidates d SET phone = f.fake FROM pg_temp.phone_map f WHERE f.key = pg_temp.phone_key(d.phone);
UPDATE public.customers c SET
    name = CASE WHEN c.deleted_at IS NOT NULL AND c.name = 'Pelanggan dihapus' THEN c.name ELSE pg_temp.person_name(p.n) END,
    phone = coalesce((SELECT f.fake FROM pg_temp.phone_map f WHERE f.key = pg_temp.phone_key(c.phone)), ''),
    email = CASE WHEN btrim(c.email) <> '' THEN pg_temp.person_email(p.n) END,
    birthday = CASE WHEN c.birthday IS NOT NULL THEN pg_temp.person_birthday(p.n) END,
    anniversary = CASE WHEN c.anniversary IS NOT NULL THEN pg_temp.person_anniversary(p.n) END
  FROM pg_temp.person p WHERE p.id = c.id;

-- 4. Discount codes. A code of one customer can carry the name. Every code text that is not a live code without an
-- owner gets one invented text, the same wherever it stands, so refunds, voids and limits per customer still find it.
-- A label of a sale is a code text too, unless it is the manual discount or the name of a promotion.
CREATE TEMP TABLE code_map ON COMMIT DROP AS
SELECT old, 'PRIBADI-' || lpad((row_number() OVER (ORDER BY min(seen), old))::text, 7, '0') AS new
  FROM (SELECT code AS old, created_at AS seen FROM public.discount_codes WHERE customer_id IS NOT NULL AND retired_code_hash IS NULL
        UNION ALL SELECT discount_code, created_at FROM public.orders
        UNION ALL SELECT t.code, o.created_at FROM public.orders o CROSS JOIN LATERAL jsonb_array_elements_text(
                    CASE WHEN jsonb_typeof(o.applied_discount_codes) = 'array' THEN o.applied_discount_codes ELSE '[]' END) AS t(code)
        UNION ALL SELECT t.code, o.created_at FROM public.orders o CROSS JOIN LATERAL jsonb_object_keys(
                    CASE WHEN jsonb_typeof(o.applied_discount_code_rows) = 'object' THEN o.applied_discount_code_rows ELSE '{}' END) AS t(code)
        UNION ALL SELECT t.code, v.voided_at FROM public.order_voids v CROSS JOIN LATERAL jsonb_array_elements_text(
                    CASE WHEN jsonb_typeof(v.codes_released) = 'array' THEN v.codes_released ELSE '[]' END) AS t(code)
        UNION ALL SELECT t.label, o.created_at FROM public.orders o CROSS JOIN LATERAL (
                    SELECT o.discount_label UNION ALL SELECT e.v->>'label' FROM jsonb_array_elements(
                      CASE WHEN jsonb_typeof(o.discount_breakdown) = 'array' THEN o.discount_breakdown ELSE '[]' END) AS e(v)) AS t(label)
         WHERE t.label <> 'Diskon Manual' AND NOT EXISTS (SELECT 1 FROM public.promotions r WHERE r.name = t.label)) x
 WHERE btrim(old) <> '' AND NOT EXISTS (SELECT 1 FROM public.discount_codes d WHERE d.code = x.old AND d.customer_id IS NULL)
 GROUP BY old;
ALTER TABLE pg_temp.code_map ADD PRIMARY KEY (old);

CREATE FUNCTION pg_temp.code(raw text) RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT coalesce((SELECT m.new FROM pg_temp.code_map m WHERE m.old = raw), raw) $$;
CREATE FUNCTION pg_temp.codes(list jsonb) RETURNS jsonb LANGUAGE sql STABLE AS
  $$ SELECT CASE WHEN jsonb_typeof(list) = 'array' THEN coalesce((SELECT jsonb_agg(pg_temp.code(t.c) ORDER BY t.i)
       FROM jsonb_array_elements_text(list) WITH ORDINALITY AS t(c, i)), '[]') ELSE list END $$;
CREATE FUNCTION pg_temp.hash(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT encode(sha256(convert_to(t, 'UTF8')), 'hex') $$;
UPDATE public.discount_codes d SET retired_code_hash = coalesce(
    (SELECT pg_temp.hash(m.new) FROM pg_temp.code_map m WHERE pg_temp.hash(m.old) = d.retired_code_hash),
    (SELECT d.retired_code_hash FROM public.discount_codes p WHERE p.customer_id IS NULL AND pg_temp.hash(p.code) = d.retired_code_hash),
    pg_temp.hash(d.id::text))
 WHERE d.retired_code_hash IS NOT NULL;
UPDATE public.discount_codes SET code = pg_temp.code(code) WHERE customer_id IS NOT NULL AND retired_code_hash IS NULL;
UPDATE public.order_voids SET codes_released = pg_temp.codes(codes_released) WHERE codes_released IS NOT NULL;
UPDATE public.orders o SET
    discount_code = pg_temp.code(discount_code), discount_label = pg_temp.code(discount_label),
    applied_discount_codes = pg_temp.codes(applied_discount_codes),
    applied_discount_code_rows = CASE WHEN jsonb_typeof(applied_discount_code_rows) = 'object' THEN
        coalesce((SELECT jsonb_object_agg(pg_temp.code(e.key), e.value) FROM jsonb_each(applied_discount_code_rows) e), '{}') ELSE applied_discount_code_rows END,
    discount_breakdown = CASE WHEN jsonb_typeof(discount_breakdown) = 'array' THEN
        coalesce((SELECT jsonb_agg(CASE WHEN jsonb_typeof(e.v->'label') = 'string' THEN jsonb_set(e.v, '{label}', to_jsonb(pg_temp.code(e.v->>'label'))) ELSE e.v END ORDER BY e.i)
                    FROM jsonb_array_elements(discount_breakdown) WITH ORDINALITY AS e(v, i)), '[]') ELSE discount_breakdown END
 WHERE discount_code IS NOT NULL OR discount_label IS NOT NULL OR applied_discount_codes IS NOT NULL
    OR applied_discount_code_rows IS NOT NULL OR discount_breakdown IS NOT NULL;

-- 5. The receipt as the tablet sent it: the server only asks whether there is one.
UPDATE public.orders SET receipt_snapshot = '{}'::jsonb WHERE receipt_snapshot IS NOT NULL;

-- 6. Answers kept for repeated sends: of an object only the ids the server reads stay, a whole answer stored as
-- text becomes a plain ok. A fingerprint is taken over what was sent or typed, so each comes from a row's own key.
UPDATE public.operation_receipts SET
    outcome = CASE WHEN jsonb_typeof(outcome) = 'object' THEN
        coalesce((SELECT jsonb_object_agg(e.key, e.value) FROM jsonb_each(outcome) e
                   WHERE e.key IN ('orderId', 'refundState', 'replacementOrderId', 'ok')), '{}')
      ELSE '{"ok":true}' END,
    fingerprint = pg_temp.hash(idempotency_key);
UPDATE public.transfer_receive_approvals SET fingerprint = pg_temp.hash(id::text);
UPDATE public.import_runs SET file_sha256 = pg_temp.hash(id::text),   -- the stored report repeats it
    result = CASE WHEN jsonb_typeof(result) = 'object' AND result ? 'fileSha256'
      THEN jsonb_set(result, '{fileSha256}', to_jsonb(pg_temp.hash(id::text))) ELSE result END;
DO $$
BEGIN   -- a production from before the column has nothing to clear
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
              WHERE attrelid = to_regclass('public.processed_keys') AND attname = 'sale_fingerprint' AND NOT attisdropped) THEN
    UPDATE public.processed_keys SET sale_fingerprint = NULL WHERE sale_fingerprint IS NOT NULL;
  END IF;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.customers WHERE phone <> '' AND phone !~ '^0840[0-9]{8}$') THEN
    RAISE EXCEPTION 'a phone number was not replaced';
  END IF;
END $$;
