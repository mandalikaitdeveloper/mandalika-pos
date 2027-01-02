package handlers

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/config"
	mw "github.com/mandalika/pos-backend/internal/middleware"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/service"
	syncpkg "github.com/mandalika/pos-backend/internal/sync"
	"github.com/mandalika/pos-backend/internal/write"
)

// A shift keeps who closed it (opt-in fresh synthetic cluster, port 26524, prefix SCB).
func TestShiftCloserPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "SCB", 26524)
	const (
		outlet1 = "00000000-0000-4000-9e00-000000000001"
		outlet2 = "00000000-0000-4000-9e00-000000000002"
		userA   = "00000000-0000-4000-9e00-000000000011"
		userB   = "00000000-0000-4000-9e00-000000000012"
		admin   = "00000000-0000-4000-9e00-000000000013"
		device  = "scbdev"
	)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	str := func(q string, args ...any) string {
		t.Helper()
		var v string
		if err := pool.QueryRow(ctx, q, args...).Scan(&v); err != nil {
			t.Fatalf("%v: %s", err, q)
		}
		return v
	}
	exec(`INSERT INTO outlets(id,name) VALUES($1,'SCB outlet 1'),($2,'SCB outlet 2')`, outlet1, outlet2)
	addUsers := func() {
		exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id)
		      VALUES($1,'scb-a@example.invalid','x','SCB Ayu','cashier',$3),($2,'scb-b@example.invalid','x','SCB Budi','cashier',$3)
		      ON CONFLICT (id) DO UPDATE SET display_name=EXCLUDED.display_name`, userA, userB, outlet1)
	}
	addUsers()
	exec(`INSERT INTO users(id,email,password_hash,display_name,role) VALUES($1,'scb-c@example.invalid','x','SCB Admin','admin')`, admin)

	rd, wr, svc := read.New(pool), write.New(pool), service.NewOrderService(pool)
	h := New(rd, nil, auth.NewStore(pool), wr, svc, syncpkg.New(pool, rd, svc, wr), nil)
	secret := []byte("SCB-INTEGRATION-SYNTHETIC-KEY")
	token := func(user, role, outlet string) string {
		tok, err := auth.IssueAccess(secret, time.Hour, user, role, outlet, []string{"create_order"})
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	tokA, tokB := token(userA, "cashier", outlet1), token(userB, "cashier", outlet1)
	tokAdmin := token(admin, "admin", "")
	router := chi.NewRouter()
	router.Use(mw.RequireAuth(&config.Config{AccessSecret: secret}))
	router.Get("/shifts", h.Shifts)
	router.Get("/shifts/{id}", h.Shift)
	router.Post("/shifts/{id}/close", h.CloseShift)
	router.Post("/cash-flows", h.CreateCashFlow)
	router.Post("/sync/batch", h.SyncBatch)
	request := func(method, path, tok, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+tok)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}

	var seq atomic.Int64
	newID := func() string { return fmt.Sprintf("00000000-0000-4000-9e00-a%011d", seq.Add(1)) }
	openShift := func(outlet string) string {
		t.Helper()
		exec(`UPDATE shifts SET status='closed', closed_at=now() WHERE outlet_id=$1 AND status='open'`, outlet)
		id := newID()
		exec(`INSERT INTO shifts(id,outlet_id,cashier_id,cashier_name,status,opened_at,starting_cash)
		      VALUES($1,$2,$3,'SCB Ayu','open',now() - interval '3 hours',0)`, id, outlet, userA)
		return id
	}
	closeDirect := func(tok, shift, body string) {
		t.Helper()
		if w := request("POST", "/shifts/"+shift+"/close", tok, body); w.Code != 200 {
			t.Fatalf("close: %d %s", w.Code, w.Body.String())
		}
	}
	// queued sends one shift_close item. A nil envelope is an item from an app that sends none.
	queued := func(tok, key string, payload, envelope map[string]any) syncpkg.ItemResult {
		t.Helper()
		item := map[string]any{"type": "shift_close", "idempotencyKey": key, "payload": payload}
		if envelope != nil {
			item["envelope"] = envelope
		}
		raw, err := json.Marshal(map[string]any{"items": []any{item}})
		if err != nil {
			t.Fatal(err)
		}
		w := request("POST", "/sync/batch", tok, string(raw))
		var out struct {
			Data syncpkg.BatchResult `json:"data"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 200 || len(out.Data.Results) != 1 {
			t.Fatalf("batch: %d %s", w.Code, w.Body.String())
		}
		return out.Data.Results[0]
	}
	envelope := func(user, shift string) map[string]any {
		e := map[string]any{"v": 1, "outletId": outlet1, "userId": user, "deviceId": device,
			"capturedAt": time.Now().UTC().Add(-2 * time.Hour).Format(time.RFC3339)}
		if shift != "" {
			e["shiftId"] = shift
		}
		return e
	}
	newKey := func() string { return device + ":" + newID() }

	// wantFields fails on a missing key: the two fields are optional in the schema, so only the raw
	// answer tells "null" from "never returned".
	wantFields := func(t *testing.T, row map[string]json.RawMessage, by, name string) {
		t.Helper()
		for key, want := range map[string]string{"closedBy": by, "closedByName": name} {
			wantRaw := "null"
			if want != "" {
				b, err := json.Marshal(want)
				if err != nil {
					t.Fatal(err)
				}
				wantRaw = string(b)
			}
			got, ok := row[key]
			if !ok || string(got) != wantRaw {
				t.Errorf("%s = %s (present=%v), want %s", key, got, ok, wantRaw)
			}
		}
	}
	// closer checks the read of one shift and the stored row; empty means not known.
	closer := func(t *testing.T, shift, by, name string) {
		t.Helper()
		w := request("GET", "/shifts/"+shift, tokAdmin, "")
		var out struct {
			Data map[string]json.RawMessage `json:"data"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 200 {
			t.Fatalf("read: %d %s", w.Code, w.Body.String())
		}
		wantFields(t, out.Data, by, name)
		if by == "" && name == "" {
			if got := str(`SELECT (closed_by IS NULL AND closed_by_name IS NULL)::text FROM shifts WHERE id=$1`, shift); got != "true" {
				t.Errorf("stored closer is not NULL")
			}
		}
	}
	status := func(shift string) string { return str(`SELECT status FROM shifts WHERE id=$1`, shift) }
	row := func(shift string) string { return str(`SELECT to_jsonb(s)::text FROM shifts s WHERE id=$1`, shift) }

	t.Run("the closer of a direct close is the signed-in person", func(t *testing.T) {
		addUsers()
		shift := openShift(outlet1)
		closeDirect(tokB, shift, `{"closingCash":0}`)
		closer(t, shift, userB, "SCB Budi")
		if got := str(`SELECT cashier_name FROM shifts WHERE id=$1`, shift); got != "SCB Ayu" {
			t.Fatalf("opener = %q", got)
		}
		w := request("GET", "/shifts", tokA, "")
		var list struct {
			Data []map[string]json.RawMessage `json:"data"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil || w.Code != 200 {
			t.Fatalf("list: %d %s", w.Code, w.Body.String())
		}
		for _, item := range list.Data {
			if string(item["id"]) == `"`+shift+`"` {
				wantFields(t, item, userB, "SCB Budi")
				return
			}
		}
		t.Fatal("shift is not in the list")
	})

	t.Run("a queued close names the person of the envelope", func(t *testing.T) {
		addUsers()
		shift := openShift(outlet1)
		if r := queued(tokA, newKey(), map[string]any{"shiftId": shift, "closingCash": 0}, envelope(userA, shift)); r.Status != "ok" {
			t.Fatalf("%+v", r)
		}
		closer(t, shift, userA, "SCB Ayu")
	})

	t.Run("a closer in the payload or body is ignored", func(t *testing.T) {
		addUsers()
		shift := openShift(outlet1)
		closeDirect(tokA, shift, fmt.Sprintf(`{"closingCash":0,"closedBy":%q,"closedByName":"Somebody else"}`, userB))
		closer(t, shift, userA, "SCB Ayu")
		shift = openShift(outlet1)
		payload := map[string]any{"shiftId": shift, "closingCash": 0, "closedBy": userB, "closedByName": "Somebody else"}
		if r := queued(tokA, newKey(), payload, envelope(userA, shift)); r.Status != "ok" {
			t.Fatalf("%+v", r)
		}
		closer(t, shift, userA, "SCB Ayu")
	})

	t.Run("an item without an envelope leaves the closer not known", func(t *testing.T) {
		addUsers()
		shift := openShift(outlet1)
		if r := queued(tokA, newKey(), map[string]any{"shiftId": shift, "closingCash": 0}, nil); r.Status != "ok" {
			t.Fatalf("%+v", r)
		}
		closer(t, shift, "", "")
	})

	t.Run("another person's item is refused and keeps its own closer", func(t *testing.T) {
		addUsers()
		shift, key := openShift(outlet1), newKey()
		payload := map[string]any{"shiftId": shift, "closingCash": 0}
		r := queued(tokB, key, payload, envelope(userA, shift))
		if r.Status != "error" || r.Code != "actor_mismatch" || r.Retryable == nil || *r.Retryable || status(shift) != "open" {
			t.Fatalf("%+v status=%s", r, status(shift))
		}
		closer(t, shift, "", "")
		if r = queued(tokA, key, payload, envelope(userA, shift)); r.Status != "ok" {
			t.Fatalf("%+v", r)
		}
		closer(t, shift, userA, "SCB Ayu")
	})

	t.Run("the first closer stays", func(t *testing.T) {
		addUsers()
		shift, key := openShift(outlet1), newKey()
		payload := map[string]any{"shiftId": shift, "closingCash": 0}
		if r := queued(tokB, key, payload, envelope(userA, shift)); r.Status != "error" {
			t.Fatalf("%+v", r)
		}
		closeDirect(tokB, shift, `{"closingCash":5000}`)
		before := row(shift)
		if r := queued(tokA, key, payload, envelope(userA, shift)); r.Status != "ok" {
			t.Fatalf("%+v", r)
		}
		closeDirect(tokA, shift, `{"closingCash":7000}`)
		if after := row(shift); after != before {
			t.Fatalf("row changed:\n%s\n%s", before, after)
		}
		closer(t, shift, userB, "SCB Budi")
	})

	t.Run("two closings at once: one request wins as a whole", func(t *testing.T) {
		addUsers()
		for range 8 {
			shift := openShift(outlet1)
			var wg sync.WaitGroup
			codes := make([]int, 2)
			start := make(chan struct{})
			for i, c := range []struct{ tok, body string }{{tokA, `{"closingCash":1000}`}, {tokB, `{"closingCash":2000}`}} {
				wg.Add(1)
				go func() {
					defer wg.Done()
					<-start
					codes[i] = request("POST", "/shifts/"+shift+"/close", c.tok, c.body).Code
				}()
			}
			close(start)
			wg.Wait()
			got := str(`SELECT concat_ws('|',closed_by::text,closed_by_name,closing_cash::int::text) FROM shifts WHERE id=$1`, shift)
			if codes[0] != 200 || codes[1] != 200 || got != userA+"|SCB Ayu|1000" && got != userB+"|SCB Budi|2000" {
				t.Fatalf("codes=%v row=%s", codes, got)
			}
		}
	})

	t.Run("closed before the columns, and still open", func(t *testing.T) {
		addUsers()
		shift := openShift(outlet1)
		closer(t, shift, "", "")
		exec(`UPDATE shifts SET status='closed', closed_at=now(), closing_cash=0 WHERE id=$1`, shift)
		closer(t, shift, "", "")
	})

	t.Run("the name outlives a rename and the account", func(t *testing.T) {
		addUsers()
		shift := openShift(outlet1)
		closeDirect(tokB, shift, `{"closingCash":0}`)
		exec(`UPDATE users SET display_name='SCB Budi baru' WHERE id=$1`, userB)
		closer(t, shift, userB, "SCB Budi")
		exec(`DELETE FROM users WHERE id=$1`, userB)
		closer(t, shift, userB, "SCB Budi")
	})

	t.Run("a blank name and an unusable id are stored as not known", func(t *testing.T) {
		addUsers()
		shift := openShift(outlet1)
		exec(`UPDATE users SET display_name='   ' WHERE id=$1`, userB)
		closeDirect(tokB, shift, `{"closingCash":0}`)
		closer(t, shift, userB, "")
		addUsers()
		shift = openShift(outlet1)
		if err := svc.CloseShiftCounted(ctx, outlet1, shift, service.CloseShiftBody{}, "not-a-uuid"); err != nil || status(shift) != "closed" {
			t.Fatalf("close: %v status=%s", err, status(shift))
		}
		closer(t, shift, "", "")
	})

	const notHere = "Shift tidak ditemukan di outlet ini."
	refusedClose := func(t *testing.T, tok, shift string) {
		t.Helper()
		w := request("POST", "/shifts/"+shift+"/close", tok, `{"closingCash":0}`)
		var out struct {
			Error string `json:"error"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 404 || out.Error != notHere {
			t.Fatalf("close: %d %s", w.Code, w.Body.String())
		}
	}

	t.Run("a shift that is not in this outlet", func(t *testing.T) {
		addUsers()
		theirs := openShift(outlet2)
		refusedClose(t, tokA, theirs)
		refusedClose(t, tokA, newID())
		refusedClose(t, tokAdmin, theirs) // no outlet chosen
		if status(theirs) != "open" {
			t.Fatal("the shift of the other outlet is closed")
		}
		closer(t, theirs, "", "")
		w := request("POST", "/cash-flows", tokA, fmt.Sprintf(`{"shiftId":%q,"type":"in","amount":1000,"description":"scb"}`, theirs))
		if w.Code != 400 || !strings.Contains(w.Body.String(), notHere) {
			t.Fatalf("cash entry: %d %s", w.Code, w.Body.String())
		}
	})

	t.Run("a queued close of a shift that is not in this outlet goes to review", func(t *testing.T) {
		addUsers()
		theirs, key := openShift(outlet2), newKey()
		receipts := func(key string) string {
			return str(`SELECT count(*)::text FROM operation_receipts WHERE idempotency_key=$1`, key)
		}
		// The envelope names no shift, so the payload's shift reaches the closing itself.
		for range 2 {
			r := queued(tokA, key, map[string]any{"shiftId": theirs, "closingCash": 0}, envelope(userA, ""))
			if r.Status != "error" || r.Code != "rejected" || r.Retryable == nil || *r.Retryable || r.Error != notHere {
				t.Fatalf("%+v", r)
			}
			if got := receipts(key); got != "0" || status(theirs) != "open" {
				t.Fatalf("receipts=%s status=%s", got, status(theirs))
			}
		}
		closer(t, theirs, "", "")
		// A close that worked does leave a receipt, so the zero above means something.
		mine, done := openShift(outlet1), newKey()
		if r := queued(tokA, done, map[string]any{"shiftId": mine, "closingCash": 0}, envelope(userA, mine)); r.Status != "ok" || receipts(done) != "1" {
			t.Fatalf("%+v receipts=%s", r, receipts(done))
		}
	})
}
