-- 0127: marks on a sale. price_warning_reason: a line was sold at a price other than the price list.
-- gift_warning_reason: a gift line whose promotion or loyalty reason was not confirmed (comma-joined).
-- order_items.list_price: the list price when the sale arrived, only on a line whose price differs from it.
-- NULL = nothing to report, or a sale from before these columns. Additive.
SET LOCAL lock_timeout = '5s';

ALTER TABLE orders ADD COLUMN price_warning_reason text;
ALTER TABLE orders ADD COLUMN gift_warning_reason text;
ALTER TABLE order_items ADD COLUMN list_price numeric(14,2);
