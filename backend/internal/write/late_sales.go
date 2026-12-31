package write

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/apperr"
)

// Late sales: a sale sold before a counted line was weighed but stored after it is taken off stock
// twice. It only gets a mark in stock_count_late_sales (one per sale movement) so the line can be
// counted again; stock is never corrected here. Marks are written from both sides, by the sale
// (MarkLateSales) and by the completion (settleLateSales), and each side holds the item's stock row
// while it looks: the completion sees the committed sale, or the sale sees the completed count.
// The count row is never locked for a mark (a sale locks stock first, a count locks its row first).
//
// Stock a refund or a void put back is marked the same way (MarkLateReturns): made before the line
// was counted and stored after it, the goods were on the shelf that was weighed and are added twice.
//
// A transfer receipt booked after its count was confirmed (a tablet that was stuck, a count that
// waited for approval) is the same case: the goods were there when they were first counted in and a
// line weighed in between gets them twice. The transfer_in movement is marked in the same way.

// countedInAt is the first time the goods of one transfer (%s) were counted in: the earliest count
// sent for approval (also a rejected one) or approval a tablet obtained with a PIN, used or not (an
// expired one is replaced under a new key, or the receipt is done in the Backoffice). NULL = neither.
const countedInAt = `SELECT LEAST(
      (SELECT min(requested_at) FROM transfer_receive_requests WHERE transfer_id = %[1]s),
      (SELECT min(issued_at) FROM transfer_receive_approvals WHERE transfer_id = %[1]s)) AS at`

// markLateSQL marks the movements of source (stock_movements rows with happened_at, the moment the
// goods moved) that the newest completed count of their item weighed the shelf after.
func markLateSQL(source string) string {
	return `
INSERT INTO stock_count_late_sales (movement_id, outlet_id, stock_count_id, product_id, variant_size, order_id, order_number, qty, sold_at, arrived_at)
SELECT m.id, m.location_id, l.id, m.product_id, m.variant_size, m.ref_id, m.ref_number, abs(m.qty), m.happened_at, m.recorded_at
  FROM (` + source + `) m
  JOIN LATERAL (
    SELECT c.id, COALESCE(i.counted_at, c.completed_at) AS counted_at
      FROM stock_counts c JOIN stock_count_items i ON i.stock_count_id = c.id
     WHERE c.outlet_id = m.location_id AND c.status = 'completed' AND c.completed_at > m.happened_at
       AND i.product_id = m.product_id AND i.variant_size = m.variant_size AND i.actual_qty IS NOT NULL
     ORDER BY c.completed_at DESC, c.id LIMIT 1) l ON l.counted_at > m.happened_at
 WHERE m.location_type = 'outlet'
ON CONFLICT (movement_id) DO NOTHING`
}

var (
	markLateSalesSQL = markLateSQL(`SELECT *, sold_at AS happened_at FROM stock_movements
    WHERE kind = 'sale' AND ref_type = 'order' AND ref_id = $1 AND qty < 0`)
	markLateReturnsSQL = markLateSQL(`SELECT *, sold_at AS happened_at FROM stock_movements
    WHERE document_id = ANY($1::uuid[]) AND kind IN ('refund','void') AND qty > 0`)
	markLateReceiptSQL = markLateSQL(`SELECT sm.*, q.at AS happened_at FROM stock_movements sm
    CROSS JOIN LATERAL (` + fmt.Sprintf(countedInAt, "sm.ref_id") + `) q
    WHERE sm.kind = 'transfer_in' AND sm.ref_type = 'transfer' AND sm.ref_id = $1 AND sm.qty > 0`)
)

// MarkLateReturns marks the stock the refund or void ledger documents put back that a completed
// count already weighed the shelf with. By document, never by order: the order's older movements
// were stored before counts that did weigh them. The caller holds the stock rows.
func MarkLateReturns(ctx context.Context, tx pgx.Tx, documentIDs []string) error {
	_, err := tx.Exec(ctx, markLateReturnsSQL, documentIDs)
	return err
}

// TryMark runs a mark in a savepoint and only logs its error: a mark never refuses or delays the
// sale, refund, void or receipt it belongs to.
func TryMark(ctx context.Context, tx pgx.Tx, ref string, mark func(pgx.Tx) error) {
	sp, err := tx.Begin(ctx)
	if err == nil {
		if err = mark(sp); err == nil {
			err = sp.Commit(ctx)
		} else if rerr := sp.Rollback(ctx); rerr != nil {
			err = errors.Join(err, rerr)
		}
	}
	if err != nil {
		slog.Error("late stock movement not marked for a stock recount", "ref", ref, "err", err)
	}
}

// MarkLateSales marks the sale movements of one order that a completed count already weighed the
// shelf after: the newest completed count of each item. The caller holds the order's stock rows and
// must not let an error here fail the sale (run it in TryMark).
func MarkLateSales(ctx context.Context, tx pgx.Tx, orderID string) error {
	_, err := tx.Exec(ctx, markLateSalesSQL, orderID)
	return err
}

