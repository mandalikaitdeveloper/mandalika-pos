package service

import (
	"context"
	"fmt"
	"math"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
)

// endedPrice is a price that ended (price_history): the general price of a variant, or with variantID
// "" the outlet's own price. price nil says that the outlet had none of its own.
type endedPrice struct {
	variantID string
	price     *float64
	until     time.Time
}

// namedPrice is the general price of a variant today.
type namedPrice struct {
	variantID string
	price     float64
}

// itemPrices is what one product and size has cost at one outlet.
type itemPrices struct {
	general []namedPrice // now, in variant id order; empty = not in the list today
	own     *float64     // the outlet's price now
	ended   []endedPrice // oldest first
}

// at is the prices of the item at t, nil = today's: the outlet's own price if it had one, else the
// general prices, first of the variants that are gone today (oldest end first), then of today's in id
// order. Empty when no variant had the size then, or none had a valid price. A price of Rp0 that has
// ended was never a valid one (an item starts at Rp0 before its price is set); today's Rp0 stays. A
// general Rp0 has ended for an outlet that has got its own price since.
func (p itemPrices) at(t *time.Time) []float64 {
	general := map[string]*float64{} // the variants of that time; nil = without a valid price
	for _, v := range p.general {
		general[v.variantID] = &v.price
	}
	own, ownEnded := p.own, false
	// A variant that was removed and added again: the removed one had the price of then.
	var gone []string
	if t != nil {
		found := map[string]bool{} // per variant, "" = the outlet
		for _, e := range p.ended {
			// Oldest first: the first price that ended after t is the one of t.
			if found[e.variantID] || !e.until.After(*t) {
				continue
			}
			found[e.variantID] = true
			if _, today := general[e.variantID]; e.variantID != "" && !today {
				gone = append(gone, e.variantID)
			}
			switch {
			case e.variantID == "":
				own, ownEnded = e.price, true
			case e.price != nil && *e.price > 0:
				general[e.variantID] = e.price
			default:
				general[e.variantID] = nil
			}
		}
	}
	// An outlet's price counts only for a size that a variant had.
	if len(general) == 0 {
		return nil
	}
	if own != nil {
		if ownEnded && *own <= 0 {
			return nil
		}
		return []float64{*own}
	}
	for _, v := range p.general { // in id order
		gone = append(gone, v.variantID)
	}
	var out []float64
	for _, id := range gone {
		// ownEnded without an own price: the outlet got its own after t.
		if price := general[id]; price != nil && (!ownEnded || *price > 0) {
			out = append(out, *price)
		}
	}
	return out
}

// holdsPrice reports whether one of the prices is the sold one, in whole rupiah.
func holdsPrice(prices []float64, sold float64) bool {
	return slices.ContainsFunc(prices, func(p float64) bool { return math.Round(p) == math.Round(sold) })
}

// validUntil is the end of the latest earlier price that is the sold one, nil when there is none. The
// earlier prices are those that had ended at t; without a time, all of them.
func (p itemPrices) validUntil(sold float64, t *time.Time) *time.Time {
	for i := len(p.ended) - 1; i >= 0; i-- {
		until := p.ended[i].until
		if t != nil && until.After(*t) {
			continue
		}
		before := until.Add(-time.Microsecond) // the precision of the database
		if holdsPrice(p.at(&before), sold) {
			return &until
		}
	}
	return nil
}

// loadItemPrices reads today's and the ended prices of the items at one outlet. The keys are the refs,
// whose product ids are written as the database writes them.
func loadItemPrices(ctx context.Context, tx pgx.Tx, outletID string, refs []variantRef) (map[variantRef]itemPrices, error) {
	out := map[variantRef]itemPrices{}
	var pids, sizes []string
	for _, ref := range refs {
		if _, seen := out[ref]; seen {
			continue
		}
		out[ref] = itemPrices{}
		pids, sizes = append(pids, ref.productID), append(sizes, ref.size)
	}
	if len(pids) == 0 {
		return out, nil
	}
	// Today's prices first: a price that changes between the two reads is then in one of them.
	rows, err := tx.Query(ctx, `
		SELECT u.pid::text, u.size, v.id::text, v.price::float8, op.price::float8
		  FROM unnest($2::uuid[], $3::text[]) AS u(pid, size)
		  LEFT JOIN product_variants v ON v.product_id = u.pid AND v.size = u.size
		  LEFT JOIN outlet_variant_price op
		    ON op.outlet_id = $1 AND op.product_id = u.pid AND op.variant_size = u.size
		 ORDER BY v.id`, outletID, pids, sizes)
	if err != nil {
		return nil, fmt.Errorf("load item prices: %w", err)
	}
	var ref variantRef
	var id *string
	var price, own *float64
	if _, err := pgx.ForEachRow(rows, []any{&ref.productID, &ref.size, &id, &price, &own}, func() error {
		item := out[ref]
		item.own = own
		if id != nil {
			item.general = append(item.general, namedPrice{variantID: *id, price: *price})
		}
		out[ref] = item
		return nil
	}); err != nil {
		return nil, fmt.Errorf("load item prices: %w", err)
	}
	rows, err = tx.Query(ctx, `
		SELECT u.pid::text, u.size, COALESCE(h.variant_id::text, ''), h.price::float8, h.valid_until
		  FROM price_history h
		  JOIN unnest($2::uuid[], $3::text[]) AS u(pid, size) ON h.product_id = u.pid AND h.variant_size = u.size
		 WHERE h.outlet_id IS NULL OR h.outlet_id = $1
		 ORDER BY h.valid_until, h.id`, outletID, pids, sizes)
	if err != nil {
		return nil, fmt.Errorf("load price history: %w", err)
	}
	var ended endedPrice
	if _, err := pgx.ForEachRow(rows, []any{&ref.productID, &ref.size, &ended.variantID, &ended.price, &ended.until}, func() error {
		item := out[ref]
		item.ended = append(item.ended, ended)
		out[ref] = item
		return nil
	}); err != nil {
		return nil, fmt.Errorf("load price history: %w", err)
	}
	return out, nil
}
