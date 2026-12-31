package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/cache"
	"github.com/mandalika/pos-backend/internal/config"
	mw "github.com/mandalika/pos-backend/internal/middleware"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/service"
	syncpkg "github.com/mandalika/pos-backend/internal/sync"
	"github.com/mandalika/pos-backend/internal/write"
)

// Gate SF (isolated cluster, MANDALIKA_SF_TEST_DSN, port 26519): a repeated sale number is answered
// by what the sale contains. The direct route refuses other contents; the tablet queue answers
// duplicate and head office gets the differing sale in Tinjauan Sinkron. Nothing is sold twice.

const sfRefusal = `"kunci idempotensi sudah dipakai untuk operasi lain"`

type sfEnv struct {
	*spEnv
	rd *read.Repo
}

func newSFEnv(t *testing.T, ctx context.Context, pool *pgxpool.Pool) *sfEnv {
	rd, wr, svc := read.New(pool), write.New(pool), service.NewOrderService(pool)
	secret := []byte("SF-INTEGRATION-SYNTHETIC-KEY-0123456789")
	eng := syncpkg.New(pool, rd, svc, wr)
	eng.ContactKey = syncpkg.DeriveContactKey(secret)
	h := New(rd, nil, auth.NewStore(pool), wr, svc, eng, nil)
	mr := miniredis.RunT(t)
	rc := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = rc.Close() })
	cached := New(rd, cache.NewFromClient(rc), auth.NewStore(pool), wr, svc, eng, nil)
	router := chi.NewRouter()
	router.Use(mw.RequireAuth(&config.Config{AccessSecret: secret}))
	router.Post("/sync/batch", h.SyncBatch)
	router.Post("/sync/review-items", h.ReportSyncReviewItems)
	router.Get("/sync-review-items", h.ListSyncReviewItems)
	router.Post("/sync-review-items/{key}/resolve", h.ResolveSyncReviewItem)
	router.Post("/orders", h.CreateOrder)
	router.Post("/cached/orders", cached.CreateOrder)
	e := &sfEnv{rd: rd, spEnv: &spEnv{t: t, ctx: ctx, pool: pool, svc: svc, router: router, secret: secret,
		device: "00000000-0000-4000-8f77-0000000000d1", n: map[string]int{}}}
	e.adminAll = e.issue(e.nextID("0c00"), "admin", "", "resolve_sync_review")
	return e
}

// state is everything a sale moves. Equal before and after means nothing was sold.
func (e *sfEnv) state() string {
	e.t.Helper()
	var parts []string
	for _, table := range []string{"orders", "order_items", "order_tenders", "outlet_variant_stock", "stock_movements", "point_transactions", "processed_keys"} {
		var s string
		if err := e.pool.QueryRow(e.ctx, `SELECT `+"'"+table+"'"+`||':'||count(*)||':'||md5(coalesce(string_agg(t::text, ',' ORDER BY t::text),'')) FROM `+table+` t`).Scan(&s); err != nil {
			e.t.Fatal(err)
		}
		parts = append(parts, s)
	}
	return strings.Join(parts, " ")
}

func (e *sfEnv) unchanged(before, label string) {
	e.t.Helper()
	if after := e.state(); after != before {
		e.t.Fatalf("%s moved something:\n before %s\n after  %s", label, before, after)
	}
}

// sold is a sale body of two pieces at 100000, with the total the tablet quoted.
func (e *sfEnv) sold(pid string) map[string]any {
	p := e.salePayload(pid, "cash", 200000, 200000, 2, nil)
	p["quotedTotal"] = 200000
	return p
}

// other is the same order uuid with three pieces.
func other(p map[string]any) map[string]any {
	q := maps.Clone(p)
	item := maps.Clone(p["items"].([]map[string]any)[0])
	item["quantity"], item["subtotal"] = 3, 300000
	q["items"], q["amountPaid"], q["quotedTotal"] = []map[string]any{item}, 300000, 300000
	return q
}

