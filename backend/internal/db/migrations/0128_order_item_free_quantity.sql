-- 0128: how many units of a sale line the customer got for free: gift lines at Rp0 and units whose whole price a
-- promotion took off. The weekly bottle report leaves them out.
-- NULL = not known (sales from before this column); the report then leaves out only Rp0 lines known to be gifts
-- (sold_as_gift or reward_promotion_id). No default and no backfill, so that "not known" never reads as
-- "nothing free". Additive.
SET LOCAL lock_timeout = '5s';
ALTER TABLE order_items ADD COLUMN free_quantity integer;
