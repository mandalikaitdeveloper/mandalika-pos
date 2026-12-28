-- 0122: stock counts and sales that arrive late. sold_at is the time of sale on the server's clock
-- and counted_seq the last stock movement weighed when a line was counted. A sale sold before a line
-- was counted but stored after it gets a row in stock_count_late_sales, so the line can be counted
-- again; stock is never corrected by itself. No foreign key on purpose: a sale must not lock the
-- count row. NULL = not known. Additive.
SET LOCAL lock_timeout = '5s';

ALTER TABLE stock_movements   ADD COLUMN sold_at timestamptz;   -- sale lines only
ALTER TABLE stock_count_items ADD COLUMN counted_seq bigint;

CREATE TABLE stock_count_late_sales (
  movement_id       uuid PRIMARY KEY,        -- the sale's stock movement: one mark per sale line
  outlet_id         uuid NOT NULL,
  stock_count_id    uuid NOT NULL,
  product_id        uuid NOT NULL,
  variant_size      text NOT NULL,
  order_id          uuid,
  order_number      text,
  qty               integer NOT NULL,
  sold_at           timestamptz NOT NULL,
  arrived_at        timestamptz NOT NULL,
  resolved_at       timestamptz,
  resolution        text CHECK (resolution IN ('recounted','closed')),
  resolved_by       uuid,
  resolved_count_id uuid,
  note              text,
  CHECK ((resolved_at IS NULL) = (resolution IS NULL)),
  CHECK (resolution <> 'closed' OR length(btrim(coalesce(note,''))) > 0)
);
CREATE INDEX stock_count_late_sales_count ON stock_count_late_sales (stock_count_id);
CREATE INDEX stock_count_late_sales_open  ON stock_count_late_sales (outlet_id, product_id, variant_size) WHERE resolved_at IS NULL;
CREATE INDEX stock_counts_outlet_completed ON stock_counts (outlet_id, completed_at) WHERE status = 'completed';
