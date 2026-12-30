package handlers

import (
	"net/http"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/oapi-codegen/nullable"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/ota"
	"github.com/mandalika/pos-backend/internal/read"
)

const (
	posDeviceActiveWindow = 7 * 24 * time.Hour
	// posDeviceStaleVersion: a tablet that still polls but stopped sending versions (rolled back to
	// a bundle that predates reporting) is shown unreported once its contact outruns its version.
	posDeviceStaleVersion = 15 * time.Minute
	posDevicePlatform     = "android"
)

// ListPOSDevices is GET /pos/devices (manage_settings): each POS tablet with its reported app
// version and update status, inside the caller's outlet scope.
func (h *Handlers) ListPOSDevices(w http.ResponseWriter, r *http.Request) {
	rows, err := h.Repo.POSDevices(r.Context(), scope(r))
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	open, err := h.Repo.LatestOtaReleases(r.Context(), posDevicePlatform, false, h.otaBucket)
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	pilot, err := h.Repo.LatestOtaReleases(r.Context(), posDevicePlatform, true, h.otaBucket)
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	withdrawn, err := h.Repo.WithdrawnOtaVersions(r.Context(), posDevicePlatform)
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	pilotOutlet, _, err := h.Repo.OtaPilotOutlet(r.Context())
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	pilotID := ""
	if pilotOutlet != nil {
		pilotID = *pilotOutlet
	}
	writeJSON(w, http.StatusOK, api.PosDeviceListResponse{Data: buildPOSDeviceList(rows, open, pilot, withdrawn, pilotID, time.Now())})
}

// posDeviceStatusRank orders the list (R6): tablets to look at first, then the active ones by status.
var posDeviceStatusRank = map[api.PosDeviceStatus]int{
	api.NeedsApk: 0, api.Behind: 1, api.Unreported: 2, api.UpToDate: 3,
}

// buildPOSDeviceList turns rows into the API list: per-tablet status, the R6 order and the fleet
// summary over active tablets. A tablet is measured against what its outlet can receive: pilot
// at pilotOutletID, open (the releases for every tablet) elsewhere; the summary names the open
// one. now is the single clock for the 7-day and 15-minute rules.
func buildPOSDeviceList(rows []read.POSDeviceRow, open, pilot map[int]ota.Release, withdrawn map[int][]string, pilotOutletID string, now time.Time) api.PosDeviceList {
	devices := make([]api.PosDevice, 0, len(rows))
	for _, row := range rows {
		deviceID, err1 := uuid.Parse(row.DeviceID)
		outletID, err2 := uuid.Parse(row.OutletID)
		if err1 != nil || err2 != nil {
			continue
		}
		latest := open
		if row.OutletID == pilotOutletID {
			latest = pilot
		}
		status, latestVersion := ota.DeviceStatus(ota.ReportedVersion{AppVersion: row.AppVersion, NativeVersionCode: row.NativeVersionCode}, latest, withdrawn)
		// R1: stale overrides needs_apk on purpose (a stale version means the stored code may be stale too).
		if row.LastSeenAt != nil && row.VersionSeenAt != nil && row.LastSeenAt.Sub(*row.VersionSeenAt) > posDeviceStaleVersion {
			status = ota.StatusUnreported
		}
		lastContact := row.RegisteredAt
		if row.LastSeenAt != nil {
			lastContact = *row.LastSeenAt
		}
		// Behind a version that is not open for every tablet: only the pilot outlet can get it.
		var latestIsPilot *bool
		if status == ota.StatusBehind && latestVersion != nil && open[*row.NativeVersionCode].Version != *latestVersion {
			latestIsPilot = new(true)
		}
		queueCount, queueOldestAt := row.ReportedQueue()
		var attention *api.PosDeviceAttention
		if a := row.Attention(now); a != "" {
			attention = new(api.PosDeviceAttention(a))
		}
		var attentionCounted *bool
		if row.AttentionCounted(now) {
			attentionCounted = new(true)
		}
		devices = append(devices, api.PosDevice{
			Attention: nullableOf(attention), AttentionCounted: attentionCounted,
			QueueCount: nullableOf(queueCount), QueueOldestAt: nullableOf(queueOldestAt),
			DeviceId: deviceID, OutletId: outletID, OutletName: row.OutletName, Code: row.Code,
			AppVersion: nullableOf(row.AppVersion), NativeVersionCode: nullableOf(row.NativeVersionCode),
			LastSeenAt: nullableOf(row.LastSeenAt), VersionSeenAt: nullableOf(row.VersionSeenAt),
			Status: api.PosDeviceStatus(status), LatestVersion: nullableOf(latestVersion), LatestIsPilot: latestIsPilot,
			Active: !lastContact.Before(now.Add(-posDeviceActiveWindow)), LastUserName: nullableOf(row.LastUserName),
		})
	}
	sort.SliceStable(devices, func(i, j int) bool {
		a, b := devices[i], devices[j]
		// nullableOf sets an explicit null for a tablet with nothing to look at.
		if am, bm := a.Attention.IsNull(), b.Attention.IsNull(); am != bm {
			return bm
		}
		if a.Active != b.Active {
			return a.Active
		}
		if ra, rb := posDeviceStatusRank[a.Status], posDeviceStatusRank[b.Status]; ra != rb {
			return ra < rb
		}
		if a.OutletName != b.OutletName {
			return a.OutletName < b.OutletName
		}
		return a.Code < b.Code
	})
	return api.PosDeviceList{Summary: posDeviceSummary(devices, open), Devices: devices}
}

// posDeviceSummary counts active tablets only. releases holds the highest native code that has a
// release (one entry), or is empty when there are no releases.
func posDeviceSummary(devices []api.PosDevice, latest map[int]ota.Release) api.PosDeviceSummary {
	s := api.PosDeviceSummary{Releases: []api.PosDeviceRelease{}}
	top := 0
	for code := range latest {
		top = max(top, code)
	}
	if top > 0 {
		s.Releases = append(s.Releases, api.PosDeviceRelease{NativeVersionCode: top, Version: latest[top].Version})
	}
	for _, d := range devices {
		if !d.Active {
			continue
		}
		s.ActiveCount++
		if d.Status == api.UpToDate {
			s.UpToDateCount++
		}
	}
	return s
}

// nullableOf maps a nil pointer to an explicit JSON null (these response fields are required).
func nullableOf[T any](p *T) nullable.Nullable[T] {
	if p == nil {
		return nullable.NewNullNullable[T]()
	}
	return nullable.NewNullableWithValue(*p)
}
