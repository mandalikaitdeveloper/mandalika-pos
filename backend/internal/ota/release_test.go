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
