package sync

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/coverage"
	"github.com/mandalika/pos-backend/internal/service"
)

// A return or a cancellation carries when it was made on the server's clock, so it can be compared
// with a stock count like a sale.
func TestRefundAndVoidInputsCarryTheirTime(t *testing.T) {
	now := time.Date(2026, 5, 10, 12, 0, 0, 0, time.UTC)
	key := DeriveContactKey([]byte("movement-time-test"))
	e := &Engine{Lookup: &fakeLookup{}, ContactKey: key, Now: func() time.Time { return now }}
	envelope := func(captured time.Time, offline time.Duration) Envelope {
		c := SignContact(key, "tablet-1", now.Add(-2*time.Hour))
		ms := offline.Milliseconds()
		return Envelope{V: 1, OutletID: outX, UserID: "u1", DeviceID: "tablet-1", CapturedAt: captured, Contact: &c, OfflineMs: &ms}
	}
	refunded := func(env json.RawMessage) *time.Time {
		t.Helper()
		var got []service.RefundInput
		res := e.processOneWithRefund(context.Background(), Caller{OutletID: outX, UserID: "u1", Role: "cashier", HomeOutletID: outX, Coverage: coverage.Coverage{OutletIDs: []string{outX}}, CanRefund: true},
			BatchItem{Type: "refund", IdempotencyKey: "tablet-1:k-time", Envelope: env, Payload: json.RawMessage(`{"orderId":"` + serverID + `","reason":"salah"}`)},
			func(_ context.Context, _ pgx.Tx, in service.RefundInput) (service.RefundResult, error) {
				got = append(got, in)
				return service.RefundResult{}, nil
			})
		if res.Status != "ok" || len(got) != 1 {
			t.Fatalf("result=%+v calls=%d", res, len(got))
		}
		return got[0].ServerTime
	}
	raw := func(v Envelope) json.RawMessage {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}

	// Contact two hours ago, offline for thirty minutes: made ninety minutes ago, whatever the clock says.
	made := now.Add(-90 * time.Minute)
	if at := refunded(raw(envelope(made, 30*time.Minute))); at == nil || !at.Equal(made) {
		t.Errorf("refund time = %v, want %v", at, made)
	}
	if at := refunded(nil); at != nil {
		t.Errorf("no envelope: %v", at)
	}
	if at := refunded(raw(envelope(time.Time{}, 30*time.Minute))); at != nil {
		t.Errorf("no capture time: %v", at)
	}

	it := BatchItem{Envelope: raw(envelope(made, 30*time.Minute))}
	p := voidPayload{}
	if in := e.voidInput(Caller{OutletID: "outlet-a", UserID: "u1"}, it, p, serverID); in.ServerTime == nil || !in.ServerTime.Equal(made) {
		t.Errorf("void time = %v, want %v", in.ServerTime, made)
	}
	if in := e.voidInput(Caller{OutletID: "outlet-a", UserID: "u1"}, BatchItem{}, p, serverID); in.ServerTime != nil {
		t.Errorf("void without an envelope: %v", in.ServerTime)
	}
}
