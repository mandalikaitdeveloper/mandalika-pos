-- Moves every counter of a restored database past the numbers that the lost database gave out since the copy, so that
-- no number is used twice. Run by db-after-restore.sh inside one transaction. Safe to run again: it only moves up.
SET LOCAL lock_timeout = '10s';

-- Tablets compare these two counters with the value they saw last. The time in seconds is above any earlier value: no
-- counter grows faster than one per second.
INSERT INTO outlet_stock_seq (outlet_id, seq)
SELECT id, extract(epoch FROM now())::bigint FROM outlets
ON CONFLICT (outlet_id) DO UPDATE SET seq = GREATEST(outlet_stock_seq.seq + 1, EXCLUDED.seq), updated_at = now();

INSERT INTO content_versions (outlet_id, version)
SELECT id, extract(epoch FROM now())::bigint FROM outlets
ON CONFLICT (outlet_id) DO UPDATE SET version = GREATEST(content_versions.version + 1, EXCLUDED.version), updated_at = now();

-- Document numbers of this year, every kind: a kind that was first used after the backup has no row yet.
INSERT INTO doc_sequences (kind, year, next_seq)
SELECT kind, extract(year FROM now() AT TIME ZONE 'UTC')::int, 10000
  FROM unnest(ARRAY['SJ','TT','ISJ','ITT','ADJ','PB','SMK','RT']) AS kind
ON CONFLICT (kind, year) DO UPDATE SET next_seq = doc_sequences.next_seq + 10000;

-- Order and transfer numbers. Unlike setval, ALTER SEQUENCE is undone by a rollback. The oldest copy is 24 months old,
-- so order numbers move by more than two years of sales (1,300 a day). A copy from before migration 0133 still cuts
-- transfer numbers to five digits (lpad), so there they move by a small step only.
DO $$ DECLARE s text; n bigint; step bigint; BEGIN
  SELECT CASE WHEN pg_catalog.strpos(pg_catalog.pg_get_expr(d.adbin, d.adrelid), 'lpad') > 0 THEN 10000 ELSE 100000 END
    INTO STRICT step
    FROM pg_catalog.pg_attrdef d
    JOIN pg_catalog.pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
   WHERE d.adrelid = 'transfers'::pg_catalog.regclass AND a.attname = 'transfer_no';
  FOREACH s IN ARRAY ARRAY['order_no_seq','transfer_no_seq','ingredient_transfer_no_seq'] LOOP
    EXECUTE format('SELECT last_value + %s FROM %I', CASE s WHEN 'order_no_seq' THEN 1000000 ELSE step END, s) INTO n;
    EXECUTE format('ALTER SEQUENCE %I RESTART WITH %s', s, n);
  END LOOP;
END $$;

-- A placeholder tablet far above the highest receipt code, so that a new tablet cannot get a code that a tablet
-- registered after the backup already prints.
INSERT INTO pos_devices (device_id, outlet_id, code)
SELECT gen_random_uuid(), o.id,
       CASE WHEN ascii(p.code) <= 88 THEN chr(ascii(p.code) + 2) || repeat('Z', length(p.code) - 1)
            ELSE repeat('A', length(p.code)) || 'Z' END
  FROM (SELECT id FROM outlets ORDER BY id LIMIT 1) o,
       (SELECT COALESCE((SELECT code FROM pos_devices ORDER BY length(code) DESC, code DESC LIMIT 1), 'AA') AS code) p;
