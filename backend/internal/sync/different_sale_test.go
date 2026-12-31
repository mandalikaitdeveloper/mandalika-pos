package sync

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/mandalika/pos-backend/internal/apperr"
	"github.com/mandalika/pos-backend/internal/service"
	"github.com/mandalika/pos-backend/internal/syncreview"
	"github.com/mandalika/pos-backend/internal/write"
)

const differentPayload = `{"orderUuid":"0b8f4e2a-1111-4c2b-9a9e-000000000001","paymentMethod":"cash","amountPaid":100000,"quotedTotal":100000,"clientCreatedAt":"2026-12-01T03:00:00Z","items":[{"productId":"p","variantSize":"s","price":100000,"quantity":1,"subtotal":100000}]}`

func saleItem(payload string, mut func(*Envelope)) BatchItem {
	return BatchItem{Type: "order", IdempotencyKey: "dev:1", Payload: json.RawMessage(payload), Envelope: env(mut)}
}

// differentEngine collects the entries written and answers both sale routes with a key conflict.
func differentEngine(recordErr error) (*Engine, *[]write.DifferentSale, func(context.Context, service.CreateOrderInput) (string, bool, bool, error)) {
	var records []write.DifferentSale
	conflict := &service.SaleKeyConflict{OrderID: "stored-id", Sent: "sent-fp"}
	e := &Engine{
		Lookup: &fakeLookup{outlets: map[string]bool{outX: true}},
		Now:    func() time.Time { return time.Unix(100, 0).UTC() },
		RecordDifferentSale: func(_ context.Context, d write.DifferentSale) error {
			records = append(records, d)
			return recordErr
		},
		testReplacement: func(context.Context, service.CreateOrderInput, bool, string) (service.CreateOrderResult, error) {
			return service.CreateOrderResult{}, conflict
		},
	}
	return e, &records, func(context.Context, service.CreateOrderInput) (string, bool, bool, error) {
		return "", false, false, conflict
	}
}

func differentPaths() map[string]struct {
	caller Caller
	item   BatchItem
	replay bool
} {
	// Past the offline limit the sender is proven, and the item is looked up before it is refused.
	late := saleItem(differentPayload, func(e *Envelope) {
		ms := (OfflineCap + time.Hour).Milliseconds()
		e.OfflineMs = &ms
	})
	return map[string]struct {
		caller Caller
		item   BatchItem
		replay bool
	}{
		"sale":         {cashier(), saleItem(differentPayload, nil), false},
		"replacement":  {cashier(), saleItem(strings.Replace(differentPayload, `{`, `{"replacesOrderId":"0b8f4e2a-1111-4c2b-9a9e-000000000002",`, 1), nil), false},
		"refused item": {cashier(), late, true},
	}
}

// A sale under the key of another stored sale is answered duplicate with that sale's id, after one
// head-office entry was written. It is never refused or parked.
func TestDifferentSaleIsDuplicateWithAnEntry(t *testing.T) {
	for name, c := range differentPaths() {
		e, records, create := differentEngine(nil)
		if c.replay {
			e.Lookup = &fakeLookup{applied: map[string]string{"dev:1": "stored-id"}, appliedFP: map[string]string{"dev:1": "other"}}
		}
		r := e.processOneWithCommands(context.Background(), c.caller, c.item, nil, create)
		if r.Status != "duplicate" || r.OrderID != "stored-id" || r.Code != "" || r.IdempotencyKey != "dev:1" || !r.keptSale {
			t.Errorf("%s: %+v", name, r)
			continue
		}
		if len(*records) != 1 {
			t.Errorf("%s: %d entries", name, len(*records))
			continue
		}
		d := (*records)[0]
		if !strings.HasPrefix(d.Key, "dev:1:") || len(d.Key) != len("dev:1:")+12 || d.OrderID != "stored-id" || d.OutletID != outX ||
			d.UserID != c.caller.UserID || d.OwnerUserID != "u1" || !d.CapturedAt.Equal(time.Unix(1, 0)) || !strings.Contains(string(d.Payload), `"orderUuid"`) {
			t.Errorf("%s: entry %+v", name, d)
		}
	}
}

// Without the entry the item must stay on the tablet: retryable, whatever the database said (a
// constraint error would otherwise park the sale).
func TestDifferentSaleWithoutAnEntryIsRetried(t *testing.T) {
	for name, c := range differentPaths() {
		e, _, create := differentEngine(&pgconn.PgError{Code: "23503", Message: "violates foreign key secret"})
		if c.replay {
			e.Lookup = &fakeLookup{applied: map[string]string{"dev:1": "stored-id"}, appliedFP: map[string]string{"dev:1": "other"}}
		}
		r := e.processOneWithCommands(context.Background(), c.caller, c.item, nil, create)
		if r.Status != "error" || r.Code != string(apperr.Internal) || r.Retryable == nil || !*r.Retryable ||
			strings.Contains(r.Error, "secret") || r.OrderID != "" {
			t.Errorf("%s: %+v", name, r)
		}
	}
}

