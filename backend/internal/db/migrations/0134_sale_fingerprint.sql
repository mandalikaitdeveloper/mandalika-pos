-- 0134: what a stored sale contained, to tell a repeated send from another sale under the same key.
-- NULL = not known (a sale from before this column, or stored by the previous server). Additive.
SET LOCAL lock_timeout = '5s';

ALTER TABLE processed_keys ADD COLUMN sale_fingerprint text;
