package read

import (
	"context"
	"fmt"
	"time"

	"github.com/mandalika/pos-backend/internal/api"
)

const (
	// readinessTabletWindow: a tablet without contact for longer is taken to be out of use.
	readinessTabletWindow = 30 * 24 * time.Hour
	// readinessQuietAfter is well above the 5 minutes between two writes of a tablet's last contact.
	readinessQuietAfter = 15 * time.Minute
)

// CountReadiness is what to check before counting an outlet: its tablets in use with their last
// contact, and the sales still waiting in the sync review. A recent contact does not show that a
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
		out.Tablets = append(out.Tablets, api.CountReadinessTablet{
			Code: d.Code, LastSeenAt: *d.LastSeenAt, Quiet: now.Sub(*d.LastSeenAt) > readinessQuietAfter})
	}
	if err := r.Pool.QueryRow(ctx, `SELECT count(*) FROM sync_review_items
		WHERE resolved_at IS NULL AND op_type='order' AND COALESCE(captured_outlet_id, outlet_id)=$1::uuid`,
		outletID).Scan(&out.WaitingReviewSales); err != nil {
		return out, fmt.Errorf("count readiness review: %w", err)
	}
	return out, nil
}
