package write

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/csvimport"
)

// planStockCountImport loads the count's lines, the catalog variants and the lines whose stock
// moved since the count started, then plans the scanner file against them. The count must be
// in_progress. On commit the count row is locked first (like every other save of its lines),
// so what is planned is what is applied; the read-only preview reads without the lock.
func planStockCountImport(ctx context.Context, q pgx.Tx, req ImportRequest, t *csvimport.Table, commit bool) (*importPlan, error) {
	lock := ""
	if commit {
		lock = "FOR UPDATE"
	}
	c, err := readCountRow(ctx, q, req.TargetID, req.OutletID, req.WarehouseCounts, lock)
	if err != nil {
		return nil, err
	}
	if c.status != "in_progress" {
		return nil, fmt.Errorf("%w (status: %s)", ErrCountState, c.status)
	}
	cat, err := loadCountCatalog(ctx, q, req.TargetID, c.loc)
	if err != nil {
		return nil, err
	}
	plan := csvimport.PlanStockCount(t, cat)
	rep := plan.Report
	rep.MovedChoice = req.MovedChoice
	for _, s := range plan.Saves {
		if s.Moved && req.MovedChoice == movedSkip {
			rep.SkippedLines++
		}
	}
	return &importPlan{count: &rep, apply: func(ctx context.Context, tx pgx.Tx) error {
		return applyStockCountSaves(ctx, tx, req, c.loc, plan.Saves)
	}}, nil
}

func loadCountCatalog(ctx context.Context, q pgx.Tx, countID string, loc countLoc) (csvimport.StockCountCatalog, error) {
	var cat csvimport.StockCountCatalog
	bases, err := readLineBases(ctx, q, countID)
	if err != nil {
		return cat, err
	}

	rows, err := q.Query(ctx, `
		SELECT product_id::text, variant_size, product_name, sku, frozen_qty, actual_qty, baseline_qty IS NOT NULL
		  FROM stock_count_items WHERE stock_count_id=$1 ORDER BY product_name, variant_size`, countID)
	if err != nil {
		return cat, err
	}
	for rows.Next() {
		var l csvimport.StockCountLine
		if err = rows.Scan(&l.ProductID, &l.VariantSize, &l.ProductName, &l.SKU, &l.Frozen, &l.Actual, &l.HasBaseline); err != nil {
			rows.Close()
			return cat, err
		}
		cat.Lines = append(cat.Lines, l)
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return cat, err
	}

	items := make([]StockCountItem, len(cat.Lines))
	for n, l := range cat.Lines {
		items[n] = StockCountItem{ProductID: l.ProductID, VariantSize: l.VariantSize}
		items[n].since = bases[moveKey(items[n])].since()
	}
	// Scans the location's movements since the count started (S1 adds a (location, recorded_at, seq)
	// index that serves this after the merge; none here).
	moves, err := countLineMoves(ctx, q, countID, loc, items)
	if err != nil {
		return cat, err
	}
	for n := range cat.Lines {
		l := &cat.Lines[n]
		var m lineMove
		m, l.Moved = moves[moveKey(items[n])]
		l.MovedSeq, l.MovedQty, l.MovementCount, l.FirstMovedAt, l.LastMovedAt = m.seq, m.net, m.count, m.firstAt, m.lastAt
	}

	rows, err = q.Query(ctx, `SELECT product_id::text, size, sku, barcode FROM product_variants`)
	if err != nil {
		return cat, err
	}
	defer rows.Close()
	for rows.Next() {
		var v csvimport.StockCountVariant
		if err = rows.Scan(&v.ProductID, &v.Size, &v.SKU, &v.Barcode); err != nil {
			return cat, err
		}
		cat.Variants = append(cat.Variants, v)
	}
	return cat, rows.Err()
}

// applyStockCountSaves stores the counted quantities only: no stock change. MovedChoice answers
// the moved-line question for the lines whose stock moved (count_moves.go): skip leaves them out,
// after_movement captures their baseline, before_movement only records when they were counted, and
// lineBasis.basisFor says when a comparison already stored is kept or read again; a
// movement that lands between the plan and the save makes the preview stale. Otherwise no per-line
// baseline is kept: a CSV save that changes a line's value clears that line's manual baseline, so the
// delta stays against the count-start snapshot (the preview flags such lines, baseline_replaced). The upload is a line save, so
// saveCountLinesAs writes the importer's 'imported' event (data: importRunId, lines), so the history tells scanner
// imports from manual saves; touchedBy counts it, so the strict four-eyes rule still keeps them from approving.
func applyStockCountSaves(ctx context.Context, tx pgx.Tx, req ImportRequest, loc countLoc, saves []csvimport.StockCountSave) error {
	var bases map[[2]string]lineBasis
	var items, answered []StockCountItem
	seen := map[[2]string]int64{}
	for _, s := range saves {
		if s.Moved && req.MovedChoice == movedSkip {
			continue
		}
		qty := s.Qty
		item := StockCountItem{ProductID: s.ProductID, VariantSize: s.VariantSize, ActualQty: &qty}
		if s.Moved && req.MovedChoice != "" {
			if bases == nil {
				var err error
				if bases, err = readLineBases(ctx, tx, req.TargetID); err != nil {
					return err
				}
			}
			item.answer, item.since = req.MovedChoice, bases[moveKey(item)].since()
			answered, seen[moveKey(item)] = append(answered, item), s.MovedSeq
		}
		items = append(items, item)
	}
	if len(items) == 0 {
		return nil
	}
	data := map[string]any{"importRunId": req.RunID}
	if req.MovedChoice != "" {
		data["movedChoice"] = req.MovedChoice
	}
	if len(answered) > 0 {
		moves, err := countLineMoves(ctx, tx, req.TargetID, loc, answered)
		if err != nil {
			return err
		}
		for n, item := range items {
			if m, ok := moves[moveKey(item)]; ok && item.answer != "" {
				items[n].basis = bases[moveKey(item)].basisFor(item.answer, *item.ActualQty, m)
			}
		}
	}
	if err := saveCountLinesAs(ctx, tx, req.TargetID, loc, items, false, req.UserID, "imported", data); err != nil {
		return err
	}
	if len(answered) == 0 {
		return nil
	}
	after, err := countLineMoves(ctx, tx, req.TargetID, loc, answered)
	if err != nil {
		return err
	}
	for k, seq := range seen {
		if after[k].seq != seq {
			return errImportStale
		}
	}
	return nil
}

// ValidMovedChoice reports whether s is an accepted movedChoice of a scanner file ("" = none).
func ValidMovedChoice(s string) bool {
	return s == "" || s == countedBeforeMovement || s == countedAfterMovement || s == movedSkip
}
