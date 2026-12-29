-- 0124: a tablet update first reaches the pilot outlet, then an admin opens it for every tablet.
-- target_version_code is the APK build a release is for. native_version_code stays the build it is offered
-- to EVERY tablet of: NULL while the release is in the pilot or withdrawn, so a server from before this
-- migration never offers such a row. Older rows keep target_version_code NULL. release_type NULL = not known.
SET LOCAL lock_timeout = '5s';

ALTER TABLE ota_releases
  ADD COLUMN target_version_code integer,
  ADD COLUMN release_type text CHECK (release_type IN ('test', 'production')),
  ADD COLUMN opened_at    timestamptz,
  ADD COLUMN opened_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN withdrawn_at timestamptz,
  ADD COLUMN withdrawn_by uuid REFERENCES users(id) ON DELETE SET NULL;

CREATE TABLE ota_settings (
  id              smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  pilot_outlet_id uuid REFERENCES outlets(id) ON DELETE SET NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      uuid REFERENCES users(id) ON DELETE SET NULL
);

-- BSD is the pilot outlet when exactly one active outlet matches; otherwise an admin chooses it.
INSERT INTO ota_settings (id, pilot_outlet_id)
SELECT 1, (SELECT (array_agg(id))[1] FROM outlets
            WHERE is_active AND (upper(btrim(code)) = 'BSD' OR lower(btrim(erp_slug)) = 'bsd' OR name ~* '\mBSD\M')
           HAVING count(*) = 1);