// A sale, return or held receipt this count did not weigh: it happened before the line was counted and was
// stored after it (by counted_seq, or by time when that is not known), or, for a line compared with
// the stock at the start, happened before the start and was stored after it. An older open mark
// moves to this count.
var settleLateSalesSQL = `
INSERT INTO stock_count_late_sales (movement_id, outlet_id, stock_count_id, product_id, variant_size, order_id, order_number, qty, sold_at, arrived_at)
SELECT m.id, c.outlet_id, c.id, m.product_id, m.variant_size, m.ref_id, m.ref_number, abs(m.qty), h.at, m.recorded_at
  FROM stock_counts c
  JOIN stock_count_items i ON i.stock_count_id = c.id AND i.actual_qty IS NOT NULL
  JOIN stock_movements m ON m.location_type = 'outlet' AND m.location_id = c.outlet_id
       AND m.product_id = i.product_id AND m.variant_size = i.variant_size
  LEFT JOIN LATERAL (` + fmt.Sprintf(countedInAt, "m.ref_id") + `
       WHERE m.kind = 'transfer_in' AND m.ref_type = 'transfer' AND m.qty > 0) q ON true
 CROSS JOIN LATERAL (SELECT CASE WHEN (m.kind = 'sale' AND m.qty < 0) OR (m.kind IN ('refund','void') AND m.qty > 0)
       THEN m.sold_at ELSE q.at END AS at) h
 WHERE c.id = $1 AND h.at IS NOT NULL
   AND m.recorded_at > c.started_at - interval '10 minutes'
   AND ( ( h.at < COALESCE(i.counted_at, now())
           AND CASE WHEN i.counted_seq IS NOT NULL THEN m.seq > i.counted_seq
                    WHEN i.baseline_qty IS NOT NULL THEN m.recorded_at > i.counted_at
                    ELSE m.recorded_at > c.started_at END )
      OR ( i.baseline_qty IS NULL AND m.recorded_at > c.started_at AND h.at < c.started_at ) )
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

const (
	maxCloseLateSales = 200
	maxLateSaleNote   = 500
	recountPrefix     = "Hitung ulang: "
)

// ErrNothingToRecount: the count has no open late sale on a variant that still exists.
var ErrNothingToRecount = apperr.New(apperr.Conflict, "Tidak ada baris yang perlu dihitung ulang.")

// RecountLateSales starts a regular count of just the lines of a completed outlet count that have
// an open late sale. It starts at once and then follows the normal path, approval included.
func (r *Repo) RecountLateSales(ctx context.Context, countID, outletID, actor string) (string, error) {
	var id string
	err := r.inTx(ctx, func(t pgx.Tx) error {
		c, e := readCountRow(ctx, t, countID, outletID, false, "")
		if e != nil {
			return e
		}
		if c.status != "completed" {
			return fmt.Errorf("%w (status: %s)", ErrCountState, c.status)
		}
		items, e := openLateSaleLines(ctx, t, countID)
		if e != nil {
			return e
		}
		if len(items) == 0 {
			return ErrNothingToRecount
		}
		zone, e := outletStockIOZone(ctx, t, outletID)
		if e != nil {
			return e
		}
		var name string
		if e := t.QueryRow(ctx, `SELECT name FROM stock_counts WHERE id=$1`, countID).Scan(&name); e != nil {
			return e
		}
		if e := t.QueryRow(ctx, `
			INSERT INTO stock_counts (name, status, outlet_id, planned_date, created_by, type, started_at)
			VALUES ($1,'in_progress',$2,$3,$4,$5,now()) RETURNING id`,
			recountPrefix+strings.TrimPrefix(name, recountPrefix), outletID, stockIOToday(zone, time.Now()),
			nullUUID(actor), countTypeRegular).Scan(&id); e != nil {
			return runningCountConflict(e)
		}
		return insertStockItems(ctx, t, id, c.loc, items)
	})
	return id, err
}

func openLateSaleLines(ctx context.Context, t pgx.Tx, countID string) ([]StockCountItem, error) {
	rows, err := t.Query(ctx, `
		SELECT DISTINCT p.id::text, p.name, v.size, v.sku
		  FROM stock_count_late_sales l
		  JOIN products p ON p.id = l.product_id
		  JOIN product_variants v ON v.product_id = l.product_id AND v.size = l.variant_size
		 WHERE l.stock_count_id = $1 AND l.resolved_at IS NULL
		 ORDER BY 1, 3`, countID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []StockCountItem
	for rows.Next() {
		var i StockCountItem
		if err := rows.Scan(&i.ProductID, &i.ProductName, &i.VariantSize, &i.SKU); err != nil {
			return nil, err
		}
		items = append(items, i)
	}
	return items, rows.Err()
}

// CloseLateSales closes the listed open marks of one count with a reason, without counting again.
// A mark that is not listed, already resolved or of another count is left as it is.
func (r *Repo) CloseLateSales(ctx context.Context, countID, outletID, actor string, movementIDs []string, note string) error {
	note = strings.TrimSpace(note)
	switch {
	case note == "":
		return fmt.Errorf("Alasan wajib diisi.")
	case utf8.RuneCountInString(note) > maxLateSaleNote:
		return fmt.Errorf("Alasan maksimal %d karakter.", maxLateSaleNote)
	case len(movementIDs) == 0 || len(movementIDs) > maxCloseLateSales:
		return fmt.Errorf("Pilih 1 sampai %d baris.", maxCloseLateSales)
	}
	for _, id := range movementIDs {
		if _, err := uuid.Parse(id); err != nil {
			return fmt.Errorf("movementIds tidak valid")
		}
	}
	// A completion may be moving or resolving the same marks.
	return retryBusy(ctx, func() error {
		return r.inTx(ctx, func(t pgx.Tx) error {
			if _, e := readCountRow(ctx, t, countID, outletID, false, ""); e != nil {
				return e
			}
			_, e := t.Exec(ctx, `UPDATE stock_count_late_sales
				SET resolved_at=now(), resolution='closed', resolved_by=$3, note=$4
				WHERE stock_count_id=$1 AND movement_id = ANY($2::uuid[]) AND resolved_at IS NULL`,
				countID, movementIDs, nullUUID(actor), note)
			return e
		})
	})
}
