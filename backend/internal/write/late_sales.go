package write

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// Late sales: a sale sold before a counted line was weighed but stored after it is taken off stock
// twice. It only gets a mark in stock_count_late_sales (one per sale movement) so the line can be
// counted again; stock is never corrected here. Marks are written from both sides, by the sale
// (MarkLateSales) and by the completion (settleLateSales), and each side holds the item's stock row
// while it looks: the completion sees the committed sale, or the sale sees the completed count.
// The count row is never locked for a mark (a sale locks stock first, a count locks its row first).

const markLateSalesSQL = `
INSERT INTO stock_count_late_sales (movement_id, outlet_id, stock_count_id, product_id, variant_size, order_id, order_number, qty, sold_at, arrived_at)
SELECT m.id, m.location_id, l.id, m.product_id, m.variant_size, m.ref_id, m.ref_number, -m.qty, m.sold_at, m.recorded_at
  FROM stock_movements m
  JOIN LATERAL (
    SELECT c.id, COALESCE(i.counted_at, c.completed_at) AS counted_at
      FROM stock_counts c JOIN stock_count_items i ON i.stock_count_id = c.id
     WHERE c.outlet_id = m.location_id AND c.status = 'completed' AND c.completed_at > m.sold_at
       AND i.product_id = m.product_id AND i.variant_size = m.variant_size AND i.actual_qty IS NOT NULL
     ORDER BY c.completed_at DESC, c.id LIMIT 1) l ON l.counted_at > m.sold_at
 WHERE m.kind = 'sale' AND m.ref_type = 'order' AND m.ref_id = $1 AND m.location_type = 'outlet' AND m.qty < 0
ON CONFLICT (movement_id) DO NOTHING`

// MarkLateSales marks the sale movements of one order that a completed count already weighed the
// shelf after: the newest completed count of each item. The caller holds the order's stock rows and
// must not let an error here fail the sale (run it in a savepoint).
func MarkLateSales(ctx context.Context, tx pgx.Tx, orderID string) error {
	_, err := tx.Exec(ctx, markLateSalesSQL, orderID)
	return err
}

// A sale this count did not weigh: sold before the line was counted and stored after it (by
// counted_seq, or by time when that is not known), or, for a line compared with the stock at the
// start, sold before the start and stored after it. An older open mark moves to this count.
const settleLateSalesSQL = `
INSERT INTO stock_count_late_sales (movement_id, outlet_id, stock_count_id, product_id, variant_size, order_id, order_number, qty, sold_at, arrived_at)
SELECT m.id, c.outlet_id, c.id, m.product_id, m.variant_size, m.ref_id, m.ref_number, -m.qty, m.sold_at, m.recorded_at
  FROM stock_counts c
  JOIN stock_count_items i ON i.stock_count_id = c.id AND i.actual_qty IS NOT NULL
  JOIN stock_movements m ON m.location_type = 'outlet' AND m.location_id = c.outlet_id
       AND m.product_id = i.product_id AND m.variant_size = i.variant_size
 WHERE c.id = $1 AND m.kind = 'sale' AND m.qty < 0 AND m.sold_at IS NOT NULL
   AND m.recorded_at > c.started_at - interval '10 minutes'
   AND ( ( m.sold_at < COALESCE(i.counted_at, now())
           AND CASE WHEN i.counted_seq IS NOT NULL THEN m.seq > i.counted_seq
                    WHEN i.baseline_qty IS NOT NULL THEN m.recorded_at > i.counted_at
                    ELSE m.recorded_at > c.started_at END )
      OR ( i.baseline_qty IS NULL AND m.recorded_at > c.started_at AND m.sold_at < c.started_at ) )
ON CONFLICT (movement_id) DO UPDATE SET stock_count_id = EXCLUDED.stock_count_id
  WHERE stock_count_late_sales.resolved_at IS NULL`

// The open marks this count did not take over are on items it weighed after the sale arrived.
const resolveRecountedSQL = `
UPDATE stock_count_late_sales l
   SET resolved_at = now(), resolution = 'recounted', resolved_by = $3, resolved_count_id = $1
  FROM stock_count_items i
 WHERE i.stock_count_id = $1 AND i.actual_qty IS NOT NULL AND l.outlet_id = $2
   AND l.product_id = i.product_id AND l.variant_size = i.variant_size
   AND l.resolved_at IS NULL AND l.stock_count_id <> $1`

// settleLateSales is the completion side, for an outlet count. It runs after applyCountDeltas has
// locked the stock row of every counted line (a zero difference included). The order matters: marks
// move to this count first, the rest of the counted items' open marks are then recounted.
func settleLateSales(ctx context.Context, t pgx.Tx, countID, outletID, actor string) error {
	if _, e := t.Exec(ctx, settleLateSalesSQL, countID); e != nil {
		return e
	}
	_, e := t.Exec(ctx, resolveRecountedSQL, countID, outletID, nullUUID(actor))
	return e
}
