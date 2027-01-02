package read

import "context"

// OpenSaleMarkCount is the number of sales in scope whose price or gift mark still waits for its check: the total
// of the list filtered by "open", served by idx_orders_marks_open.
func (r *Repo) OpenSaleMarkCount(ctx context.Context, sc Scope) (int, error) {
	where, args := buildOrderWhere(OrderFilter{Scope: sc, Mark: "open"})
	var n int
	err := r.Pool.QueryRow(ctx, "SELECT count(*) FROM orders o "+where, args...).Scan(&n)
	return n, err
}
