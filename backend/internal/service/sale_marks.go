package service

import (
	"context"
	"fmt"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// The price marks of a sale (orders.price_warning_reason, comma-joined in this order). A mark never
// refuses a sale and never changes its lines or total.
const (
	PriceMarkListDiffers = "list_price_differs" // a line sold at a price other than the price list
	PriceMarkNotInList   = "not_in_price_list"  // a line whose product or size is not in the price list
)

// markListPrices compares each normal line, as captured, with the price list (the outlet price,
// else the product price) in whole rupiah. A differing line gets listPrice; the returned reason
// is for the order. It runs on the lines as the sale sent them, before the bundle step can remove
// bundle fields. Gift lines and bundle pieces are not compared, and neither is a gift the server
// rebuilt from a replaced sale. In a void replacement, a line with the product, size and
// whole-rupiah price of a normal line of the replaced sale is not compared again: it takes over that
// line's list price, if it had one. This covers only as many units as the replaced sale had at
// that price; a line that is covered only in part is compared.
func markListPrices(ctx context.Context, tx pgx.Tx, in *CreateOrderInput) (string, error) {
	var idx []int
	var pids, sizes []string
	var prices []float64
	for i, it := range in.Items {
		if it.IsReward || it.soldAsGift || it.BundleGroup != 0 || it.BundleRole != "" || it.BundlePrice != 0 || it.BundleBasisPrice != 0 {
			continue
		}
		// A malformed id is left out, so that this read cannot abort the sale's transaction.
		pid, err := uuid.Parse(it.ProductID)
		if err != nil {
			continue
		}
		idx = append(idx, i)
		pids, sizes, prices = append(pids, pid.String()), append(sizes, it.VariantSize), append(prices, it.Price)
	}
	if len(idx) == 0 {
		return "", nil
	}
	// A size may be stored twice for a product: any of its prices counts as the list price.
	// $5 is the replaced sale, NULL for any other sale.
	rows, err := tx.Query(ctx, `
		WITH replaced AS (
		  SELECT row_number() OVER () AS k, product_id, variant_size, round(price) AS price,
		         sum(quantity) AS units, max(list_price) AS list_price
		    FROM order_items
		   WHERE order_id = $5 AND bundle_group IS NULL AND reward_promotion_id IS NULL AND price > 0
		   GROUP BY product_id, variant_size, round(price))
		SELECT u.n::int, count(v.id) > 0,
		       max(r.k)::int, max(r.units)::int, max(r.list_price)::float8,
		       COALESCE(bool_or(round(COALESCE(op.price, v.price)) = round(u.price::numeric)), false),
		       (array_agg(COALESCE(op.price, v.price) ORDER BY v.id))[1]::float8
		  FROM unnest($2::uuid[], $3::text[], $4::float8[]) WITH ORDINALITY AS u(pid, size, price, n)
		  LEFT JOIN replaced r
		    ON r.product_id = u.pid AND r.variant_size = u.size AND r.price = round(u.price::numeric(14,2))
		  LEFT JOIN product_variants v ON v.product_id = u.pid AND v.size = u.size
		  LEFT JOIN outlet_variant_price op
		    ON op.outlet_id = $1 AND op.product_id = v.product_id AND op.variant_size = v.size
		 GROUP BY u.n
		 ORDER BY u.n`,
		in.OutletID, pids, sizes, prices, nullUUID(in.ReplacesOrderID))
	if err != nil {
		return "", fmt.Errorf("compare list prices: %w", err)
	}
	defer rows.Close()
	differs, missing := false, false
	used := map[int]int{} // units of the replaced sale already taken over, per product, size and price
	for rows.Next() {
		var n int
		var known, same bool
		var key, units *int
		var takenList, list *float64
		if err := rows.Scan(&n, &known, &key, &units, &takenList, &same, &list); err != nil {
			return "", fmt.Errorf("compare list prices: %w", err)
		}
		if !known {
			missing = true // in a replacement too; a list price it takes over stays with it
		}
		qty := in.Items[idx[n-1]].Quantity
		if key != nil && used[*key]+qty <= *units {
			used[*key] += qty
			list = takenList
		} else if same {
			continue
		}
		if list != nil {
			in.Items[idx[n-1]].listPrice = list
			differs = true
		}
	}
	if err := rows.Err(); err != nil {
		return "", fmt.Errorf("compare list prices: %w", err)
	}
	var reasons []string
	if differs {
		reasons = append(reasons, PriceMarkListDiffers)
	}
	if missing {
		reasons = append(reasons, PriceMarkNotInList)
	}
	return strings.Join(reasons, ","), nil
}