func TestDifferentSaleOwnerAndTime(t *testing.T) {
	e, records, create := differentEngine(nil)
	legacy := BatchItem{Type: "order", IdempotencyKey: "dev:1", Payload: json.RawMessage(differentPayload)}
	caller := cashier()
	caller.OutletID = outY
	if r := e.processOneWithCommands(context.Background(), caller, legacy, nil, create); r.Status != "duplicate" {
		t.Fatalf("%+v", r)
	}
	d := (*records)[0]
	if d.OwnerUserID != "" || d.OutletID != outY || !d.CapturedAt.Equal(time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC)) {
		t.Errorf("legacy item: %+v", d)
	}
}

// A sender who is refused writes nothing: the same sale still replays, another one keeps the refusal.
func TestRefusedSenderWritesNoEntry(t *testing.T) {
	other := cashier()
	other.UserID = "u2"
	cases := map[string]struct {
		caller Caller
		item   BatchItem
	}{
		"other account":      {other, saleItem(differentPayload, nil)},
		"outlet not covered": {cashier(), saleItem(differentPayload, func(e *Envelope) { e.OutletID = outY })},
		"damaged envelope":   {cashier(), saleItem(differentPayload, func(e *Envelope) { e.DeviceID = "" })},
	}
	for name, c := range cases {
		e, records, create := differentEngine(nil)
		e.Lookup = &fakeLookup{applied: map[string]string{"dev:1": "stored-id"}, appliedFP: map[string]string{"dev:1": "other"}}
		r := e.processOneWithCommands(context.Background(), c.caller, c.item, nil, create)
		if r.Status != "error" || r.Code != string(apperr.ActorMismatch) || r.OrderID != "" || len(*records) != 0 {
			t.Errorf("%s, other contents: %+v, %d entries", name, r, len(*records))
		}
		e.Lookup = &fakeLookup{applied: map[string]string{"dev:1": "stored-id"}}
		r = e.processOneWithCommands(context.Background(), c.caller, c.item, nil, create)
		if r.Status != "duplicate" || r.OrderID != "stored-id" || len(*records) != 0 {
			t.Errorf("%s, same contents: %+v", name, r)
		}
	}
}

// The other keyed types keep their key conflict.
func TestRefundAndVoidKeepTheirKeyConflict(t *testing.T) {
	for _, typ := range []string{"refund", "void"} {
		e, records, _ := differentEngine(nil)
		e.Receipts = func(context.Context, service.ReceiptClaim, service.ReceiptEffect) (json.RawMessage, bool, error) {
			return nil, false, service.ErrReceiptKeyConflict
		}
		caller := cashier()
		caller.CanRefund, caller.CanVoidAny = true, true
		r := e.processOneWithCommands(context.Background(), caller, BatchItem{Type: typ, IdempotencyKey: "dev:1", Payload: json.RawMessage(`{"mode":"none"}`)},
			func(context.Context, pgx.Tx, service.RefundInput) (service.RefundResult, error) {
				return service.RefundResult{}, errors.New("not reached")
			}, nil)
		if r.Status != "error" || r.Code != string(apperr.KeyConflict) || len(*records) != 0 {
			t.Errorf("%s: %+v, %d entries", typ, r, len(*records))
		}
	}
}

func TestKeptSaleClosesNoEntry(t *testing.T) {
	got := closableKeys([]ItemResult{
		{IdempotencyKey: "stored", Status: "ok"}, {IdempotencyKey: "again", Status: "duplicate"},
		{IdempotencyKey: "failed", Status: "error"},
		{IdempotencyKey: "other", Status: "duplicate", keptSale: true}, {IdempotencyKey: "other", Status: "duplicate"},
	})
	if want := []string{"stored", "again"}; !slices.Equal(got, want) {
		t.Errorf("%q, want %q", got, want)
	}
}

// The probe of a refused item describes a sale as the sale path does.
func TestOrderFingerprintIsTheSalePaths(t *testing.T) {
	for name, payload := range map[string]string{
		"sale":        differentPayload,
		"replacement": string(differentPaths()["replacement"].item.Payload),
	} {
		var p orderPayload
		if err := json.Unmarshal([]byte(payload), &p); err != nil {
			t.Fatal(err)
		}
		in := p.createInput(cashier(), "dev:1", "shift", nil, false)
		in.ReplacesOrderID = p.ReplacesOrderID
		want, err := service.SaleFingerprint(in)
		if err != nil {
			t.Fatal(err)
		}
		if got := orderFingerprint(json.RawMessage(payload)); got != want {
			t.Errorf("%s: %q, want %q", name, got, want)
		}
	}
	if got := orderFingerprint(json.RawMessage(`[`)); got != "unparseable-payload" {
		t.Errorf("unreadable: %q", got)
	}
}

