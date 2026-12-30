package service

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// PriceMarkListDiffers marks a sale with a line sold at a price other than the price list
// (orders.price_warning_reason). A mark never refuses a sale and never changes its lines or total.
const PriceMarkListDiffers = "list_price_differs"

// markListPrices compares each normal line, as captured, with the price list (the outlet price,
// else the product price) in whole rupiah. A differing line gets listPrice; the returned reason
// is for the order. It runs on the lines as the sale sent them, before the bundle step can remove
// bundle fields. Gift lines, bundle pieces and void replacements are not compared, nor is a
// variant that no longer exists (the stock exception covers it).
func markListPrices(ctx context.Context, tx pgx.Tx, in *CreateOrderInput) (string, error) {
	if in.ReplacesOrderID != "" {
		return "", nil
	}
	var idx []int
	var pids, sizes []string
	var prices []float64
	for i, it := range in.Items {
		if it.IsReward || it.BundleGroup != 0 || it.BundleRole != "" || it.BundlePrice != 0 || it.BundleBasisPrice != 0 {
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
	rows, err := tx.Query(ctx, `
		SELECT u.n::int, (array_agg(COALESCE(op.price, v.price) ORDER BY v.id))[1]::float8,
		       bool_or(round(COALESCE(op.price, v.price)) = round(u.price::numeric))
		  FROM unnest($2::uuid[], $3::text[], $4::float8[]) WITH ORDINALITY AS u(pid, size, price, n)
		  JOIN product_variants v ON v.product_id = u.pid AND v.size = u.size
		  LEFT JOIN outlet_variant_price op
		    ON op.outlet_id = $1 AND op.product_id = v.product_id AND op.variant_size = v.size
		 GROUP BY u.n`,
		in.OutletID, pids, sizes, prices)
	if err != nil {
		return "", fmt.Errorf("compare list prices: %w", err)
	}
	defer rows.Close()
	reason := ""
	for rows.Next() {
		var n int
		var list float64
		var same bool
		if err := rows.Scan(&n, &list, &same); err != nil {
			return "", fmt.Errorf("compare list prices: %w", err)
		}
		if !same {
			in.Items[idx[n-1]].listPrice = &list
			reason = PriceMarkListDiffers
		}
	}
	if err := rows.Err(); err != nil {
		return "", fmt.Errorf("compare list prices: %w", err)
	}
	return reason, nil
}
