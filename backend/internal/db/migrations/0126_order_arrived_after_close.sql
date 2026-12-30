-- 0126: whether a sale was saved after its shift was closed, so that the close did not count it.
-- NULL = not known (sales from before this column); the void rules then compare the times. Additive.
SET LOCAL lock_timeout = '5s';

ALTER TABLE orders ADD COLUMN arrived_after_close boolean;
