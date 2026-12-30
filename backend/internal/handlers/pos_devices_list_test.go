package handlers

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/ota"
	"github.com/mandalika/pos-backend/internal/read"
)

var devNow = time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)

func devLatest() map[int]ota.Release {
	return map[int]ota.Release{
		13: {Version: "2.27.1", URL: "u13", NativeVersionCode: 13},
		14: {Version: "2.29.0", URL: "u14", NativeVersionCode: 14},
	}
}

// devRow builds an active tablet row reporting version/code, last seen two minutes ago with the
// version stamped at the same moment.
func devRow(n int, outlet, version string, code int) read.POSDeviceRow {
	seen := devNow.Add(-2 * time.Minute)
	r := read.POSDeviceRow{
		DeviceID: fmt.Sprintf("00000000-0000-4000-8000-%012d", n), OutletID: "00000000-0000-4000-8000-0000000000aa",
		OutletName: outlet, OutletActive: true, Code: fmt.Sprintf("C%d", n), RegisteredAt: devNow.Add(-90 * 24 * time.Hour),
		LastSeenAt: &seen, VersionSeenAt: &seen,
	}
	if version != "" {
		r.AppVersion = &version
	}
	if code != 0 {
		r.NativeVersionCode = &code
	}
	return r
}

func statuses(l api.PosDeviceList) (out []string) {
	for _, d := range l.Devices {
		out = append(out, d.Code+":"+string(d.Status))
	}
	return out
}

