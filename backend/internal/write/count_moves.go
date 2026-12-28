package write

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/ledger"
)

// Moved lines: a line whose stock moved after the count started cannot be saved as counted until
// someone says when the shelf was counted: after the movement (compare with stock now) or before it
// (compare with the stock at the start). Only clients that send movementSeen are asked.

const (
	countedBeforeMovement = "before_movement"
	countedAfterMovement  = "after_movement"
	movedSkip             = "skip" // scanner files only: leave the moved lines to be counted again
)

// lineMove is what the ledger recorded for one line since the count started.
type lineMove struct {
	seq    int64 // last movement
	net    int
	lastAt time.Time // of a sale: when it was sold
}

// countLineMoves reads the lines of a count whose stock moved since it started, by
// (product, size). items limits the read to those lines; nil reads them all.
func countLineMoves(ctx context.Context, q pgx.Tx, countID string, loc countLoc, items []StockCountItem) (map[[2]string]lineMove, error) {
	_, _, lid := loc.stock()
	locType := ledger.LocOutlet
	if loc.isWarehouse() {
		locType = ledger.LocWarehouse
	}
	var pids, sizes []string
	for _, i := range items {
		pids, sizes = append(pids, i.ProductID), append(sizes, i.VariantSize)
	}
	rows, err := q.Query(ctx, `
		SELECT m.product_id::text, m.variant_size, max(m.seq), sum(m.qty), max(COALESCE(m.sold_at, m.recorded_at))
		  FROM stock_movements m, stock_counts sc
		 WHERE sc.id=$1 AND m.location_type=$2 AND m.location_id=$3::uuid
		   AND sc.started_at IS NOT NULL AND m.recorded_at > sc.started_at
		   AND ($4::uuid[] IS NULL OR (m.product_id, m.variant_size) IN (SELECT * FROM unnest($4::uuid[], $5::text[])))
		 GROUP BY m.product_id, m.variant_size`, countID, string(locType), lid, pids, sizes)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	moves := map[[2]string]lineMove{}
	for rows.Next() {
		var k [2]string
		var m lineMove
		if err := rows.Scan(&k[0], &k[1], &m.seq, &m.net, &m.lastAt); err != nil {
			return nil, err
		}
		moves[k] = m
	}
	return moves, rows.Err()
}

func moveKey(i StockCountItem) [2]string {
	return [2]string{strings.ToLower(i.ProductID), i.VariantSize}
}

// CountLineMoved is one line that needs an answer before it can be saved.
type CountLineMoved struct {
	ProductID   string    `json:"productId"`
	VariantSize string    `json:"variantSize"`
	MovedQty    int       `json:"movedQty"`
	LastMovedAt time.Time `json:"lastMovedAt"`
	MovementSeq int64     `json:"movementSeq"`
}

// CountLineMovedError refuses a whole save: nothing of it is stored.
type CountLineMovedError struct{ Lines []CountLineMoved }

func (e *CountLineMovedError) Error() string {
	return fmt.Sprintf("stock count: %d moved line(s) need an answer", len(e.Lines))
}

func movedLine(i StockCountItem, m lineMove) CountLineMoved {
	return CountLineMoved{ProductID: i.ProductID, VariantSize: i.VariantSize, MovedQty: m.net, LastMovedAt: m.lastAt, MovementSeq: m.seq}
}

func validateCountedWhen(i StockCountItem) error {
	switch i.CountedWhen {
	case "":
		return nil
	case countedBeforeMovement, countedAfterMovement:
		if i.MovementSeen != nil {
			return nil
		}
		return fmt.Errorf("countedWhen membutuhkan movementSeen")
	}
	return fmt.Errorf("countedWhen %q tidak dikenal", i.CountedWhen)
}

// saveTypedLines is the line save of a PUT. A line with movementSeen whose number changes is
// refused when its stock moved and the request carries no answer, or an answer given for an older
// movement. The movements are read again after the save: a sale committed in between, which the
// question did not cover, refuses the save too (the count row is locked, the stock is not).
func saveTypedLines(ctx context.Context, t pgx.Tx, id string, loc countLoc, items []StockCountItem, actor string) error {
	asked, err := changedAskedLines(ctx, t, id, items)
	if err != nil || len(asked) == 0 {
		if err != nil {
			return err
		}
		return saveCountLines(ctx, t, id, loc, items, true, actor)
	}
	moves, err := countLineMoves(ctx, t, id, loc, asked)
	if err != nil {
		return err
	}
	answered := append([]StockCountItem(nil), items...)
	var refused []CountLineMoved
	for n, i := range answered {
		m, moved := moves[moveKey(i)]
		if !moved || !isAskedLine(asked, i) {
			continue
		}
		if i.CountedWhen == "" || *i.MovementSeen != m.seq {
			refused = append(refused, movedLine(i, m))
			continue
		}
		answered[n].answer = i.CountedWhen
	}
	if len(refused) > 0 {
		return &CountLineMovedError{Lines: refused}
	}
	if err := saveCountLines(ctx, t, id, loc, answered, true, actor); err != nil {
		return err
	}
	after, err := countLineMoves(ctx, t, id, loc, asked)
	if err != nil {
		return err
	}
	for _, i := range asked {
		if m := after[moveKey(i)]; m.seq != moves[moveKey(i)].seq {
			refused = append(refused, movedLine(i, m))
		}
	}
	if len(refused) > 0 {
		return &CountLineMovedError{Lines: refused}
	}
	return nil
}

// changedAskedLines are the items that ask for the check: movementSeen sent and a number that
// differs from the stored one. A cleared or unchanged line keeps today's behaviour.
func changedAskedLines(ctx context.Context, t pgx.Tx, id string, items []StockCountItem) ([]StockCountItem, error) {
	var asked []StockCountItem
	for _, i := range items {
		if i.MovementSeen != nil && i.ActualQty != nil {
			asked = append(asked, i)
		}
	}
	if len(asked) == 0 {
		return nil, nil
	}
	rows, err := t.Query(ctx,
		`SELECT product_id::text, variant_size, actual_qty FROM stock_count_items WHERE stock_count_id=$1`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	stored := map[[2]string]*int{}
	for rows.Next() {
		var k [2]string
		var actual *int
		if err := rows.Scan(&k[0], &k[1], &actual); err != nil {
			return nil, err
		}
		stored[k] = actual
	}
	changed := asked[:0]
	for _, i := range asked {
		if have := stored[moveKey(i)]; have == nil || *have != *i.ActualQty {
			changed = append(changed, i)
		}
	}
	return changed, rows.Err()
}

func isAskedLine(asked []StockCountItem, i StockCountItem) bool {
	for _, a := range asked {
		if moveKey(a) == moveKey(i) {
			return true
		}
	}
	return false
}
