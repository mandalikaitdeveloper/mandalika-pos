package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/config"
	"github.com/mandalika/pos-backend/internal/db"
	mw "github.com/mandalika/pos-backend/internal/middleware"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/service"
	syncpkg "github.com/mandalika/pos-backend/internal/sync"
	"github.com/mandalika/pos-backend/internal/write"
)

// Head-office review items: tablets report parked items, head office resolves
// them, the next report returns the resolution. Opt-in synthetic cluster only.
func TestSyncReviewPostgres(t *testing.T) {
	dsn := os.Getenv("MANDALIKA_RV_TEST_DSN")
	if dsn == "" {
		t.Skip("isolated sync-review PostgreSQL fixture not configured")
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.ConnConfig.Host != "127.0.0.1" || cfg.ConnConfig.Port != 26450 || cfg.ConnConfig.Database != "mandalika_rv_synthetic" || cfg.ConnConfig.User != "rv_test" {
		t.Fatal("refusing non-fixture target")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	var dir string
	if err = pool.QueryRow(ctx, "SHOW data_directory").Scan(&dir); err != nil {
		t.Fatal(err)
	}
	expected := os.Getenv("MANDALIKA_RV_TEST_DATA_DIR")
	if expected == "" || filepath.Clean(dir) != filepath.Clean(expected) {
		t.Fatal("fixture directory mismatch")
	}
	var tables int
	if err = pool.QueryRow(ctx, "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'").Scan(&tables); err != nil || tables != 0 {
		t.Fatalf("fixture must be empty: tables=%d err=%v", tables, err)
	}
	if err = (&db.DB{Pool: pool}).Migrate(ctx); err != nil {
		t.Fatal(err)
	}

	const outletA = "00000000-0000-4000-8b00-000000000001"
	const outletB = "00000000-0000-4000-8b00-000000000002"
	const cashierA = "00000000-0000-4000-8b00-000000000011"
	const cashierB = "00000000-0000-4000-8b00-000000000012"
	const headOffice = "00000000-0000-4000-8b00-000000000013"
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec: %v", err)
		}
	}
	exec(`INSERT INTO outlets(id,name) VALUES($1,'RV outlet A'),($2,'RV outlet B')`, outletA, outletB)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id) VALUES
		($1,'a@example.invalid','x','RV cashier A','cashier',$4),
		($2,'b@example.invalid','x','RV cashier B','cashier',$5),
		($3,'ho@example.invalid','x','RV head office','manager',NULL)`, cashierA, cashierB, headOffice, outletA, outletB)

	// A stored sale, as the server's replay probe reads it: the key and the order it made.
	sale := func(key, outlet string) {
		t.Helper()
		exec(`WITH o AS (INSERT INTO orders(id,order_uuid,order_number,idempotency_key,outlet_id,cashier_id,cashier_name,subtotal,total,payment_method,status)
			VALUES(gen_random_uuid(),$4,$1,$1,$2,$3,'RV',1,1,'cash','completed') RETURNING id)
			INSERT INTO processed_keys(idempotency_key,order_id) SELECT $1,id FROM o`, key, outlet, cashierA, saleUUID(key))
	}
	// The parked sale that is the one sale() stores: a stored sale closes an entry only then.
	salePayload := func(key string) string {
		return fmt.Sprintf(`{"orderUuid":%q,"quotedTotal":1,"items":[{"productId":"p","variantSize":"s","price":1,"quantity":1,"subtotal":1}]}`, saleUUID(key))
	}
	receipt := func(key, opType, outlet string) {
		t.Helper()
		exec(`INSERT INTO operation_receipts(idempotency_key,op_type,scope,fingerprint,outcome) VALUES($1,$2,$3,'f','{}')`, key, opType, outlet)
	}

	rd, wr, svc := read.New(pool), write.New(pool), service.NewOrderService(pool)
	h := New(rd, nil, auth.NewStore(pool), wr, svc, syncpkg.New(pool, rd, svc, wr), nil)
	secret := []byte("RV-SYNTHETIC-TEST-KEY")
	issue := func(user, role, outlet string, perms []string) string {
		tok, err := auth.IssueAccess(secret, time.Hour, user, role, outlet, perms)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	tokA := issue(cashierA, "cashier", outletA, nil)
	tokB := issue(cashierB, "cashier", outletB, nil)
	tokHO := issue(headOffice, "manager", "", []string{"resolve_sync_review"})
	router := chi.NewRouter()
	router.Use(mw.RequireAuth(&config.Config{AccessSecret: secret}))
	router.Post("/sync/review-items", h.ReportSyncReviewItems)
	router.Post("/sync/batch", h.SyncBatch)
	router.Group(func(r chi.Router) {
		r.Use(mw.RequirePermission("resolve_sync_review"))
		r.Get("/sync-review-items", h.ListSyncReviewItems)
		r.Post("/sync-review-items/{key}/resolve", h.ResolveSyncReviewItem)
	})
	do := func(method, path, token, body string) (int, string) {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w.Code, w.Body.String()
	}
	report := func(token string, items ...string) []write.SyncReviewResolution {
		t.Helper()
		code, body := do("POST", "/sync/review-items", token, `{"items":[`+strings.Join(items, ",")+`]}`)
		var out struct {
			Data struct {
				Resolved []write.SyncReviewResolution `json:"resolved"`
			} `json:"data"`
		}
		if code != 200 || json.Unmarshal([]byte(body), &out) != nil {
			t.Fatalf("report: %d %s", code, body)
		}
		return out.Data.Resolved
	}
	item := func(key, code, payload string) string {
		return fmt.Sprintf(`{"idempotencyKey":%q,"type":"refund","reviewCode":%q,"reviewReason":"denied","clientCreatedAt":"2026-10-12T03:00:00Z","payload":%s}`, key, code, payload)
	}
	typed := func(itemType, key, code string) string {
		payload := "{}"
		if itemType == "order" {
			payload = salePayload(key)
		}
		return fmt.Sprintf(`{"idempotencyKey":%q,"type":%q,"reviewCode":%q,"clientCreatedAt":"2026-10-12T03:00:00Z","payload":%s}`, key, itemType, code, payload)
	}
	// Escape ':' the way the backoffice's encodeURIComponent does (url.PathEscape leaves ':' alone).
	resolve := func(token, key, note string) (int, string) {
		return do("POST", "/sync-review-items/"+strings.ReplaceAll(key, ":", "%3A")+"/resolve", token, fmt.Sprintf(`{"note":%q}`, note))
	}
	keyA := "devA:00000000-0000-4000-8b00-0000000000a1"

	t.Run("report stores the item with pin removed and nothing resolved", func(t *testing.T) {
		if got := report(tokA, item(keyA, "forbidden", `{"orderNumber":"BSD-G0007","pin":"1234"}`)); len(got) != 0 {
			t.Fatalf("resolved = %+v", got)
		}
		var outlet, payload string
		if err := pool.QueryRow(ctx, `SELECT outlet_id::text, payload::text FROM sync_review_items WHERE idempotency_key=$1`, keyA).Scan(&outlet, &payload); err != nil {
			t.Fatal(err)
		}
		if outlet != outletA || strings.Contains(payload, "pin") {
			t.Fatalf("outlet=%s payload=%s", outlet, payload)
		}
	})

	t.Run("NUL characters are stored stripped", func(t *testing.T) {
		report(tokA,
			`{"idempotencyKey":"devA:nul","type":"order","reviewReason":"a\u0000b","clientCreatedAt":"2026-10-12T03:00:00Z","payload":{"note":"x\u0000y"}}`,
			`{"idempotencyKey":"devA:surrogate","type":"order","clientCreatedAt":"2026-10-12T03:00:00Z","payload":{"n":"\ud83d"}}`)
		var reason, payload string
		if err := pool.QueryRow(ctx, `SELECT review_reason, payload->>'note' FROM sync_review_items WHERE idempotency_key='devA:nul'`).Scan(&reason, &payload); err != nil {
			t.Fatal(err)
		}
		if reason != "ab" || payload != "xy" {
			t.Fatalf("reason=%q note=%q", reason, payload)
		}
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM sync_review_items WHERE idempotency_key='devA:surrogate'`).Scan(&n); err != nil || n != 1 {
			t.Fatalf("surrogate item missing: n=%d err=%v", n, err)
		}
	})

	t.Run("another outlet cannot overwrite or learn the item", func(t *testing.T) {
		report(tokB, item(keyA, "rejected", `{}`))
		var code string
		if err := pool.QueryRow(ctx, `SELECT review_code FROM sync_review_items WHERE idempotency_key=$1`, keyA).Scan(&code); err != nil || code != "forbidden" {
			t.Fatalf("code=%q err=%v", code, err)
		}
	})

	// Runs before the appliedOnServer subtest adds three more open items.
	t.Run("list needs the permission", func(t *testing.T) {
		if code, _ := do("GET", "/sync-review-items", tokA, ""); code != 403 {
			t.Fatalf("cashier list = %d", code)
		}
		code, body := do("GET", "/sync-review-items?status=open", tokHO, "")
		var out struct {
			Data      []read.SyncReviewItem `json:"data"`
			Meta      struct{ Total int }   `json:"meta"`
			OpenCount int                   `json:"openCount"`
		}
		if code != 200 || json.Unmarshal([]byte(body), &out) != nil || out.OpenCount != 3 || out.Meta.Total != 3 {
			t.Fatalf("list: %d %s", code, body)
		}
	})

	t.Run("resolve with an escaped key, then the tablet learns it", func(t *testing.T) {
		if code, body := resolve(tokHO, keyA, "  refund manual sudah dibuat  "); code != 200 || !strings.Contains(body, `"note":"refund manual sudah dibuat"`) {
			t.Fatalf("resolve: %d %s", code, body)
		}
		got := report(tokA, item(keyA, "forbidden", `{}`))
		if len(got) != 1 || got[0].Key != keyA || got[0].ResolvedByName != "RV head office" {
			t.Fatalf("resolved = %+v", got)
		}
		if len(report(tokB, item(keyA, "forbidden", `{}`))) != 0 {
			t.Fatal("other outlet learned the resolution")
		}
	})

	t.Run("resolve twice keeps the first note; unknown key is 404; blank note is 400", func(t *testing.T) {
		if code, body := resolve(tokHO, keyA, "second"); code != 200 || !strings.Contains(body, "refund manual sudah dibuat") {
			t.Fatalf("second resolve: %d %s", code, body)
		}
		if code, _ := resolve(tokHO, "devA:missing", "x"); code != 404 {
			t.Fatalf("unknown key = %d", code)
		}
		if code, _ := resolve(tokHO, keyA, "   "); code != 400 {
			t.Fatalf("blank note = %d", code)
		}
	})

	t.Run("re-reporting a resolved item never reopens it", func(t *testing.T) {
		report(tokA, item(keyA, "forbidden", `{}`))
		var open int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM sync_review_items WHERE idempotency_key=$1 AND resolved_at IS NULL`, keyA).Scan(&open); err != nil || open != 0 {
			t.Fatalf("reopened: open=%d err=%v", open, err)
		}
	})

	t.Run("appliedOnServer covers receipts, orders and transfer receives", func(t *testing.T) {
		applied := func(key string) bool {
			t.Helper()
			_, body := do("GET", "/sync-review-items?status=open&limit=200", tokHO, "")
			var out struct {
				Data []read.SyncReviewItem `json:"data"`
			}
			if err := json.Unmarshal([]byte(body), &out); err != nil {
				t.Fatal(err)
			}
			for _, it := range out.Data {
				if it.Key == key {
					return it.AppliedOnServer
				}
			}
			t.Fatalf("%s not listed: %s", key, body)
			return false
		}
		report(tokA,
			`{"idempotencyKey":"devA:refund-ok","type":"refund","clientCreatedAt":"2026-10-12T03:00:00Z","payload":{}}`,
			`{"idempotencyKey":"devA:order-ok","type":"order","clientCreatedAt":"2026-10-12T03:00:00Z","payload":{}}`,
			`{"idempotencyKey":"devA:trf-ok","type":"transfer_receive","clientCreatedAt":"2026-10-12T03:00:00Z","payload":{}}`)
		for _, k := range []string{"devA:refund-ok", "devA:order-ok", "devA:trf-ok"} {
			if applied(k) {
				t.Fatalf("%s applied before any server record", k)
			}
		}
		exec(`INSERT INTO operation_receipts(idempotency_key,op_type,scope,fingerprint,outcome) VALUES('devA:refund-ok','refund',$1,'f','{}')`, outletA)
		sale("devA:order-ok", outletA)
		exec(`INSERT INTO transfers(source_outlet_id,dest_outlet_id,status,received_idempotency_key) VALUES($1,$2,'completed','devA:trf-ok')`, outletB, outletA)
		for _, k := range []string{"devA:refund-ok", "devA:order-ok", "devA:trf-ok"} {
			if !applied(k) {
				t.Fatalf("%s not flagged applied", k)
			}
		}
	})

	t.Run("one badly typed item is skipped, the valid one is stored", func(t *testing.T) {
		keyGood := "devA:00000000-0000-4000-8b00-0000000000a9"
		keyBad := "devA:00000000-0000-4000-8b00-0000000000aa"
		bad := fmt.Sprintf(`{"idempotencyKey":%q,"type":"refund","reviewCode":"forbidden","clientCreatedAt":12345,"payload":{}}`, keyBad)
		report(tokA, bad, item(keyGood, "forbidden", `{}`))
		var n int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM sync_review_items WHERE idempotency_key=ANY($1)`, []string{keyGood, keyBad}).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != 1 {
			t.Fatalf("stored %d of the two items, want only the valid one", n)
		}
	})

	t.Run("bad batch sizes are 400", func(t *testing.T) {
		if code, _ := do("POST", "/sync/review-items", tokA, `{"items":[]}`); code != 400 {
			t.Fatalf("empty = %d", code)
		}
	})

	// From here on: an entry whose item is on the server closes itself.
	const appliedNote = "Sudah masuk ke server lewat kirim ulang."
	send := func(token, itemType, key, payload string) (status, errCode string) {
		t.Helper()
		code, body := do("POST", "/sync/batch", token, fmt.Sprintf(`{"items":[{"type":%q,"idempotencyKey":%q,"payload":%s}]}`, itemType, key, payload))
		var out struct {
			Data syncpkg.BatchResult `json:"data"`
		}
		if code != 200 || json.Unmarshal([]byte(body), &out) != nil || len(out.Data.Results) != 1 {
			t.Fatalf("batch: %d %s", code, body)
		}
		return out.Data.Results[0].Status, out.Data.Results[0].Code
	}
	type closing struct {
		at       *time.Time
		by, note string
	}
	closed := func(key string) closing {
		t.Helper()
		var c closing
		if err := pool.QueryRow(ctx, `SELECT resolved_at, COALESCE(resolved_by::text,''), COALESCE(resolution_note,'')
			FROM sync_review_items WHERE idempotency_key=$1`, key).Scan(&c.at, &c.by, &c.note); err != nil {
			t.Fatal(err)
		}
		return c
	}
	const openShift = `{"startingCash":0,"outletName":"RV outlet A"}`

	t.Run("an item sent again and stored closes its own entry, once", func(t *testing.T) {
		const key = "devA:shift-late"
		// No review code: an item parked by attempt counting.
		report(tokA, `{"idempotencyKey":"devA:shift-late","type":"shift_open","clientCreatedAt":"2026-10-12T03:00:00Z","payload":{}}`)
		if status, code := send(tokA, "shift_open", key, openShift); status != "ok" {
			t.Fatalf("send = %s %s", status, code)
		}
		first := closed(key)
		if first.at == nil || first.by != cashierA || first.note != appliedNote {
			t.Fatalf("entry = %+v", first)
		}
		if status, code := send(tokA, "shift_open", key, openShift); status == "error" {
			t.Fatalf("send again = %s %s", status, code)
		}
		if again := closed(key); again.at == nil || !again.at.Equal(*first.at) {
			t.Fatalf("closed again: %v then %v", first.at, again.at)
		}
	})

	t.Run("a refused item stays open", func(t *testing.T) {
		const key = "devA:refund-denied"
		report(tokA, item(key, "forbidden", `{}`))
		if status, code := send(tokA, "refund", key, `{"orderId":"00000000-0000-4000-8b00-0000000000ff","reason":"x"}`); status != "error" || code != "forbidden" {
			t.Fatalf("send = %s %s", status, code)
		}
		if got := closed(key); got.at != nil {
			t.Fatalf("closed: %+v", got)
		}
	})

	t.Run("a report that arrives after the item is stored is closed and answered", func(t *testing.T) {
		const key = "devA:reported-late"
		sale(key, outletA)
		got := report(tokA, typed("order", key, "rejected"))
		if len(got) != 1 || got[0].Key != key || got[0].Note != appliedNote || got[0].ResolvedByName != "RV cashier A" {
			t.Fatalf("resolved = %+v", got)
		}
	})

	t.Run("another outlet neither closes nor learns a stored item", func(t *testing.T) {
		const key = "devA:other-outlet"
		report(tokA, typed("order", key, "rejected"))
		sale(key, outletA)
		if got := report(tokB, typed("order", key, "rejected")); len(got) != 0 {
			t.Fatalf("resolved = %+v", got)
		}
		if got := closed(key); got.at != nil {
			t.Fatalf("closed: %+v", got)
		}
	})

	// The key is known, but the parked content differs from what was stored: a person has to look.
	t.Run("a key conflict is never closed by itself", func(t *testing.T) {
		const refund = "devA:refund-conflict"
		exec(`INSERT INTO operation_receipts(idempotency_key,op_type,scope,fingerprint,outcome) VALUES($1,'refund',$2,'f','{}')`, refund, outletA)
		if got := report(tokA, item(refund, "key_conflict", `{}`)); len(got) != 0 {
			t.Fatalf("resolved = %+v", got)
		}
		if got := closed(refund); got.at != nil {
			t.Fatalf("closed by the report: %+v", got)
		}
		const shift = "devA:shift-conflict"
		report(tokB, item(shift, "key_conflict", `{}`))
		if status, code := send(tokB, "shift_open", shift, `{"startingCash":0,"outletName":"RV outlet B"}`); status != "ok" {
			t.Fatalf("send = %s %s", status, code)
		}
		if got := closed(shift); got.at != nil {
			t.Fatalf("closed by the batch: %+v", got)
		}
	})

	// The tablet drops a parked item it is told is resolved, so another item under the same key proves nothing.
	t.Run("only an item of the same kind at the same outlet closes an entry", func(t *testing.T) {
		const trf = "00000000-0000-4000-8b00-0000000000c1"
		cases := []struct {
			name, itemType, key string
			store               func(key string)
		}{
			{"refund, a sale stored", "refund", "devA:k-refund-sale", func(k string) { sale(k, outletA) }},
			{"void, a sale stored", "void", "devA:k-void-sale", func(k string) { sale(k, outletA) }},
			{"void, a refund stored", "void", "devA:k-void-refund", func(k string) { receipt(k, "refund", outletA) }},
			{"sale, a refund stored", "order", "devA:k-sale-refund", func(k string) { receipt(k, "refund", outletA) }},
			{"refund at another outlet", "refund", "devA:k-refund-b", func(k string) { receipt(k, "refund", outletB) }},
			{"sale at another outlet", "order", "devA:k-sale-b", func(k string) { sale(k, outletB) }},
			{"transfer receive, a sale stored", "transfer_receive", "devA:k-trf-sale", func(k string) { sale(k, outletA) }},
			{"transfer received at another outlet", "transfer_receive", "devA:k-trf-b", func(k string) {
				exec(`INSERT INTO transfers(source_outlet_id,dest_outlet_id,status,received_idempotency_key) VALUES($1,$2,'completed',$3)`, outletA, outletB, k)
			}},
			{"refund, a transfer received", "refund", "devA:k-refund-trf", func(k string) {
				exec(`INSERT INTO transfers(source_outlet_id,dest_outlet_id,status,received_idempotency_key) VALUES($1,$2,'completed',$3)`, outletB, outletA, k)
			}},
			{"transfer count asked for at another outlet", "transfer_receive", "devA:k-trf-request-b", func(k string) {
				const other = "00000000-0000-4000-8b00-0000000000c2"
				exec(`INSERT INTO transfers(id,source_outlet_id,dest_outlet_id,status) VALUES($1,$2,$3,'completed')`, other, outletA, outletB)
				exec(`INSERT INTO transfer_receive_requests(transfer_id,items,discrepancy_reason,received_via,idempotency_key,requested_by)
					VALUES($1,'[]','x','pos',$2,$3)`, other, k, cashierA)
			}},
		}
		for _, c := range cases {
			report(tokA, typed(c.itemType, c.key, "forbidden"))
			c.store(c.key)
			if got := report(tokA, typed(c.itemType, c.key, "forbidden")); len(got) != 0 || closed(c.key).at != nil {
				t.Errorf("%s: closed: %+v", c.name, got)
			}
		}
		for _, c := range []struct {
			name, itemType, key string
			store               func(key string)
		}{
			{"sale", "order", "devA:ok-sale", func(k string) { sale(k, outletA) }},
			{"refund", "refund", "devA:ok-refund", func(k string) { receipt(k, "refund", outletA) }},
			{"void", "void", "devA:ok-void", func(k string) { receipt(k, "void", outletA) }},
			{"transfer receive", "transfer_receive", "devA:ok-trf", func(k string) {
				exec(`INSERT INTO transfers(source_outlet_id,dest_outlet_id,status,received_idempotency_key) VALUES($1,$2,'completed',$3)`, outletB, outletA, k)
			}},
			// A later receipt replaced the transfer's key: the count is under its request's key only.
			{"transfer count kept for approval", "transfer_receive", "devA:ok-trf-request", func(k string) {
				exec(`INSERT INTO transfers(id,source_outlet_id,dest_outlet_id,status) VALUES($1,$2,$3,'completed')`, trf, outletB, outletA)
				exec(`INSERT INTO transfer_receive_requests(transfer_id,items,discrepancy_reason,received_via,idempotency_key,requested_by)
					VALUES($1,'[]','x','pos',$2,$3)`, trf, k, cashierA)
			}},
		} {
			report(tokA, typed(c.itemType, c.key, "forbidden"))
			c.store(c.key)
			if got := report(tokA, typed(c.itemType, c.key, "forbidden")); len(got) != 1 {
				t.Errorf("%s: not closed: %+v", c.name, got)
			}
		}
		// Stored for the outlet the item was captured at, reported from a tablet now set to another one.
		const moved = "devA:ok-moved"
		sale(moved, outletA)
		got := report(tokB, fmt.Sprintf(`{"idempotencyKey":%q,"type":"order","capturedOutletId":%q,"clientCreatedAt":"2026-10-12T03:00:00Z","payload":%s}`, moved, outletA, salePayload(moved)))
		if len(got) != 1 {
			t.Errorf("captured outlet: not closed: %+v", got)
		}
	})

	t.Run("a batch item closes no entry of another kind or outlet", func(t *testing.T) {
		const kind = "devA:batch-kind"
		report(tokA, item(kind, "forbidden", `{}`))
		if status, code := send(tokA, "customer_create", kind, `{"customerId":"00000000-0000-4000-8b00-0000000000d1","name":"RV pelanggan","phone":"081200000001"}`); status != "ok" {
			t.Fatalf("send = %s %s", status, code)
		}
		if got := closed(kind); got.at != nil {
			t.Fatalf("closed by another kind: %+v", got)
		}
		const outlet = "devA:batch-outlet"
		report(tokA, typed("customer_create", outlet, "forbidden"))
		if status, code := send(tokB, "customer_create", outlet, `{"customerId":"00000000-0000-4000-8b00-0000000000d2","name":"RV pelanggan B","phone":"081200000002"}`); status != "ok" {
			t.Fatalf("send = %s %s", status, code)
		}
		if got := closed(outlet); got.at != nil {
			t.Fatalf("closed by another outlet: %+v", got)
		}
	})

	t.Run("an item answered with an error closes nothing, even under a stored key", func(t *testing.T) {
		const key = "devA:stored-but-refused"
		report(tokA, typed("shift_open", key, "forbidden"))
		receipt(key, "shift_open", outletA)
		if status, code := send(tokA, "shift_open", key, openShift); status != "error" || code != "key_conflict" {
			t.Fatalf("send = %s %s", status, code)
		}
		if got := closed(key); got.at != nil {
			t.Fatalf("closed: %+v", got)
		}
	})

	t.Run("a reported key conflict stays one", func(t *testing.T) {
		const key = "devA:conflict-kept"
		receipt(key, "refund", outletA)
		report(tokA, item(key, "key_conflict", `{}`))
		for _, later := range []string{
			item(key, "forbidden", `{}`),
			strings.Replace(item(key, "key_conflict", `{}`), `"denied"`, `"lain"`, 1),
			`{"idempotencyKey":"devA:conflict-kept","type":"refund","clientCreatedAt":"2026-10-12T03:00:00Z","payload":{}}`,
		} {
			if got := report(tokA, later); len(got) != 0 || closed(key).at != nil {
				t.Fatalf("closed: %+v", got)
			}
		}
		var code, reason string
		if err := pool.QueryRow(ctx, `SELECT review_code, review_reason FROM sync_review_items WHERE idempotency_key=$1`, key).Scan(&code, &reason); err != nil || code != "key_conflict" || reason != "denied" {
			t.Fatalf("code=%q reason=%q err=%v", code, reason, err)
		}
	})
}

// saleUUID is the order uuid of the stored sale under a key.
func saleUUID(key string) string { return uuid.NewSHA1(uuid.Nil, []byte(key)).String() }
