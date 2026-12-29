package ota

import (
	"errors"
	"slices"
	"testing"
)

func TestReleaseURL(t *testing.T) {
	got := ReleaseURL("some-bucket", "android", 14, "2.33.0")
	if want := "https://storage.googleapis.com/some-bucket/pos/android/14/2.33.0.zip"; got != want {
		t.Fatalf("got %q want %q", got, want)
	}
}

func TestValidReleaseVersion(t *testing.T) {
	for _, v := range []string{"0.0.0", "1.2.3", "2.10.0", "99999.0.1"} {
		if !ValidReleaseVersion(v) {
			t.Errorf("%q refused", v)
		}
	}
	for _, v := range []string{"", "v1.2.3", "1.2", "1.2.3.4", "1.2.3-rc.1", "1.2.3+1", "01.2.3", "1.02.3", "1.2.3 ", " 1.2.3", "1.2.3\n", "999999.0.0", "a.b.c"} {
		if ValidReleaseVersion(v) {
			t.Errorf("%q accepted", v)
		}
	}
}

func TestCheckNextVersion(t *testing.T) {
	live := func(v string) Published { return Published{Version: v} }
	gone := func(v string) Published { return Published{Version: v, Withdrawn: true} }
	tests := []struct {
		name      string
		version   string
		published []Published
		want      error
	}{
		{"first release", "1.0.0", nil, nil},
		{"higher", "2.10.0", []Published{live("2.9.0")}, nil},
		{"lower", "2.9.0", []Published{live("2.10.0")}, ErrVersionNotHigher},
		{"equal", "2.9.0", []Published{live("2.9.0")}, ErrVersionUsed},
		{"lower than any live one, not only the last", "2.5.0", []Published{live("2.6.0"), live("2.4.0")}, ErrVersionNotHigher},
		{"a withdrawn number does not block a lower one", "2.33.0", []Published{live("2.32.0"), gone("99.0.0")}, nil},
		{"a withdrawn number stays used", "99.0.0", []Published{gone("99.0.0")}, ErrVersionUsed},
		{"an unreadable old row does not block", "1.0.0", []Published{live("latest")}, nil},
		{"an old row with a v still counts", "2.0.0", []Published{live("v3.0.0")}, ErrVersionNotHigher},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := CheckNextVersion(tt.version, tt.published); !errors.Is(got, tt.want) {
				t.Errorf("got %v want %v", got, tt.want)
			}
		})
	}
}

func TestReleaseStatuses(t *testing.T) {
	code := func(n int) *int { return &n }
	pilot := func(c int) StageRow { return StageRow{TargetCode: code(c)} }
	open := func(c int) StageRow { return StageRow{TargetCode: code(c), NativeCode: code(c)} }
	old := func(c int) StageRow { return StageRow{NativeCode: code(c)} }
	gone := func(c int) StageRow { return StageRow{TargetCode: code(c), Withdrawn: true} }
	tests := []struct {
		name string
		rows []StageRow // newest first
		want []string
	}{
		{"empty", nil, []string{}},
		{"pilot over open over replaced", []StageRow{pilot(14), open(14), open(14)}, []string{"pilot", "open", "replaced"}},
		{"an older pilot is replaced", []StageRow{pilot(14), pilot(14)}, []string{"pilot", "replaced"}},
		{"an older pilot under an open one is replaced", []StageRow{open(14), pilot(14)}, []string{"open", "replaced"}},
		{"withdrawn newest pilot gives the stage back", []StageRow{gone(14), pilot(14), open(14)}, []string{"withdrawn", "pilot", "open"}},
		{"two builds are separate", []StageRow{pilot(15), open(14), open(13)}, []string{"pilot", "open", "open"}},
		{"rows from before", []StageRow{old(14), old(14), {}}, []string{"open", "replaced", "replaced"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := ReleaseStatuses(tt.rows); !slices.Equal(got, tt.want) {
				t.Errorf("got %v want %v", got, tt.want)
			}
		})
	}
}

func TestReleaseStatusesOfFilesOutsideTheBucket(t *testing.T) {
	four := 14
	rows := []StageRow{
		{TargetCode: &four, NativeCode: &four, Unavailable: true},
		{TargetCode: &four, Unavailable: true},
		{TargetCode: &four, Unavailable: true, Withdrawn: true},
		{TargetCode: &four, NativeCode: &four},
	}
	want := []string{"unavailable", "unavailable", "withdrawn", "open"}
	if got := ReleaseStatuses(rows); !slices.Equal(got, want) {
		t.Errorf("got %v want %v", got, want)
	}
	// A file no tablet can get does not take the pilot stage away from the release before it.
	rows = []StageRow{{TargetCode: &four, Unavailable: true}, {TargetCode: &four}}
	if got := ReleaseStatuses(rows); !slices.Equal(got, []string{"unavailable", "pilot"}) {
		t.Errorf("a pilot under a file outside the bucket: %v", got)
	}
}

