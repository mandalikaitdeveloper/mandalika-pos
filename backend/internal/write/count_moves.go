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
// someone says when the shelf was counted: after the last movement (compare with stock now) or before
// the first (compare with the stock at the start). A shelf counted in between has no right answer and
// is counted again. A line already compared with the stock of a later moment is asked about the
// movements since then, and "before" keeps that comparison. Only clients that send movementSeen are
// asked.

const (
	countedBeforeMovement = "before_movement"
	countedAfterMovement  = "after_movement"
	movedSkip             = "skip" // scanner files only: leave the moved lines to be counted again
)

// lineMove is what the ledger recorded for one line since the count started.
type lineMove struct {
	seq           int64     // last movement
	firstRecorded time.Time // when the first movement was stored
	// Of the movements the question is about: those after the line's stored comparison, else all.
	net, count      int
	firstAt, lastAt time.Time // when the stock moved at the outlet, not when the server stored it
}

// countLineMoves reads which of the items moved since the count started, by (product, size).
func countLineMoves(ctx context.Context, q pgx.Tx, countID string, loc countLoc, items []StockCountItem) (map[[2]string]lineMove, error) {
	_, _, lid := loc.stock()
	locType := ledger.LocOutlet
	if loc.isWarehouse() {
		locType = ledger.LocWarehouse
	}
	var pids, sizes []string
	var since []int64
	for _, i := range items {
		pids, sizes, since = append(pids, i.ProductID), append(sizes, i.VariantSize), append(since, i.since)
	}
	// A delivery moved when its goods were first counted in, which can be long before it was booked.
	rows, err := q.Query(ctx, `
		SELECT product_id::text, variant_size, max(seq), min(first_recorded), sum(qty), count(*), min(at), max(at)
		  FROM (
		    SELECT m.product_id, m.variant_size, m.seq, m.qty, COALESCE(m.sold_at,
		             CASE WHEN m.kind = 'transfer_in' AND m.ref_type = 'transfer' AND m.qty > 0
		                  THEN (`+fmt.Sprintf(countedInAt, "m.ref_id")+`) END,
		             m.recorded_at) AS at, w.since,
		           max(m.seq) OVER line AS last_seq, min(m.recorded_at) OVER line AS first_recorded
		      FROM stock_movements m
		      JOIN stock_counts sc ON sc.id=$1 AND sc.started_at IS NOT NULL AND m.recorded_at > sc.started_at
		      JOIN (SELECT DISTINCT * FROM unnest($4::uuid[], $5::text[], $6::bigint[])) AS w(product_id, variant_size, since)
		        ON w.product_id = m.product_id AND w.variant_size = m.variant_size
		     WHERE m.location_type=$2 AND m.location_id=$3::uuid
		    WINDOW line AS (PARTITION BY m.product_id, m.variant_size)
		  ) x
		 WHERE seq > since OR last_seq <= since
		 GROUP BY product_id, variant_size`, countID, string(locType), lid, pids, sizes, since)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	moves := map[[2]string]lineMove{}
	for rows.Next() {
		var k [2]string
		var m lineMove
		if err := rows.Scan(&k[0], &k[1], &m.seq, &m.firstRecorded, &m.net, &m.count, &m.firstAt, &m.lastAt); err != nil {
			return nil, err
		}
		moves[k] = m
	}
	return moves, rows.Err()
}

// lineBasis is a stored line: its number and what that number is compared with.
type lineBasis struct {
	actual      *int
	hasBaseline bool
	seq         *int64     // counted_seq
	at          *time.Time // counted_at
}