func TestBuildPOSDeviceList(t *testing.T) {
	t.Run("pilot_outlet_measured_against_the_pilot", func(t *testing.T) {
		const pilotID = "00000000-0000-4000-8000-0000000000bb"
		atPilot := devRow(1, "A", "2.29.0", 14)
		atPilot.OutletID = pilotID
		elsewhere := devRow(2, "B", "2.29.0", 14)
		pilot := map[int]ota.Release{14: {Version: "2.30.0", URL: "p14", NativeVersionCode: 14}, 15: {Version: "3.0.0", URL: "p15", NativeVersionCode: 15}}
		rows := []read.POSDeviceRow{atPilot, elsewhere}
		l := buildPOSDeviceList(rows, devLatest(), pilot, nil, pilotID, devNow)
		if got := fmt.Sprint(statuses(l)); got != "[C1:needs_apk C2:up_to_date]" {
			t.Errorf("statuses %s", got)
		}
		if r := l.Summary.Releases; len(r) != 1 || r[0].Version != "2.29.0" {
			t.Errorf("summary %+v, want the open release", r)
		}
	})

	t.Run("latest_is_pilot_only_while_it_is_not_open", func(t *testing.T) {
		const pilotID = "00000000-0000-4000-8000-0000000000bb"
		atPilot := devRow(1, "A", "2.29.0", 14)
		atPilot.OutletID = pilotID
		elsewhere := devRow(2, "B", "2.28.0", 14)
		open := devLatest()
		pilot := map[int]ota.Release{13: open[13], 14: {Version: "2.30.0", URL: "p14", NativeVersionCode: 14}}
		marked := func(l api.PosDeviceList) (out []string) {
			for _, d := range l.Devices {
				if d.LatestIsPilot != nil && *d.LatestIsPilot {
					out = append(out, d.Code)
				}
			}
			return out
		}
		rows := []read.POSDeviceRow{atPilot, elsewhere}
		if got := fmt.Sprint(marked(buildPOSDeviceList(rows, open, pilot, nil, pilotID, devNow))); got != "[C1]" {
			t.Errorf("pilot release: marked %s, want [C1]", got)
		}
		if got := marked(buildPOSDeviceList(rows, open, open, nil, pilotID, devNow)); got != nil {
			t.Errorf("opened release: marked %v, want none", got)
		}
		silent := devRow(1, "A", "", 14)
		silent.OutletID = pilotID
		if got := marked(buildPOSDeviceList([]read.POSDeviceRow{silent}, open, pilot, nil, pilotID, devNow)); got != nil {
			t.Errorf("a tablet that has not reported its version: marked %v, want none", got)
		}
	})

	t.Run("stale_version_unreported", func(t *testing.T) {
		for _, c := range []struct {
			gap  time.Duration
			want api.PosDeviceStatus
		}{{16 * time.Minute, api.Unreported}, {14 * time.Minute, api.UpToDate}} {
			r := devRow(1, "A", "2.29.0", 14)
			versionSeen := devNow.Add(-time.Hour)
			lastSeen := versionSeen.Add(c.gap)
			r.VersionSeenAt, r.LastSeenAt = &versionSeen, &lastSeen
			l := buildPOSDeviceList([]read.POSDeviceRow{r}, devLatest(), nil, nil, "", devNow)
			if got := l.Devices[0].Status; got != c.want {
				t.Fatalf("gap %v: status = %q, want %q", c.gap, got, c.want)
			}
			if v, err := l.Devices[0].AppVersion.Get(); c.gap > 15*time.Minute && (err != nil || v != "2.29.0") {
				t.Fatalf("stale row must still return the stored version, got %v %v", v, err)
			}
		}
	})

	t.Run("inactive_after_7_days", func(t *testing.T) {
		old := devNow.Add(-7*24*time.Hour - time.Second)
		edge := devNow.Add(-7 * 24 * time.Hour)
		a := devRow(1, "A", "2.29.0", 14)
		a.LastSeenAt, a.VersionSeenAt = &old, &old
		b := devRow(2, "A", "2.29.0", 14)
		b.LastSeenAt, b.VersionSeenAt = &edge, &edge
		c := devRow(3, "A", "2.29.0", 14) // never polled: registration is the fallback
		c.LastSeenAt, c.VersionSeenAt, c.RegisteredAt = nil, nil, old
		d := devRow(4, "A", "2.29.0", 14)
		d.LastSeenAt, d.VersionSeenAt, d.RegisteredAt = nil, nil, devNow.Add(-time.Hour)
		l := buildPOSDeviceList([]read.POSDeviceRow{a, b, c, d}, devLatest(), nil, nil, "", devNow)
		got := map[string]bool{}
		for _, dev := range l.Devices {
			got[dev.Code] = dev.Active
		}
		want := map[string]bool{"C1": false, "C2": true, "C3": false, "C4": true}
		for k, v := range want {
			if got[k] != v {
				t.Errorf("%s active = %v, want %v", k, got[k], v)
			}
		}
	})

	t.Run("summary_counts_active_only", func(t *testing.T) {
		old := devNow.Add(-8 * 24 * time.Hour)
		inactive := devRow(4, "A", "2.29.0", 14)
		inactive.LastSeenAt, inactive.VersionSeenAt = &old, &old
		rows := []read.POSDeviceRow{
			devRow(1, "A", "2.29.0", 14), devRow(2, "A", "2.28.0", 14), devRow(3, "A", "", 14), inactive,
		}
		s := buildPOSDeviceList(rows, devLatest(), nil, nil, "", devNow).Summary
		if s.ActiveCount != 3 || s.UpToDateCount != 1 {
			t.Fatalf("summary = %+v, want activeCount 3 upToDateCount 1", s)
		}
	})

	t.Run("summary_releases", func(t *testing.T) {
		latest := devLatest()
		latest[9] = ota.Release{Version: "2.1.0", URL: "u9", NativeVersionCode: 9}
		latest[11] = ota.Release{Version: "2.20.0", URL: "u11", NativeVersionCode: 11}
		old := devNow.Add(-30 * 24 * time.Hour)
		onNine := devRow(3, "A", "2.1.0", 9) // inactive: its code must stay hidden
		onNine.LastSeenAt, onNine.VersionSeenAt = &old, &old
		rows := []read.POSDeviceRow{devRow(1, "A", "2.27.1", 13), devRow(2, "A", "2.29.0", 14), onNine, devRow(4, "A", "2.1", 7)}
		rel := buildPOSDeviceList(rows, latest, nil, nil, "", devNow).Summary.Releases
		want := []api.PosDeviceRelease{{NativeVersionCode: 14, Version: "2.29.0"}}
		if len(rel) != len(want) || rel[0] != want[0] {
			t.Fatalf("releases = %+v, want %+v", rel, want)
		}
		if s := buildPOSDeviceList(rows, latest, nil, nil, "", devNow).Summary; s.UpToDateCount != 1 {
			t.Fatalf("active code-13 tablet must not count as up to date, upToDateCount = %d", s.UpToDateCount)
		}
		if got := buildPOSDeviceList(nil, map[int]ota.Release{}, nil, nil, "", devNow); got.Summary.Releases == nil || got.Devices == nil {
			t.Fatalf("empty list must serialize arrays, got %+v", got)
		}
	})

	t.Run("attention_comes_first_and_changes_nothing_else", func(t *testing.T) {
		long := devNow.Add(-40 * 24 * time.Hour)
		opened := devNow.Add(-50 * 24 * time.Hour)
		lost := devRow(9, "Zeta", "2.29.0", 14) // inactive and silent with a shift open: not counted any more
		lost.LastSeenAt, lost.VersionSeenAt, lost.ShiftOpenedAt = &long, &long, &opened
		holding := devRow(8, "Zeta", "2.29.0", 14)
		count, oldest := 4, devNow.Add(-2*time.Hour)
		holding.QueueCount, holding.QueueOldestAt, holding.QueueSeenAt = &count, &oldest, holding.LastSeenAt
		rows := []read.POSDeviceRow{devRow(1, "Alfa", "2.28.0", 14), devRow(2, "Alfa", "2.29.0", 14), lost, holding}
		l := buildPOSDeviceList(rows, devLatest(), nil, nil, "", devNow)
		if got, want := fmt.Sprint(statuses(l)), "[C8:up_to_date C9:up_to_date C1:behind C2:up_to_date]"; got != want {
			t.Fatalf("order = %s, want %s", got, want)
		}
		if s := l.Summary; s.ActiveCount != 3 || s.UpToDateCount != 2 {
			t.Errorf("summary = %+v, want activeCount 3 upToDateCount 2", s)
		}
		raw, err := json.Marshal(l.Devices[:3])
		if err != nil {
			t.Fatal(err)
		}
		var out []map[string]any
		if err := json.Unmarshal(raw, &out); err != nil {
			t.Fatal(err)
		}
		if d := out[0]; d["attention"] != "queue" || d["attentionCounted"] != true || d["queueCount"] != 4.0 ||
			d["queueOldestAt"] != oldest.Format(time.RFC3339) {
			t.Errorf("holding tablet = %v", d)
		}
		if d := out[1]; d["attention"] != "silent" || d["attentionCounted"] != nil {
			t.Errorf("lost tablet = %v", d)
		}
		for _, key := range []string{"attention", "queueCount", "queueOldestAt"} {
			if v, ok := out[2][key]; !ok || v != nil {
				t.Errorf("a tablet with nothing to report: %s = %v (present %v), want null", key, v, ok)
			}
		}
	})

	t.Run("sort_behind_first", func(t *testing.T) {
		old := devNow.Add(-8 * 24 * time.Hour)
		inactiveBehind := devRow(9, "A", "2.28.0", 14)
		inactiveBehind.LastSeenAt, inactiveBehind.VersionSeenAt = &old, &old
		inactiveOK := devRow(8, "A", "2.29.0", 14)
		inactiveOK.LastSeenAt, inactiveOK.VersionSeenAt = &old, &old
		rows := []read.POSDeviceRow{
			devRow(1, "Zeta", "2.29.0", 14), // up_to_date
			devRow(2, "Zeta", "2.28.0", 14), // behind
			devRow(3, "Alfa", "2.28.0", 14), // behind, earlier outlet
			devRow(4, "Alfa", "", 14),       // unreported
			devRow(5, "Alfa", "2.1", 12),    // needs_apk
			devRow(6, "Alfa", "2.28.0", 14), // behind, same outlet as C3, later code
			inactiveOK, inactiveBehind,
		}
		rows[5].Code = "C0"
		got := fmt.Sprint(statuses(buildPOSDeviceList(rows, devLatest(), nil, nil, "", devNow)))
		want := "[C5:needs_apk C0:behind C3:behind C2:behind C4:unreported C1:up_to_date C9:behind C8:up_to_date]"
		if got != want {
			t.Fatalf("order = %s\nwant    %s", got, want)
		}
	})
}
