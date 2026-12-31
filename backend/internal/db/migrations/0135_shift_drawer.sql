-- 0135: what the drawer should hold at the closing, and the shift's sales per method.
-- drawer NULL = no drawer comparison (closed the old way). Additive; the previous server ignores both.
SET LOCAL lock_timeout = '5s';

ALTER TABLE shifts ADD COLUMN drawer jsonb, ADD COLUMN sales_by_method jsonb;

-- The closing sums the shift's cash entries while it holds the shift row.
CREATE INDEX idx_cash_flows_shift ON cash_flows(shift_id) WHERE shift_id IS NOT NULL;
