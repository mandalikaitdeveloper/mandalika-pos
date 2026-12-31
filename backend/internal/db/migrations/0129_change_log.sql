-- 0129: Riwayat Perubahan. One row per change of users and rights, prices, promotions, discount codes,
-- outlets and settings, written in the transaction of the change. No foreign keys: rows outlive the
-- user and the record they name. changes is a list of {field, key, old, new} from a fixed list of
-- fields per type; it never holds a password, a PIN or a hash. actor_id NULL = no person.
-- The app keeps 24 months. Additive.
SET LOCAL lock_timeout = '5s';

CREATE TABLE change_log (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  source       text NOT NULL CHECK (source IN ('user', 'import', 'erp', 'system')),
  actor_id     uuid,
  actor_name   text NOT NULL DEFAULT '',
  entity_type  text NOT NULL,
  action       text NOT NULL,
  entity_id    uuid,
  entity_label text NOT NULL DEFAULT '',
  change_count integer NOT NULL DEFAULT 0,
  changes      jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(changes) = 'array')
);
CREATE INDEX idx_change_log_occurred ON change_log (occurred_at);
CREATE INDEX idx_change_log_type ON change_log (entity_type, occurred_at);
