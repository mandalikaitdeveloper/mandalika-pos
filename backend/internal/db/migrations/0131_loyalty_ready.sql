-- 0131: loyalty. reward_year: the outlet-local calendar year a gift was given in; NULL = not known (older rows).
-- loyalty_point_holds: points the server confirmed online for one sale. expires_at only frees the points
-- for other sales; the row stays valid for its own sale. Additive.
SET LOCAL lock_timeout = '5s';
ALTER TABLE loyalty_condition_applications ADD COLUMN reward_year smallint;
CREATE TABLE loyalty_point_holds (
  order_uuid      uuid PRIMARY KEY,
  customer_id     uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  outlet_id       uuid NOT NULL,
  points          integer NOT NULL CHECK (points > 0),
  redemption_rate numeric(14,4) NOT NULL CHECK (redemption_rate > 0),
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz
);
CREATE INDEX loyalty_point_holds_open ON loyalty_point_holds (customer_id) WHERE used_at IS NULL;