func TestOfferedAfterWithdrawal(t *testing.T) {
	code := func(c int) *int { return &c }
	open := func(v string, c int) StageRow { return StageRow{Version: v, TargetCode: code(c), NativeCode: code(c)} }
	pilot := func(v string, c int) StageRow { return StageRow{Version: v, TargetCode: code(c)} }
	gone := func(v string) StageRow { return StageRow{Version: v, TargetCode: code(14), Withdrawn: true} }
	outside := func(v string) StageRow { r := open(v, 14); r.Unavailable = true; return r }
	tests := []struct {
		name            string
		rows            []StageRow
		at              int // the row that is withdrawn
		everyone, pilot string
	}{
		{"the open release before it", []StageRow{open("3", 14), open("2", 14), open("1", 14)}, 0, "2", "2"},
		{"nothing before it", []StageRow{open("1", 14)}, 0, "", ""},
		{"a pilot falls back to the open one", []StageRow{pilot("2", 14), open("1", 14)}, 0, "1", "1"},
		{"the pilot outlet falls back to an older pilot", []StageRow{open("3", 14), pilot("2", 14), open("1", 14)}, 0, "1", "2"},
		{"withdrawn, outside and other builds are passed over",
			[]StageRow{open("6", 14), gone("5"), outside("4"), open("3", 15), open("2", 14)}, 0, "2", "2"},
		{"the same version again goes with it", []StageRow{open("2", 14), pilot("2", 14), open("1", 14)}, 0, "1", "1"},
		{"a row without a build", []StageRow{{Version: "2"}, open("1", 14)}, 0, "", ""},
		{"the open release goes and a newer pilot stays", []StageRow{pilot("3", 14), open("2", 14), open("1", 14)}, 1, "1", "3"},
		{"a row from before the pilot stage comes back", []StageRow{open("2", 14), {Version: "1", NativeCode: code(14)}}, 0, "1", "1"},
	}
	str := func(v *string) string {
		if v == nil {
			return ""
		}
		return *v
	}
	for _, tt := range tests {
		everyone, atPilot := OfferedAfterWithdrawal(tt.rows, tt.at)
		if str(everyone) != tt.everyone || str(atPilot) != tt.pilot {
			t.Errorf("%s: everyone %q pilot %q, want %q %q", tt.name, str(everyone), str(atPilot), tt.everyone, tt.pilot)
		}
	}
}

func TestDecideWithdrawnVersion(t *testing.T) {
	rel := &Release{Version: "2.33.0", URL: "u", Checksum: "c", Withdrawn: []string{"99.0.0"}}
	if got := Decide(rel, "99.0.0", "2.1"); got.URL != "u" || got.Version != "2.33.0" {
		t.Errorf("a tablet on a withdrawn version got %+v", got)
	}
	if got := Decide(rel, "98.0.0", "2.1"); got.URL != "" {
		t.Errorf("a tablet on a version that was not withdrawn got %+v", got)
	}
	if got := Decide(rel, "2.33.0", "2.1"); got.URL != "" {
		t.Errorf("a tablet on the release itself got %+v", got)
	}
}

func TestInBucket(t *testing.T) {
	const bucket = "mandalika-pos-ota"
	tests := []struct {
		name, url string
		want      bool
	}{
		{"build and version in the path", "https://storage.googleapis.com/mandalika-pos-ota/pos/android/14/2.33.0.zip", true},
		{"older path without a build number", "https://storage.googleapis.com/mandalika-pos-ota/pos/android/2.30.0.zip", true},
		{"another host", "https://example.invalid/mandalika-pos-ota/pos/android/2.30.0.zip", false},
		{"a host that begins like the storage host", "https://storage.googleapis.com.example.invalid/mandalika-pos-ota/a.zip", false},
		{"another bucket", "https://storage.googleapis.com/another/pos/android/2.30.0.zip", false},
		{"a bucket whose name begins like ours", "https://storage.googleapis.com/mandalika-pos-ota-staging/pos/android/2.30.0.zip", false},
		{"a user name in the address", "https://someone@storage.googleapis.com/mandalika-pos-ota/pos/android/2.30.0.zip", false},
		{"the storage host as a user name", "https://storage.googleapis.com@example.invalid/mandalika-pos-ota/a.zip", false},
		{"not https", "http://storage.googleapis.com/mandalika-pos-ota/pos/android/2.30.0.zip", false},
		{"a path that climbs out", "https://storage.googleapis.com/mandalika-pos-ota/../another/a.zip", false},
		{"an encoded path that climbs out", "https://storage.googleapis.com/mandalika-pos-ota/%2E%2e/another/a.zip", false},
		{"a backslash", `https://storage.googleapis.com/mandalika-pos-ota/..\another\a.zip`, false},
		{"empty", "", false},
	}
	for _, tt := range tests {
		if got := InBucket(tt.url, bucket); got != tt.want {
			t.Errorf("%s: InBucket(%q) = %v, want %v", tt.name, tt.url, got, tt.want)
		}
		if !InBucket(tt.url, "") {
			t.Errorf("%s: with no bucket set every address passes", tt.name)
		}
	}
}
