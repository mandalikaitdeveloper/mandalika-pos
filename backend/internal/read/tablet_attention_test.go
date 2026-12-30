package read

import (
	"testing"
	"time"
)

func TestTabletAttention(t *testing.T) {
	now := time.Date(2026, 12, 30, 20, 0, 0, 0, time.UTC)
	ago := func(d time.Duration) *time.Time { at := now.Add(-d); return &at }
	// tablet reported its version at its last contact; no shift, no queue report.
	tablet := func(seen time.Duration) POSDeviceRow {
		return POSDeviceRow{OutletActive: true, LastSeenAt: ago(seen), VersionSeenAt: ago(seen)}
	}
	shift := func(d POSDeviceRow, opened time.Duration) POSDeviceRow { d.ShiftOpenedAt = ago(opened); return d }
	// queued adds a report of count items made at the last contact, the oldest one waiting that long then.
	queued := func(d POSDeviceRow, count int, waited time.Duration) POSDeviceRow {
		d.QueueCount, d.QueueSeenAt = &count, d.LastSeenAt
		if count > 0 {
			at := d.LastSeenAt.Add(-waited)
			d.QueueOldestAt = &at
		}
		return d
	}
	neverReported := shift(tablet(4*time.Hour), 8*time.Hour)
	neverReported.VersionSeenAt = nil
	staleReport := queued(tablet(0), 2, 2*time.Hour)
	staleReport.QueueSeenAt = ago(16 * time.Minute)
	freshEnough := queued(tablet(0), 2, 2*time.Hour)
	freshEnough.QueueSeenAt = ago(15 * time.Minute)
	closedOutlet := shift(tablet(4*time.Hour), 8*time.Hour)
	closedOutlet.OutletActive = false

	cases := []struct {
		name    string
		d       POSDeviceRow
		want    string
		counted bool
	}{
		{"silent for 2:59", shift(tablet(3*time.Hour-time.Minute), 8*time.Hour), "", false},
		{"silent for 3:00", shift(tablet(3*time.Hour), 8*time.Hour), AttentionSilent, true},
		{"no open shift", tablet(4 * time.Hour), "", false},
		{"spare tablet last seen yesterday", shift(tablet(24*time.Hour), 8*time.Hour), "", false},
		{"contact 4 minutes before the opening", shift(tablet(4*time.Hour), 4*time.Hour-4*time.Minute), AttentionSilent, true},
		{"contact 10 minutes before the opening", shift(tablet(4*time.Hour), 4*time.Hour-10*time.Minute), AttentionSilent, true},
		{"contact 11 minutes before the opening", shift(tablet(4*time.Hour), 4*time.Hour-11*time.Minute), "", false},
		{"never reported a version", neverReported, "", false},
		{"silent for 10 days with the shift open", shift(tablet(240*time.Hour), 250*time.Hour), AttentionSilent, true},
		{"silent for 29 days", shift(tablet(29*24*time.Hour), 31*24*time.Hour), AttentionSilent, true},
		{"silent for 31 days", shift(tablet(31*24*time.Hour), 32*24*time.Hour), AttentionSilent, false},
		{"silent at an inactive outlet", closedOutlet, AttentionSilent, false},
		{"silent comes before queue", queued(shift(tablet(4*time.Hour), 8*time.Hour), 2, 2*time.Hour), AttentionSilent, true},
		{"queue 59 minutes old at the report", queued(tablet(0), 2, 59*time.Minute), "", false},
		{"queue 60 minutes old at the report", queued(tablet(0), 2, time.Hour), AttentionQueue, true},
		{"fresh queue at closing, looked at 8 hours later", queued(tablet(8*time.Hour), 1, time.Minute), "", false},
		{"empty queue", queued(tablet(0), 0, 0), "", false},
		{"report 16 minutes older than the contact", staleReport, "", false},
		{"report 15 minutes older than the contact", freshEnough, AttentionQueue, true},
	}
	for _, c := range cases {
		if got := c.d.Attention(now); got != c.want {
			t.Errorf("%s: attention = %q, want %q", c.name, got, c.want)
		}
		if got := c.d.AttentionCounted(now); got != c.counted {
			t.Errorf("%s: counted = %v, want %v", c.name, got, c.counted)
		}
	}
	if count, oldest := staleReport.ReportedQueue(); count != nil || oldest != nil {
		t.Errorf("a stale report = %v %v, want not known", count, oldest)
	}
	if count, oldest := freshEnough.ReportedQueue(); count == nil || *count != 2 || oldest == nil {
		t.Errorf("a current report = %v %v, want 2 and its time", count, oldest)
	}
}
