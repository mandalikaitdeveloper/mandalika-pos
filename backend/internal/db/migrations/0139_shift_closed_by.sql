-- 0139: who closed a shift. NULL = not known (closed before this, or by an app that did not say who).
-- No foreign key: the name outlives the account. Additive; the previous server ignores both.
SET LOCAL lock_timeout = '5s';

ALTER TABLE shifts ADD COLUMN closed_by uuid, ADD COLUMN closed_by_name text;