func readLineBases(ctx context.Context, t pgx.Tx, id string) (map[[2]string]lineBasis, error) {
	rows, err := t.Query(ctx, `SELECT product_id::text, variant_size, actual_qty, baseline_qty IS NOT NULL, counted_seq, counted_at
		FROM stock_count_items WHERE stock_count_id=$1`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	bases := map[[2]string]lineBasis{}
	for rows.Next() {
		var k [2]string
		var b lineBasis
		if err := rows.Scan(&k[0], &k[1], &b.actual, &b.hasBaseline, &b.seq, &b.at); err != nil {
			return nil, err
		}
		bases[k] = b
	}
	return bases, rows.Err()
}

// since is the last movement the stored comparison already covers (0: the start of the count).
func (b lineBasis) since() int64 {
	if b.hasBaseline && b.seq != nil {
		return *b.seq
	}
	return 0
}

func (b lineBasis) changedBy(qty int) bool { return b.actual == nil || *b.actual != qty }

// answeredOtherwise reports that answer names another moment than the stored comparison does.
func (b lineBasis) answeredOtherwise(answer string, m lineMove) bool {
	switch {
	case b.actual == nil || answer == "":
		return false
	case b.hasBaseline: // stored as counted after the movements it covers
		return answer == countedBeforeMovement && b.seq != nil && m.seq <= *b.seq
	case b.seq != nil: // stored as counted before them
		return answer == countedAfterMovement
	}
	// Saved without an answer: that names a moment only if the line had not moved yet.
	return b.at == nil || !b.at.Before(m.firstRecorded)
}

// basisFor is what saving qty with answer does to the stored comparison: true keeps it, false reads
// it again, nil does as a save without an answer does (kept when the number is the same).
func (b lineBasis) basisFor(answer string, qty int, m lineMove) *bool {
	keep, again := true, false
	switch {
	case answer == countedBeforeMovement && b.hasBaseline && b.changedBy(qty) && (b.seq == nil || m.seq > *b.seq):
		return &keep // the movement came after the stored comparison: only the number is corrected
	case b.answeredOtherwise(answer, m):
		return &again
	}
	return nil
}

func moveKey(i StockCountItem) [2]string {
	return [2]string{strings.ToLower(i.ProductID), i.VariantSize}
}

// CountLineMoved is one line that needs an answer before it can be saved.
type CountLineMoved struct {
	ProductID     string    `json:"productId"`
	VariantSize   string    `json:"variantSize"`
	MovedQty      int       `json:"movedQty"`
	FirstMovedAt  time.Time `json:"firstMovedAt"`
	LastMovedAt   time.Time `json:"lastMovedAt"`
	MovementCount int       `json:"movementCount"`
	MovementSeq   int64     `json:"movementSeq"`
}

// CountLineMovedError refuses a whole save: nothing of it is stored.
type CountLineMovedError struct{ Lines []CountLineMoved }

func (e *CountLineMovedError) Error() string {
	return fmt.Sprintf("stock count: %d moved line(s) need an answer", len(e.Lines))
}

func movedLine(i StockCountItem, m lineMove) CountLineMoved {
	return CountLineMoved{ProductID: i.ProductID, VariantSize: i.VariantSize, MovedQty: m.net,
		FirstMovedAt: m.firstAt, LastMovedAt: m.lastAt, MovementCount: m.count, MovementSeq: m.seq}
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

// saveTypedLines is the line save of a PUT. A line with movementSeen whose number changes, or whose
// answer differs from the stored comparison, is refused when its stock moved and the request carries no
// answer, or an answer given for an older movement. The movements are read again after the save: a sale
// committed in between, which the question did not cover, refuses the save too (the count row is locked,
// the stock is not).
func saveTypedLines(ctx context.Context, t pgx.Tx, id string, loc countLoc, items []StockCountItem, actor string) error {
	var candidates []StockCountItem
	var bases map[[2]string]lineBasis
	for _, i := range items {
		if i.MovementSeen == nil || i.ActualQty == nil {
			continue
		}
		if bases == nil {
			var err error
			if bases, err = readLineBases(ctx, t, id); err != nil {
				return err
			}
		}
		// A cleared or unchanged line without an answer keeps today's behaviour.
		if b := bases[moveKey(i)]; b.changedBy(*i.ActualQty) || i.CountedWhen != "" {
			i.since = b.since()
			candidates = append(candidates, i)
		}
	}
	if len(candidates) == 0 {
		return saveCountLines(ctx, t, id, loc, items, true, actor)
	}
	moves, err := countLineMoves(ctx, t, id, loc, candidates)
	if err != nil {
		return err
	}
	var asked []StockCountItem
	for _, i := range candidates {
		b := bases[moveKey(i)]
		if m, moved := moves[moveKey(i)]; b.changedBy(*i.ActualQty) || (moved && b.answeredOtherwise(i.CountedWhen, m)) {
			asked = append(asked, i)
		}
	}
	answered := append([]StockCountItem(nil), items...)
	var refused []CountLineMoved
	for n, i := range answered {
		m, moved := moves[moveKey(i)]
		if !moved || i.ActualQty == nil || !isAskedLine(asked, i) {
			continue
		}
		if i.CountedWhen == "" || *i.MovementSeen != m.seq {
			refused = append(refused, movedLine(i, m))
			continue
		}
		answered[n].answer, answered[n].basis = i.CountedWhen, bases[moveKey(i)].basisFor(i.CountedWhen, *i.ActualQty, m)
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

func isAskedLine(asked []StockCountItem, i StockCountItem) bool {
	for _, a := range asked {
		if moveKey(a) == moveKey(i) {
			return true
		}
	}
	return false
}