func TestReportedSaleRecognisesItself(t *testing.T) {
	fp := orderFingerprint(json.RawMessage(differentPayload))
	other := strings.Replace(differentPayload, `"quantity":1`, `"quantity":2`, 1)
	uuid := "0B8F4E2A-1111-4C2B-9A9E-000000000001"
	cases := []struct {
		name, payload string
		stored        syncreview.StoredSale
		want          bool
	}{
		{"same contents", differentPayload, syncreview.StoredSale{Fingerprint: fp, OrderUUID: "x", TotalCents: "1"}, true},
		{"other contents, same uuid and total", other, syncreview.StoredSale{Fingerprint: fp, OrderUUID: uuid, TotalCents: "10000000"}, false},
		{"old row, same uuid and total", other, syncreview.StoredSale{OrderUUID: uuid, TotalCents: "10000000"}, true},
		{"old row, other total", differentPayload, syncreview.StoredSale{OrderUUID: uuid, TotalCents: "10000001"}, false},
		{"old row, other uuid", differentPayload, syncreview.StoredSale{OrderUUID: "x", TotalCents: "10000000"}, false},
		{"old row, no total", strings.Replace(differentPayload, `"quotedTotal":100000,`, ``, 1), syncreview.StoredSale{OrderUUID: uuid, TotalCents: "10000000"}, false},
		{"cut payload", `{"_truncated":true}`, syncreview.StoredSale{Fingerprint: fp}, false},
		{"unreadable", `[`, syncreview.StoredSale{Fingerprint: fp}, false},
	}
	for _, c := range cases {
		if got := SameSale([]byte(c.payload), c.stored); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

func TestListedSaleTellsAnotherVersion(t *testing.T) {
	fp := orderFingerprint(json.RawMessage(differentPayload))
	other := strings.Replace(differentPayload, `"quantity":1`, `"quantity":2`, 1)
	noTotal := strings.Replace(differentPayload, `"quotedTotal":100000,`, ``, 1)
	uuid := "0b8f4e2a-1111-4c2b-9a9e-000000000001"
	old := syncreview.StoredSale{OrderUUID: uuid, TotalCents: "10000000"}
	cases := []struct {
		name, payload          string
		stored                 syncreview.StoredSale
		onServer, otherVersion bool
	}{
		{"same contents", differentPayload, syncreview.StoredSale{Fingerprint: fp}, true, false},
		{"other contents", other, syncreview.StoredSale{Fingerprint: fp}, false, true},
		{"cut payload", `{"_truncated":true}`, syncreview.StoredSale{Fingerprint: fp}, false, false},
		{"old row, same uuid and total", other, old, true, false},
		{"old row, no total", noTotal, old, true, false},
		{"old row, other total", differentPayload, syncreview.StoredSale{OrderUUID: uuid, TotalCents: "1"}, false, true},
		{"old row, other uuid", noTotal, syncreview.StoredSale{OrderUUID: "x", TotalCents: "10000000"}, false, true},
		{"old row, cut payload", `{"_truncated":true}`, old, true, false},
	}
	for _, c := range cases {
		onServer, otherVersion := ListedSale([]byte(c.payload), c.stored)
		if onServer != c.onServer || otherVersion != c.otherVersion {
			t.Errorf("%s: onServer=%v otherVersion=%v", c.name, onServer, otherVersion)
		}
	}
}

// A large sale keeps what head office compares, instead of the cut marker.
func TestLargeSaleKeepsItsContents(t *testing.T) {
	long := strings.Repeat("a", write.MaxReviewPayloadBytes)
	for name, extra := range map[string]string{"receipt": `"receiptSnapshot":{"x":"` + long + `"},`, "other text": `"notes":"` + long + `",`} {
		var m map[string]any
		if err := json.Unmarshal(ReviewPayload(json.RawMessage(strings.Replace(differentPayload, `{`, `{`+extra, 1))), &m); err != nil {
			t.Fatal(name, err)
		}
		if m["items"] == nil || m["orderUuid"] == nil || m["quotedTotal"] == nil || m["receiptSnapshot"] != nil || m["_truncated"] != nil {
			t.Errorf("%s: %v", name, m)
		}
	}
	// Every compared field survives the second cut: the cut sale is still recognised as the stored one.
	full := strings.Replace(differentPayload, `{`, `{"notes":"`+long+`","replacesOrderId":"0b8f4e2a-1111-4c2b-9a9e-000000000002",`+
		`"tenders":[{"method":"cash","amount":60000},{"method":"qris","amount":40000}],"discountType":"fixed","discountValue":5,`+
		`"surchargeType":"fixed","surchargeValue":7,"promotionId":"a","promotionIds":["b"],"discountCode":"C","discountCodes":["D"],"pointsRedeemed":3,`, 1)
	for name, sale := range map[string]string{
		"lists":         full,
		"single fields": strings.Replace(strings.Replace(full, `"promotionIds":["b"],`, ``, 1), `"discountCodes":["D"],`, ``, 1),
	} {
		cut := ReviewPayload(json.RawMessage(sale))
		if len(cut) > write.MaxReviewPayloadBytes || !SameSale(cut, syncreview.StoredSale{Fingerprint: orderFingerprint(json.RawMessage(sale))}) {
			t.Errorf("%s: a cut sale is not the stored one: %.300s", name, cut)
		}
	}
	small := string(ReviewPayload(json.RawMessage(`{"receiptSnapshot":{"n":1},"pin":"1"}`)))
	if small != `{"receiptSnapshot":{"n":1}}` {
		t.Errorf("small payload: %s", small)
	}
}
