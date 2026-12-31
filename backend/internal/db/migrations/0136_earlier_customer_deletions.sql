-- 0136: customers deleted before every deletion was written into customer_deletions (the pull names the last 90 days
-- of that list, so tablets forget them). Each keeps the time it was deleted. Repeatable; adds rows only.
SET LOCAL lock_timeout = '5s';

INSERT INTO customer_deletions (customer_id, deleted_at)
SELECT id, deleted_at FROM customers WHERE deleted_at IS NOT NULL
ON CONFLICT DO NOTHING;
