package sync

import (
	"testing"
	"time"
)

func tp(t time.Time) *time.Time { return &t }

func TestBoundSaleTime(t *testing.T) {
	A := capA
	L := A.Add(-10 * time.Hour)
	cases := []struct {
		name     string
		ev       offlineEvidence
		c        *time.Time
		wantEval *time.Time
		skew     bool
	}{
		{"no client time", offlineEvidence{LOK: true, L: L}, nil, nil, false},
		{"verified, C inside window", offlineEvidence{LOK: true, L: L, HasE: true, E: time.Hour}, tp(L.Add(30 * time.Minute)), nil, false},
		{"verified, C at A+tol edge", offlineEvidence{LOK: true, L: L}, tp(A.Add(ClockTolerance)), nil, false},
		{"verified, C far future, E known: L+E", offlineEvidence{LOK: true, L: L, HasE: true, E: 2 * time.Hour}, tp(A.Add(48 * time.Hour)), tp(L.Add(2 * time.Hour)), true},
		{"verified, C before L, E known: L+E", offlineEvidence{LOK: true, L: L, HasE: true, E: 2 * time.Hour}, tp(L.Add(-24 * time.Hour)), tp(L.Add(2 * time.Hour)), true},
		{"verified, E unknown, C future: clamp to A", offlineEvidence{LOK: true, L: L}, tp(A.Add(48 * time.Hour)), tp(A), true},
		{"verified, E unknown, C before L: clamp to L", offlineEvidence{LOK: true, L: L}, tp(L.Add(-48 * time.Hour)), tp(L), true},
		{"verified, L+E past A: clamp to A", offlineEvidence{LOK: true, L: L, HasE: true, E: 30 * time.Hour}, tp(A.Add(48 * time.Hour)), tp(A), true},
		{"unverified, C future: A", offlineEvidence{}, tp(A.Add(time.Hour)), tp(A), true},
		{"unverified, C in the past: untouched (late sync)", offlineEvidence{}, tp(A.Add(-72 * time.Hour)), nil, false},
		{"unverified, C within tolerance of A", offlineEvidence{}, tp(A.Add(ClockTolerance)), nil, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, skew := boundSaleTime(tc.ev, tc.c, A)
			if skew != tc.skew || (got == nil) != (tc.wantEval == nil) || (got != nil && !got.Equal(*tc.wantEval)) {
				t.Fatalf("got %v skew=%v, want %v skew=%v", got, skew, tc.wantEval, tc.skew)
			}
		})
	}
}

// saleServerTime places a sale on the server's clock, whatever the tablet's clock says.
func TestSaleServerTime(t *testing.T) {
	A := capA
	L := A.Add(-10 * time.Hour)
	seen := offlineEvidence{Any: true, LOK: true, L: L, HasE: true, E: time.Hour}
	cases := []struct {
		name string
		ev   offlineEvidence
		c    *time.Time
		want time.Time
	}{
		{"tablet clock 20 minutes ahead", seen, tp(L.Add(80 * time.Minute)), L.Add(time.Hour)},
		{"tablet clock 20 minutes behind", seen, tp(L.Add(40 * time.Minute)), L.Add(time.Hour)},
		{"no tablet time", seen, nil, L.Add(time.Hour)},
		{"negative offline time: not before the contact", offlineEvidence{LOK: true, L: L, HasE: true, E: -time.Hour}, tp(L), L},
		{"offline time past arrival: arrival", offlineEvidence{LOK: true, L: L, HasE: true, E: 30 * time.Hour}, tp(A), A},
		{"clock set ahead for a moment and corrected: how far the clock ran since the contact",
			offlineEvidence{LOK: true, L: L, HasE: true, E: 3 * time.Hour, HasSince: true, Since: time.Hour}, nil, L.Add(time.Hour)},
		{"clock set back past the contact: the offline time",
			offlineEvidence{LOK: true, L: L, HasE: true, E: 2 * time.Hour, HasSince: true, Since: -time.Hour}, nil, L.Add(2 * time.Hour)},
		{"contact without offline time: tablet time in the window", offlineEvidence{LOK: true, L: L}, tp(L.Add(time.Hour)), L.Add(time.Hour)},
		{"contact without offline time: tablet time before the contact", offlineEvidence{LOK: true, L: L}, tp(L.Add(-48 * time.Hour)), L},
		{"no contact: tablet time", offlineEvidence{Any: true, HasE: true, E: time.Hour}, tp(A.Add(-3 * time.Hour)), A.Add(-3 * time.Hour)},
		{"no evidence: tablet time", offlineEvidence{}, tp(A.Add(-72 * time.Hour)), A.Add(-72 * time.Hour)},
		{"no evidence, future tablet time", offlineEvidence{}, tp(A.Add(48 * time.Hour)), A},
		{"no evidence, slightly future tablet time", offlineEvidence{}, tp(A.Add(time.Minute)), A},
		{"no evidence, no tablet time", offlineEvidence{}, nil, A},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := saleServerTime(tc.ev, tc.c, A); !got.Equal(tc.want) {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
}

// The time since the contact is read from the envelope; the offline cap keeps the larger measure.
func TestReadEvidenceSinceContact(t *testing.T) {
	ms, at := (3 * time.Hour).Milliseconds(), capA.Add(-10*time.Hour).UnixMilli()
	ev := readEvidence(Envelope{OfflineMs: &ms, ContactDeviceAt: &at, CapturedAt: time.UnixMilli(at).Add(time.Hour)}, capA, nil)
	if !ev.HasSince || ev.Since != time.Hour || ev.E != 3*time.Hour {
		t.Fatalf("got %+v", ev)
	}
}

// provenSaleTime is set only when a signed contact and an offline time prove when the sale was.
func TestProvenSaleTime(t *testing.T) {
	L := capA.Add(-10 * time.Hour)
	offline := func(e *Envelope) { e.OfflineMs = ms(time.Hour) }
	for _, c := range []struct {
		name string
		env  Envelope
		want *time.Time
	}{
		{"signed contact and offline time", capEnv(10*time.Hour, offline), tp(L.Add(time.Hour))},
		{"contact of a few minutes ago", capEnv(5*time.Minute, func(e *Envelope) { e.OfflineMs = ms(time.Minute) }), tp(capA.Add(-4 * time.Minute))},
		{"contact of exactly seven days ago", capEnv(7*24*time.Hour, offline), tp(capA.Add(-7*24*time.Hour + time.Hour))},
		{"contact a second older than that", capEnv(7*24*time.Hour+time.Second, offline), nil},
		{"clock ahead of the server: the arrival", capEnv(10*time.Hour, func(e *Envelope) { e.OfflineMs = ms(30 * time.Hour) }), tp(capA)},
		{"clock set back: not before the contact", capEnv(10*time.Hour, func(e *Envelope) { e.OfflineMs = ms(-time.Hour) }), tp(L)},
		{"no contact", Envelope{DeviceID: "dev1", OfflineMs: ms(time.Hour)}, nil},
		{"signature of another device", capEnv(10*time.Hour, func(e *Envelope) { e.DeviceID = "dev2"; offline(e) }), nil},
		{"contact without an offline time", capEnv(10*time.Hour, nil), nil},
		{"no evidence", Envelope{}, nil},
	} {
		got := provenSaleTime(readEvidence(c.env, capA, capKey), capA)
		if (got == nil) != (c.want == nil) || got != nil && !got.Equal(*c.want) {
			t.Errorf("%s: got %v, want %v", c.name, got, c.want)
		}
	}
}
