-- 0133: Transfer numbers keep at least five digits and grow when they need more; existing numbers stay as they are.
-- pos_devices keeps what the tablet last said about data it has not sent yet. NULL = not known. Additive only.
SET LOCAL lock_timeout = '5s';

ALTER TABLE transfers ALTER COLUMN transfer_no
  SET DEFAULT ('TRF-' || to_char(nextval('transfer_no_seq'), 'FM9999999999999900000'));
ALTER TABLE ingredient_transfers ALTER COLUMN transfer_no
  SET DEFAULT ('ITRF-' || to_char(nextval('ingredient_transfer_no_seq'), 'FM9999999999999900000'));

ALTER TABLE pos_devices
  ADD COLUMN queue_count     integer CHECK (queue_count >= 0),
  ADD COLUMN queue_oldest_at timestamptz,
  ADD COLUMN queue_seen_at   timestamptz;