// post sends a sale to the direct route and returns the status, the order id and the error text.
func (e *sfEnv) post(path string, o spOutlet, p map[string]any, key string) (int, string, string) {
	e.t.Helper()
	code, raw := e.callH("POST", path, o.tok, p, map[string]string{"Idempotency-Key": key})
	var out struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
		Error json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		e.t.Fatalf("%d %s", code, raw)
	}
	return code, out.Data.ID, string(out.Error)
}

func (e *sfEnv) created(o spOutlet, p map[string]any, key string) string {
	e.t.Helper()
	code, id, msg := e.post("/orders", o, p, key)
	if code != 201 || id == "" {
		e.t.Fatalf("direct sale: %d %q %s", code, id, msg)
	}
	return id
}

func (e *sfEnv) refused(path string, o spOutlet, p map[string]any, key, label string) {
	e.t.Helper()
	before := e.state()
	code, id, msg := e.post(path, o, p, key)
	if code != 409 || id != "" || msg != sfRefusal {
		e.t.Fatalf("%s: want 409 %s, got %d %q %s", label, sfRefusal, code, id, msg)
	}
	e.unchanged(before, label)
}

// queue sends an order item and wants the status and order id, with nothing sold.
func (e *sfEnv) queue(o spOutlet, key string, p map[string]any, wantID, label string) {
	e.t.Helper()
	before := e.state()
	res := e.batchItem(o, "order", key, p, "")
	if res["status"] != "duplicate" || res["orderId"] != wantID {
		e.t.Fatalf("%s: want duplicate %s, got %v", label, wantID, res)
	}
	e.unchanged(before, label)
}

// entries counts the review entries of an item key, its own and the differing sales'.
func (e *sfEnv) entries(key string) int64 {
	e.t.Helper()
	return e.num(`SELECT count(*) FROM sync_review_items WHERE idempotency_key LIKE $1||':%'`, key)
}

func (e *sfEnv) open(key string) int64 {
	e.t.Helper()
	return e.num(`SELECT count(*) FROM sync_review_items WHERE (idempotency_key=$1 OR idempotency_key LIKE $1||':%') AND resolved_at IS NULL`, key)
}

func (e *sfEnv) report(o spOutlet, key string, p map[string]any) {
	e.t.Helper()
	item := map[string]any{"idempotencyKey": key, "type": "order", "reviewCode": "rejected", "clientCreatedAt": "2026-10-12T03:00:00Z", "payload": p}
	if code, raw := e.call("POST", "/sync/review-items", o.tok, map[string]any{"items": []any{item}}); code != 200 {
		e.t.Fatalf("report: %d %s", code, raw)
	}
}

// listed wants what head office reads about the sale stored under the entry's key.
func (e *sfEnv) listed(o spOutlet, key string, onServer, otherVersion bool, label string) {
	e.t.Helper()
	for _, status := range []string{"open", "resolved"} {
		items, _, err := e.rd.SyncReviewItems(e.ctx, read.SyncReviewFilter{OutletID: o.id, Status: status, Limit: 200}, syncpkg.ListedSale)
		if err != nil {
			e.t.Fatal(err)
		}
		for _, it := range items {
			if it.Key != key {
				continue
			}
			if it.AppliedOnServer != onServer || it.OtherVersionOnServer != otherVersion {
				e.t.Fatalf("%s: appliedOnServer=%v otherVersionOnServer=%v", label, it.AppliedOnServer, it.OtherVersionOnServer)
			}
			return
		}
	}
	e.t.Fatalf("%s: entry not listed", label)
}

func TestSaleFingerprintPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "SF", 26519)
	e := newSFEnv(t, ctx, pool)
	o := e.newOutlet()
	pid := e.newProduct(o, 100000)
	sub := func(name string, f func()) {
		t.Run(name, func(t *testing.T) { e.t = t; f() })
	}

	sub("direct repeat and other contents", func() {
		p, key := e.sold(pid), e.newKey("direct")
		id := e.created(o, p, key)
		before := e.state()
		if again := e.created(o, p, key); again != id {
			e.t.Fatalf("repeat answered %s, want %s", again, id)
		}
		e.unchanged(before, "identical repeat")
		changes := map[string]func(q map[string]any, item map[string]any){
			"quantity": func(q, it map[string]any) { it["quantity"] = 3 },
			"price":    func(q, it map[string]any) { it["price"] = 90000 },
			"payment":  func(q, it map[string]any) { q["paymentMethod"] = "qris" },
			"gift":     func(q, it map[string]any) { it["isReward"] = true },
			"promo":    func(q, it map[string]any) { q["promotionIds"] = []string{e.nextID("1200")} },
		}
		for name, change := range changes {
			q := maps.Clone(p)
			item := maps.Clone(p["items"].([]map[string]any)[0])
			q["items"] = []map[string]any{item}
			change(q, item)
			e.refused("/orders", o, q, key, name)
		}
	})

	sub("the cache answers nothing by the key alone", func() {
		p, key := e.sold(pid), e.newKey("cached")
		code, id, msg := e.post("/cached/orders", o, p, key)
		if code != 201 {
			e.t.Fatalf("%d %s", code, msg)
		}
		if code, again, _ := e.post("/cached/orders", o, p, key); code != 201 || again != id {
			e.t.Fatalf("repeat: %d %s", code, again)
		}
		e.refused("/cached/orders", o, other(p), key, "other contents")
	})

	sub("direct same key at another outlet", func() {
		p, key := e.sold(pid), e.newKey("outlet")
		e.created(o, p, key)
		e.refused("/orders", e.newOutlet(), p, key, "other outlet")
	})

	sub("queue keeps the differing sale for head office", func() {
		x := e.newOutlet()
		xp := e.newProduct(x, 100000)
		p, key := e.sold(xp), e.newKey("queue")
		id, _ := e.batchItem(x, "order", key, p, "")["orderId"].(string)
		e.queue(x, key, other(p), id, "other contents")
		var reason, payload, owner, number string
		if err := e.pool.QueryRow(e.ctx, `SELECT review_reason, payload::text, COALESCE(owner_user_id::text,''), (SELECT order_number FROM orders WHERE id=$2)
			FROM sync_review_items WHERE idempotency_key LIKE $1||':%' AND review_code='key_conflict' AND resolved_at IS NULL`, key, id).Scan(&reason, &payload, &owner, &number); err != nil {
			e.t.Fatal(err)
		}
		if !strings.Contains(reason, "struk "+number+" (total Rp200.000, ") || !strings.Contains(payload, `"quantity": 3`) || owner != x.user {
			e.t.Fatalf("entry: owner=%s reason=%s payload=%s", owner, reason, payload)
		}
		items, _, err := e.rd.SyncReviewItems(e.ctx, read.SyncReviewFilter{OutletID: x.id, Status: "open", Limit: 50}, syncpkg.ListedSale)
		if err != nil || len(items) != 1 || items[0].AppliedOnServer {
			e.t.Fatalf("list: %+v %v", items, err)
		}
		ready, err := e.rd.CountReadiness(e.ctx, x.id, time.Now())
		if err != nil || ready.WaitingReviewSales != 1 {
			e.t.Fatalf("count readiness: %+v %v", ready, err)
		}
		e.queue(x, key, other(p), id, "sent again")
		if e.entries(key) != 1 {
			e.t.Fatalf("entries = %d, want 1", e.entries(key))
		}
		var entry string
		if err := e.pool.QueryRow(e.ctx, `SELECT idempotency_key FROM sync_review_items WHERE idempotency_key LIKE $1||':%'`, key).Scan(&entry); err != nil {
			e.t.Fatal(err)
		}
		if code, raw := e.call("POST", "/sync-review-items/"+strings.ReplaceAll(entry, ":", "%3A")+"/resolve", e.adminAll, map[string]any{"note": "diperiksa"}); code != 200 {
			e.t.Fatalf("resolve: %d %s", code, raw)
		}
		e.queue(x, key, other(p), id, "sent after closing")
		if e.entries(key) != 1 || e.open(key) != 0 {
			e.t.Fatalf("closed entry came back: %d entries, %d open", e.entries(key), e.open(key))
		}
	})

	sub("the same sale by both routes", func() {
		p, key := e.sold(pid), e.newKey("both")
		id := e.created(o, p, key)
		e.queue(o, key, p, id, "direct then queue")
		q, key2 := e.sold(pid), e.newKey("both")
		id2, _ := e.batchItem(o, "order", key2, q, "")["orderId"].(string)
		before := e.state()
		if got := e.created(o, q, key2); got != id2 {
			e.t.Fatalf("queue then direct: %s, want %s", got, id2)
		}
		e.unchanged(before, "queue then direct")
		if e.entries(key)+e.entries(key2) != 0 {
			e.t.Fatal("the same sale made an entry")
		}
	})

	sub("same order uuid under another key", func() {
		p, key := e.sold(pid), e.newKey("uuid")
		id := e.created(o, p, key)
		before := e.state()
		if got := e.created(o, p, e.newKey("uuid")); got != id {
			e.t.Fatalf("same contents: %s, want %s", got, id)
		}
		e.unchanged(before, "same contents")
		e.refused("/orders", o, other(p), e.newKey("uuid"), "other contents")
		k2 := e.newKey("uuid")
		res := e.batchItem(o, "order", k2, p, "")
		if (res["status"] != "duplicate" && res["status"] != "ok") || res["orderId"] != id || e.entries(k2) != 0 {
			e.t.Fatalf("queue, same contents: %v", res)
		}
		k3 := e.newKey("uuid")
		e.queue(o, k3, other(p), id, "queue, other contents")
		if e.entries(k3) != 1 {
			e.t.Fatalf("entries = %d", e.entries(k3))
		}
	})

	sub("a sale stored without a description is not compared", func() {
		p, key := e.sold(pid), e.newKey("old")
		id := e.created(o, p, key)
		e.exec(`UPDATE processed_keys SET sale_fingerprint=NULL WHERE idempotency_key=$1`, key)
		before := e.state()
		if got := e.created(o, other(p), key); got != id {
			e.t.Fatalf("direct: %s", got)
		}
		e.unchanged(before, "direct")
		e.queue(o, key, other(p), id, "queue")
		if e.entries(key) != 0 {
			e.t.Fatal("an old sale made an entry")
		}
		code, _, msg := e.post("/orders", o, other(p), e.newKey("old"))
		if code != 409 || msg == sfRefusal {
			e.t.Fatalf("other key: want busy, got %d %s", code, msg)
		}
		e.unchanged(before, "other key")
	})

	sub("parallel sends", func() {
		for _, route := range []string{"direct", "queue"} {
			for _, mixed := range []bool{false, true} {
				x := e.newOutlet()
				xp := e.newProduct(x, 100000)
				key := e.newKey("race")
				bodies := []map[string]any{e.sold(xp)}
				bodies = append(bodies, bodies[0])
				if mixed {
					bodies[1] = other(bodies[0])
				}
				type answer struct {
					body    int
					ok      bool
					refused bool
					id, raw string
				}
				answers := make([]answer, 8)
				var wg sync.WaitGroup
				start := make(chan struct{})
				for i := range answers {
					wg.Add(1)
					go func() {
						defer wg.Done()
						<-start
						a := answer{body: i % 2}
						if route == "direct" {
							code, id, msg := e.post("/orders", x, bodies[a.body], key)
							a.ok, a.refused, a.id, a.raw = code == 201, code == 409 && msg == sfRefusal, id, fmt.Sprintf("%d %s", code, msg)
						} else {
							res := e.batchItem(x, "order", key, bodies[a.body], "")
							a.ok = res["status"] == "ok" || res["status"] == "duplicate"
							a.id, _ = res["orderId"].(string)
							a.raw = fmt.Sprint(res)
						}
						answers[i] = a
					}()
				}
				close(start)
				wg.Wait()
				label := fmt.Sprintf("%s mixed=%v", route, mixed)
				if n := e.num(`SELECT count(*) FROM orders WHERE outlet_id=$1`, x.id); n != 1 {
					e.t.Fatalf("%s: %d orders", label, n)
				}
				var id string
				var quantity int
				if err := e.pool.QueryRow(e.ctx, `SELECT o.id::text, i.quantity FROM orders o JOIN order_items i ON i.order_id=o.id WHERE o.outlet_id=$1`, x.id).Scan(&id, &quantity); err != nil {
					e.t.Fatal(err)
				}
				won := 0
				if quantity == 3 {
					won = 1
				}
				for _, a := range answers {
					same := !mixed || a.body == won
					switch {
					case same && a.ok && a.id == id:
					case !same && route == "direct" && a.refused:
					case !same && route == "queue" && a.ok && a.id == id:
					default:
						e.t.Fatalf("%s: body %d (stored %d): %s", label, a.body, won, a.raw)
					}
				}
				want := int64(0)
				if mixed && route == "queue" {
					want = 1
				}
				if got := e.entries(key); got != want {
					e.t.Fatalf("%s: %d entries, want %d", label, got, want)
				}
			}
		}
	})

	sub("refused items are compared too", func() {
		over := syncpkg.OfflineCap + time.Hour
		second := o
		second.user = e.nextID("0b00")
		e.exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id) VALUES($1,'sf-second@example.invalid','x','SF cashier','cashier',$2)`, second.user, o.id)
		second.tok = e.issue(second.user, "cashier", o.id, "create_order")
		send := func(token string, key string, p map[string]any, offline time.Duration) map[string]any {
			e.t.Helper()
			item := map[string]any{"type": "order", "idempotencyKey": key, "payload": p, "envelope": map[string]any{"v": 1, "outletId": o.id,
				"userId": o.user, "deviceId": e.device, "capturedAt": time.Now().UTC().Format(time.RFC3339Nano), "offlineMs": offline.Milliseconds()}}
			code, raw := e.call("POST", "/sync/batch", token, map[string]any{"items": []any{item}})
			var out struct {
				Data struct {
					Results []map[string]any `json:"results"`
				} `json:"data"`
			}
			if code != 200 || json.Unmarshal(raw, &out) != nil || len(out.Data.Results) != 1 {
				e.t.Fatalf("batch %d %s", code, raw)
			}
			return out.Data.Results[0]
		}
		late, lateKey := e.sold(pid), e.newKey("late")
		if res := send(o.tok, lateKey, late, over); res["code"] != "offline_expired" {
			e.t.Fatalf("over the limit: %v", res)
		}
		first := send(o.tok, lateKey, late, time.Hour)
		if first["status"] != "ok" {
			e.t.Fatalf("within the limit: %v", first)
		}
		for name, token := range map[string]string{"over the limit": o.tok, "another account": second.tok} {
			offline := time.Hour
			if token == o.tok {
				offline = over
			}
			before := e.state()
			if res := send(token, lateKey, late, offline); res["status"] != "duplicate" || res["orderId"] != first["orderId"] {
				e.t.Fatalf("%s, same sale: %v", name, res)
			}
			if e.entries(lateKey) != 0 {
				e.t.Fatalf("%s: the same sale made an entry", name)
			}
			e.unchanged(before, name)
		}
		before := e.state()
		if res := send(o.tok, lateKey, other(late), over); res["status"] != "duplicate" || res["orderId"] != first["orderId"] || e.entries(lateKey) != 1 {
			e.t.Fatalf("over the limit, other contents: %v, %d entries", res, e.entries(lateKey))
		}
		e.unchanged(before, "other contents")
		// Another account is not a proven sender: the refusal stands and nothing is written.
		res := send(second.tok, lateKey, other(other(late)), time.Hour)
		if res["code"] != "actor_mismatch" || e.entries(lateKey) != 1 {
			e.t.Fatalf("another account, other contents: %v, %d entries", res, e.entries(lateKey))
		}
		e.unchanged(before, "another account, other contents")
	})

	sub("changing fields and an item without an envelope", func() {
		p, key := e.sold(pid), e.newKey("fields")
		p["orderNumber"], p["clientCreatedAt"] = "SF-1", "2026-10-12T03:00:00Z"
		id, _ := e.batchItem(o, "order", key, p, "")["orderId"].(string)
		q := maps.Clone(p)
		q["orderNumber"], q["clientCreatedAt"], q["shiftId"] = "SF-2", "2026-10-12T03:05:00Z", e.newShift(o)
		q["receiptSnapshot"] = map[string]any{"number": "SF-2"}
		e.queue(o, key, q, id, "new number, time, receipt and shift")
		if e.entries(key) != 0 {
			e.t.Fatal("a changing field made an entry")
		}
		code, raw := e.call("POST", "/sync/batch", o.tok, map[string]any{"items": []any{
			map[string]any{"type": "order", "idempotencyKey": key, "payload": other(p)}}})
		if code != 200 || !strings.Contains(string(raw), `"status":"duplicate"`) {
			e.t.Fatalf("no envelope: %d %s", code, raw)
		}
		if n := e.num(`SELECT count(*) FROM sync_review_items WHERE idempotency_key LIKE $1||':%' AND owner_user_id IS NULL AND outlet_id=$2`, key, o.id); n != 1 {
			e.t.Fatalf("entries without an owner = %d", n)
		}
	})

	sub("an entry under the item key stays open while the contents differ", func() {
		p, key := e.sold(pid), e.newKey("open")
		id := e.created(o, p, key)
		e.report(o, key, other(p))
		if e.open(key) != 1 {
			e.t.Fatal("a report with other contents closed itself")
		}
		e.listed(o, key, false, true, "other contents")
		e.queue(o, key, other(p), id, "queue")
		if e.open(key) != 2 {
			e.t.Fatalf("open = %d, want the reported entry and the differing sale", e.open(key))
		}
		q, key2 := e.sold(pid), e.newKey("open")
		e.created(o, q, key2)
		e.report(o, key2, q)
		if e.open(key2) != 0 {
			e.t.Fatal("a report of the stored sale stayed open")
		}
		// A sale stored before descriptions: the same order uuid and total.
		r, key3 := e.sold(pid), e.newKey("open")
		e.created(o, r, key3)
		e.exec(`UPDATE processed_keys SET sale_fingerprint=NULL WHERE idempotency_key=$1`, key3)
		e.report(o, key3, r)
		if e.open(key3) != 0 {
			e.t.Fatal("a report of an old sale stayed open")
		}
		e.listed(o, key3, true, false, "old sale, same uuid and total")
		s, key4 := e.sold(pid), e.newKey("open")
		e.created(o, s, key4)
		e.exec(`UPDATE processed_keys SET sale_fingerprint=NULL WHERE idempotency_key=$1`, key4)
		e.report(o, key4, other(s))
		e.listed(o, key4, false, true, "old sale, other total")
		// Without a total there is nothing to tell them apart: an old sale stays as it was.
		u, key5 := e.sold(pid), e.newKey("open")
		e.created(o, u, key5)
		e.exec(`UPDATE processed_keys SET sale_fingerprint=NULL WHERE idempotency_key=$1`, key5)
		delete(u, "quotedTotal")
		e.report(o, key5, u)
		e.listed(o, key5, true, false, "old sale, no total")
	})

	sub("a batch closes an entry by what it stores too", func() {
		send := func(key string, p map[string]any, id string) {
			e.t.Helper()
			if res := e.batchItem(o, "order", key, p, ""); res["orderId"] != id {
				e.t.Fatalf("batch: %v", res)
			}
		}
		p, key := e.sold(pid), e.newKey("batch-close")
		id := e.created(o, p, key)
		e.report(o, key, other(p))
		send(key, p, id)
		if e.open(key) != 1 {
			e.t.Fatal("the stored sale sent again closed an entry that holds another one")
		}
		q, key2 := e.sold(pid), e.newKey("batch-close")
		id2 := e.created(o, q, key2)
		e.exec(`UPDATE processed_keys SET sale_fingerprint=NULL WHERE idempotency_key=$1`, key2)
		e.report(o, key2, other(q))
		send(key2, other(q), id2)
		if e.open(key2) != 1 {
			e.t.Fatal("an old sale closed an entry with another total")
		}
		r, key3 := e.sold(pid), e.newKey("batch-close")
		e.report(o, key3, r)
		res := e.batchItem(o, "order", key3, r, "")
		if res["status"] != "ok" || e.open(key3) != 0 {
			e.t.Fatalf("the parked sale sent again left its entry open: %v", res)
		}
	})

	sub("an entry closes by what it stores, not by a later report", func() {
		p, key := e.sold(pid), e.newKey("later")
		e.created(o, p, key)
		e.report(o, key, other(p))
		again := func(typ string, payload map[string]any) {
			item := map[string]any{"idempotencyKey": key, "type": typ, "reviewCode": "rejected", "clientCreatedAt": "2026-10-12T03:00:00Z", "payload": payload}
			if code, raw := e.call("POST", "/sync/review-items", o.tok, map[string]any{"items": []any{item}}); code != 200 {
				e.t.Fatalf("report: %d %s", code, raw)
			}
		}
		again("refund", map[string]any{})
		again("order", p)
		if e.open(key) != 1 {
			e.t.Fatal("a later report closed the entry")
		}
		// An honest sale above the size limit still recognises itself.
		big, key2 := e.sold(pid), e.newKey("big")
		big["receiptSnapshot"] = map[string]any{"text": strings.Repeat("a", write.MaxReviewPayloadBytes)}
		e.created(o, big, key2)
		e.report(o, key2, big)
		if n := e.num(`SELECT count(*) FROM sync_review_items WHERE idempotency_key=$1 AND payload ? 'items' AND resolved_at IS NOT NULL`, key2); n != 1 {
			e.t.Fatalf("large sale: %d closed entries with contents", n)
		}
		// A report under the key the server will use is skipped, and the server's entry is stored.
		q, key3 := e.sold(pid), e.device+":"+e.nextID("1400")
		id := e.created(o, q, key3)
		e.queue(o, key3, other(q), id, "first")
		var entry string
		if err := e.pool.QueryRow(e.ctx, `SELECT idempotency_key FROM sync_review_items WHERE idempotency_key LIKE $1||':%'`, key3).Scan(&entry); err != nil {
			e.t.Fatal(err)
		}
		e.exec(`DELETE FROM sync_review_items WHERE idempotency_key=$1`, entry)
		e.report(o, entry, q)
		if e.entries(key3) != 0 {
			e.t.Fatal("a report took the server's key")
		}
		e.queue(o, key3, other(q), id, "after the report")
		if e.entries(key3) != 1 || e.open(key3) != 1 {
			e.t.Fatalf("server entry: %d, %d open", e.entries(key3), e.open(key3))
		}
	})

	sub("buat pengganti and void with replacement", func() {
		x := e.newOutlet()
		xp := e.newProduct(x, 100000)
		x.tok = e.issue(x.user, "cashier", x.id, "create_order", "void_any", "void_own_shift")
		shift := e.newShift(x)
		sale := func() string {
			p := e.sold(xp)
			p["shiftId"] = shift
			id, _ := e.send(x, "order", p, shift)["orderId"].(string)
			return id
		}
		first := sale()
		if _, err := e.svc.VoidOrder(e.ctx, service.VoidInput{OutletID: x.id, OrderID: first, Reason: service.VoidReasonWrongPayment,
			Mode: service.VoidModeLater, Source: service.VoidSourceBackoffice, UserID: x.user, UserName: "SF", CanVoidAny: true}); err != nil {
			e.t.Fatal(err)
		}
		p, key := e.sold(xp), e.newKey("replace")
		p["replacesOrderId"] = first
		res := e.batchItem(x, "order", key, p, shift)
		id, _ := res["orderId"].(string)
		if res["status"] != "ok" || id == "" {
			e.t.Fatalf("buat pengganti: %v", res)
		}
		e.queue(x, key, p, id, "sent again")
		if e.entries(key) != 0 {
			e.t.Fatal("the same replacement made an entry")
		}
		e.queue(x, key, other(p), id, "other goods")
		if e.entries(key) != 1 {
			e.t.Fatalf("other goods: %d entries", e.entries(key))
		}

		second := sale()
		vkey, uid := e.newKey("void"), e.nextID("1300")
		body := map[string]any{"orderId": second, "reasonCode": "salah_metode_pembayaran", "mode": "replace", "orderUuid": uid, "deviceId": e.device,
			"replacement": e.sold(xp)}
		done := e.batchItem(x, "void", vkey, body, shift)
		if done["status"] != "ok" || done["replacementOrderId"] == nil {
			e.t.Fatalf("void with replacement: %v", done)
		}
		before := e.state()
		again := e.batchItem(x, "void", vkey, body, shift)
		if again["status"] != "ok" || again["replacementOrderId"] != done["replacementOrderId"] || e.entries(vkey) != 0 {
			e.t.Fatalf("void sent again: %v", again)
		}
		e.unchanged(before, "void sent again")
		// A replacement key that already names another sale refuses the void, as a used key always did.
		third := sale()
		vkey2 := e.newKey("void")
		e.created(x, e.sold(xp), vkey2+":replacement")
		body["orderId"], body["orderUuid"] = third, e.nextID("1300")
		before = e.state()
		if res := e.batchItem(x, "void", vkey2, body, shift); res["status"] != "error" || res["code"] != "rejected" || res["error"] != service.ErrVoidReplacementInvalid.Error() {
			e.t.Fatalf("used replacement key: %v", res)
		}
		e.unchanged(before, "used replacement key")

		// Two replacements of one sale under one key, both past the first key lookup before either is stored: the
		// voided sale's row is held until both wait for it. They hold other goods for the same amount, so either one
		// may be stored first.
		fourth := sale()
		if _, err := e.svc.VoidOrder(e.ctx, service.VoidInput{OutletID: x.id, OrderID: fourth, Reason: service.VoidReasonWrongPayment,
			Mode: service.VoidModeLater, Source: service.VoidSourceBackoffice, UserID: x.user, UserName: "SF", CanVoidAny: true}); err != nil {
			e.t.Fatal(err)
		}
		r, rkey := e.sold(xp), e.newKey("replace")
		r["replacesOrderId"] = fourth
		swapped := maps.Clone(r)
		item := maps.Clone(r["items"].([]map[string]any)[0])
		item["productId"] = e.newProduct(x, 100000)
		swapped["items"] = []map[string]any{item}
		hold, err := e.pool.Begin(e.ctx)
		if err != nil {
			e.t.Fatal(err)
		}
		defer func() { _ = hold.Rollback(e.ctx) }()
		if _, err := hold.Exec(e.ctx, `SELECT 1 FROM orders WHERE id=$1 FOR UPDATE`, fourth); err != nil {
			e.t.Fatal(err)
		}
		results := make(chan map[string]any, 2)
		for _, p := range []map[string]any{r, swapped} {
			go func() { results <- e.batchItem(x, "order", rkey, p, shift) }()
		}
		for deadline := time.Now().Add(20 * time.Second); e.num(`SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`) < 2; {
			if time.Now().After(deadline) {
				e.t.Fatal("the two sends never waited together")
			}
			time.Sleep(20 * time.Millisecond)
		}
		if err := hold.Rollback(e.ctx); err != nil {
			e.t.Fatal(err)
		}
		a, b := <-results, <-results
		for _, res := range []map[string]any{a, b} {
			if (res["status"] != "ok" && res["status"] != "duplicate") || res["orderId"] == nil {
				e.t.Fatalf("two replacements at once: %v and %v", a, b)
			}
		}
		if a["orderId"] != b["orderId"] || e.entries(rkey) != 1 || e.num(`SELECT count(*) FROM orders WHERE replaces_order_id=$1`, fourth) != 1 {
			e.t.Fatalf("two replacements at once: %v and %v, %d entries", a, b, e.entries(rkey))
		}
	})
}
