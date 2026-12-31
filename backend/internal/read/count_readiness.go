package read

import (
	"context"
	"fmt"
	"time"

	"github.com/oapi-codegen/nullable"

	"github.com/mandalika/pos-backend/internal/api"
)

const (
	// readinessTabletWindow: a tablet without contact for longer is taken to be out of use.
	readinessTabletWindow = 30 * 24 * time.Hour
	// readinessQuietAfter is well above the 5 minutes between two writes of a tablet's last contact.
	readinessQuietAfter = 15 * time.Minute
)

// CountReadiness is what to check before counting an outlet: its tablets in use with their last
// contact and what it last said about unsent data, the sales, refunds, voids and receipts still waiting in
// the sync review and the transfer counts that wait for approval. Neither a recent contact nor that report proves that a
// tablet has sent everything.
func (r *Repo) CountReadiness(ctx context.Context, outletID string, now time.Time) (api.CountReadiness, error) {
	out := api.CountReadiness{Tablets: []api.CountReadinessTablet{}}
	devices, err := r.POSDevices(ctx, Scope{OutletID: outletID})
	if err != nil {
		return out, fmt.Errorf("count readiness tablets: %w", err)
	}
	for _, d := range devices {
		if d.LastSeenAt == nil || now.Sub(*d.LastSeenAt) > readinessTabletWindow {
			continue
		}
		t := api.CountReadinessTablet{
			Code: d.Code, LastSeenAt: *d.LastSeenAt, Quiet: now.Sub(*d.LastSeenAt) > readinessQuietAfter}
		if count, _ := d.ReportedQueue(); count != nil {
			t.QueueCount = nullable.NewNullableWithValue(*count)
		}
		out.Tablets = append(out.Tablets, t)
	}
	if err := r.Pool.QueryRow(ctx, `SELECT count(*) FROM sync_review_items
		WHERE resolved_at IS NULL AND op_type IN ('order','refund','void','transfer_receive') AND COALESCE(captured_outlet_id, outlet_id)=$1::uuid`,
		outletID).Scan(&out.WaitingReviewSales); err != nil {
		return out, fmt.Errorf("count readiness review: %w", err)
	}
	return out, r.waitingReceipts(ctx, &out, "dest_outlet_id", outletID)
}

// WarehouseCountReadiness is CountReadiness of a warehouse, which no tablet sells from.
func (r *Repo) WarehouseCountReadiness(ctx context.Context, warehouseID string) (api.CountReadiness, error) {
	out := api.CountReadiness{Tablets: []api.CountReadinessTablet{}}
	return out, r.waitingReceipts(ctx, &out, "dest_warehouse_id", warehouseID)
}

// waitingReceipts counts the transfers to one place whose count waits for approval. dest is the
// destination column, never a caller's text.
func (r *Repo) waitingReceipts(ctx context.Context, out *api.CountReadiness, dest, id string) error {
	var n int
	if err := r.Pool.QueryRow(ctx, `SELECT count(*) FROM transfer_receive_requests rr
		JOIN transfers t ON t.id=rr.transfer_id
		WHERE rr.status='pending_approval' AND t.status='in_transit' AND t.`+dest+`=$1::uuid`, id).Scan(&n); err != nil {
		return fmt.Errorf("count readiness receipts: %w", err)
	}
	out.WaitingReceipts = &n
	return nil
}
