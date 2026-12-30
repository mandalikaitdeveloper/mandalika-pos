package read

import (
	"time"

	"github.com/mandalika/pos-backend/internal/ota"
)

const (
	// TabletSilentAfter: without contact for this long while its outlet's shift is open, a tablet needs a look.
	TabletSilentAfter = 3 * time.Hour
	tabletSeenSlack   = 10 * time.Minute // contact is written every 5 minutes at most
	tabletReportStale = 15 * time.Minute // newer contact without a report: an older app version runs again
)

// Why someone should look at a tablet.
const (
	AttentionSilent = "silent"
	AttentionQueue  = "queue"
)

// ReportedQueue is the tablet's last word about unsent data; nil when it is not known (any more).
func (d POSDeviceRow) ReportedQueue() (count *int, oldestAt *time.Time) {
	if d.QueueCount == nil || d.QueueSeenAt == nil ||
		(d.LastSeenAt != nil && d.LastSeenAt.Sub(*d.QueueSeenAt) > tabletReportStale) {
		return nil, nil
	}
	return d.QueueCount, d.QueueOldestAt
}

// Attention says why someone should look at this tablet; "" = nothing to see. It is a hint, never proof.
// Silent: the outlet's shift is open, the tablet has reported a version before (placeholder rows never
// did), was in touch since the shift opened and has been quiet for TabletSilentAfter. Queue: its last
// report held data that had already waited ota.QueueOldAfter when the report was made.
func (d POSDeviceRow) Attention(now time.Time) string {
	if d.ShiftOpenedAt != nil && d.VersionSeenAt != nil && d.LastSeenAt != nil &&
		!d.LastSeenAt.Before(d.ShiftOpenedAt.Add(-tabletSeenSlack)) && now.Sub(*d.LastSeenAt) >= TabletSilentAfter {
		return AttentionSilent
	}
	count, oldestAt := d.ReportedQueue()
	if count != nil && *count > 0 && oldestAt != nil && d.QueueSeenAt.Sub(*oldestAt) >= ota.QueueOldAfter {
		return AttentionQueue
	}
	return ""
}

// AttentionCounted says whether the tablet belongs in the number of tablets to look at. A mark that
// nobody can clear stays on the tablet but leaves the number: an inactive outlet, or a tablet that is
// taken to be out of use.
func (d POSDeviceRow) AttentionCounted(now time.Time) bool {
	return d.Attention(now) != "" && d.OutletActive && d.LastSeenAt != nil && now.Sub(*d.LastSeenAt) < readinessTabletWindow
}
