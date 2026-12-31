package handlers

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/config"
	"github.com/mandalika/pos-backend/internal/csvimport"
	"github.com/mandalika/pos-backend/internal/ledger"
	mw "github.com/mandalika/pos-backend/internal/middleware"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/rules"
	"github.com/mandalika/pos-backend/internal/service"
	syncpkg "github.com/mandalika/pos-backend/internal/sync"
	"github.com/mandalika/pos-backend/internal/write"
)

// Stock counts and sales that arrive late (LS). Opt-in only, same isolation contract as the other
// gates. Sales go through POST /sync/batch with a signed contact, so the time of sale on the
// server's clock is under the test's control.
func TestStockCountLateSalesPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "LS", 26502)

	// Subtests share these helpers; failures must target the running subtest.
	cur := t
	sub := func(name string, fn func(t *testing.T)) {
		t.Run(name, func(st *testing.T) {
			prev := cur
			cur = st
			defer func() { cur = prev }()
			fn(st)
		})
	}
	exec := func(sql string, args ...any) {
		cur.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			cur.Fatalf("%s: %v", sql, err)
		}
	}
	count := func(sql string, args ...any) (n int) {
		cur.Helper()
		if err := pool.QueryRow(ctx, sql, args...).Scan(&n); err != nil {
			cur.Fatalf("%s: %v", sql, err)
		}
		return
	}
	str := func(sql string, args ...any) (s string) {
		cur.Helper()
		if err := pool.QueryRow(ctx, sql, args...).Scan(&s); err != nil {
			cur.Fatalf("%s: %v", sql, err)
		}
		return
	}
	const (
		outlet = "00000000-0000-4000-8d00-000000000001"
		user   = "00000000-0000-4000-8d00-000000000002"
		admin  = "00000000-0000-4000-8d00-000000000003"
		device = "lsdev"
	)
	exec(`INSERT INTO outlets(id,name) VALUES($1,'LS outlet')`, outlet)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id) VALUES($1,'ls@example.invalid','x','LS cashier','cashier',$2)`, user, outlet)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role) VALUES($1,'lsa@example.invalid','x','LS admin','admin')`, admin)
	rd, wr, svc := read.New(pool), write.New(pool), service.NewOrderService(pool)
	eng := syncpkg.New(pool, rd, svc, wr)
	secret := []byte("LS-INTEGRATION-SYNTHETIC-KEY-0123456789")
	key := syncpkg.DeriveContactKey(secret)
	eng.ContactKey = key
	h := New(rd, nil, auth.NewStore(pool), wr, svc, eng, nil)
	tok, err := auth.IssueAccess(secret, time.Hour, user, "cashier", outlet, []string{"create_order", "void_any", "process_refund"})
	if err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	authWrap := mw.RequireAuth(&config.Config{AccessSecret: secret})
	router.With(authWrap).Post("/sync/batch", h.SyncBatch)

	// send posts one batch item and returns its result. Safe to call from any goroutine.
	send := func(item map[string]any) (map[string]any, error) {
		raw, err := json.Marshal(map[string]any{"items": []any{item}})
		if err != nil {
			return nil, err
		}
		r := httptest.NewRequest("POST", "/sync/batch", bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+tok)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		var out struct {
			Data struct {
				Results []map[string]any `json:"results"`
			} `json:"data"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 200 || len(out.Data.Results) != 1 {
			return nil, fmt.Errorf("batch: %d %s", w.Code, w.Body.String())
		}
		return out.Data.Results[0], nil
	}
	wantOK := func(item map[string]any) map[string]any {
		cur.Helper()
		res, err := send(item)
		if err != nil {
			cur.Fatal(err)
		}
		if res["status"] != "ok" && res["status"] != "duplicate" {
			cur.Fatalf("want ok, got %v", res)
		}
		return res
	}

	seq := 0
	newProduct := func(stock int) string {
		cur.Helper()
		seq++
		pid := fmt.Sprintf("00000000-0000-4000-8d10-%012d", seq)
		exec(`INSERT INTO products(id,name) VALUES($1,$2)`, pid, fmt.Sprintf("LS product %d", seq))
		exec(`INSERT INTO product_variants(product_id,size,price,stock,sku) VALUES($1,'110ml',100000,0,$2)`, pid, fmt.Sprintf("LS%d", seq))
		exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'110ml',$3)`, outlet, pid, stock)
		return pid
	}
	stockOf := func(pid string) int {
		cur.Helper()
		return count(`SELECT stock FROM outlet_variant_stock WHERE outlet_id=$1 AND product_id=$2`, outlet, pid)
	}

	type soldLine struct {
		pid string
		qty int
	}
	// sale builds one synced sale. ago > 0: sold that long ago on the server's clock (a signed
	// contact and an offline duration). ago == 0: no evidence and no tablet time, so it counts as
	// sold when it arrives. tablet (nil = not sent) is the tablet's own clock.
	sale := func(ago time.Duration, tablet *time.Time, customerID string, lines ...soldLine) map[string]any {
		seq++
		var items []map[string]any
		total := 0
		for _, l := range lines {
			total += 100000 * l.qty
			items = append(items, map[string]any{"productId": l.pid, "productName": "LS product", "variantSize": "110ml", "price": 100000, "quantity": l.qty, "subtotal": 100000 * l.qty})
		}
		p := map[string]any{
			"orderUuid": fmt.Sprintf("00000000-0000-4000-8d20-%012d", seq), "orderNumber": fmt.Sprintf("LS-%d", seq),
			"paymentMethod": "cash", "amountPaid": total, "items": items,
		}
		if customerID != "" {
			p["customerId"] = customerID
		}
		if tablet != nil {
			p["clientCreatedAt"] = tablet.UTC().Format(time.RFC3339Nano)
		}
		env := map[string]any{"v": 1, "outletId": outlet, "userId": user, "deviceId": device, "capturedAt": time.Now().UTC().Format(time.RFC3339Nano)}
		if ago > 0 {
			const offline = 30 * time.Minute
			c := syncpkg.SignContact(key, device, time.Now().Add(-ago-offline))
			env["contact"] = map[string]any{"at": c.At, "sig": c.Sig}
			env["offlineMs"] = offline.Milliseconds()
		}
		return map[string]any{"type": "order", "idempotencyKey": fmt.Sprintf("%s:%d", device, seq), "payload": p, "envelope": env}
	}
	// early is a sale of one product sold 30 minutes ago, before any count of this test.
	early := func(pid string, qty int) map[string]any {
		return sale(30*time.Minute, nil, "", soldLine{pid, qty})
	}
	// late is a sale sold at the moment it arrives.
	late := func(pid string, qty int) map[string]any { return sale(0, nil, "", soldLine{pid, qty}) }

	countLine := func(pid string, actual *int) write.StockCountItem {
		return write.StockCountItem{ProductID: pid, ProductName: "LS product", VariantSize: "110ml", SKU: "LS", ActualQty: actual}
	}
	startTyped := func(countType string, pids ...string) string {
		cur.Helper()
		items := make([]write.StockCountItem, len(pids))
		for i, p := range pids {
			items[i] = countLine(p, nil)
		}
		id, err := wr.CreateStockCount(ctx, outlet, user, false, write.StockCountCreate{Name: "LS count", Type: countType, Items: items})
		if err != nil {
			cur.Fatal(err)
		}
		if err := wr.UpdateStockCountBy(ctx, id, outlet, user, false, write.StockCountUpdate{Status: "in_progress"}); err != nil {
			cur.Fatal(err)
		}
		return id
	}
	start := func(pids ...string) string { cur.Helper(); return startTyped("", pids...) }
	saveLine := func(id, pid string, actual *int) {
		cur.Helper()
		if err := wr.UpdateStockCountBy(ctx, id, outlet, user, false, write.StockCountUpdate{Items: []write.StockCountItem{countLine(pid, actual)}}); err != nil {
			cur.Fatal(err)
		}
	}
	n := func(v int) *int { return &v }
	complete := func(id string, items ...write.StockCountItem) {
		cur.Helper()
		if err := wr.CompleteStockCountBy(ctx, id, outlet, user, false, items); err != nil {
			cur.Fatal(err)
		}
	}
	// counted runs a whole count of one product.
	counted := func(pid string, actual int) string {
		cur.Helper()
		id := start(pid)
		saveLine(id, pid, n(actual))
		complete(id)
		return id
	}
	marks := func(pid string) int {
		cur.Helper()
		return count(`SELECT count(*) FROM stock_count_late_sales WHERE product_id=$1`, pid)
	}
	openOn := func(pid, countID string) int {
		cur.Helper()
		return count(`SELECT count(*) FROM stock_count_late_sales WHERE product_id=$1 AND stock_count_id=$2 AND resolved_at IS NULL`, pid, countID)
	}
	want := func(what string, got, exp int) {
		cur.Helper()
		if got != exp {
			cur.Errorf("%s = %d, want %d", what, got, exp)
		}
	}

	sub("sold_at is the time of sale on the server's clock and occurred_at stays the tablet's", func(t *testing.T) {
		p := newProduct(10)
		tablet := time.Now().Add(-72 * time.Hour).UTC().Truncate(time.Microsecond)
		contact := time.Now().Add(-3 * time.Hour)
		item := sale(0, &tablet, "", soldLine{p, 1})
		c := syncpkg.SignContact(key, device, contact)
		env := item["envelope"].(map[string]any)
		env["contact"], env["offlineMs"] = map[string]any{"at": c.At, "sig": c.Sig}, time.Hour.Milliseconds()
		wantOK(item)
		want("sold_at is L+1h", count(`SELECT count(*) FROM stock_movements WHERE product_id=$1 AND kind='sale'
			AND abs(extract(epoch from sold_at - $2::timestamptz)) < 1`, p, contact.Add(time.Hour)), 1)
		want("occurred_at keeps the raw value", count(`SELECT count(*) FROM stock_movements WHERE product_id=$1 AND occurred_at=$2`, p, tablet), 1)
	})

	sub("a sale sold before the count that arrives after it is marked and stock is not corrected", func(t *testing.T) {
		p := newProduct(10)
		id := counted(p, 8)
		want("stock after count", stockOf(p), 8)
		item := early(p, 2)
		if res := wantOK(item); res["status"] != "ok" {
			t.Fatalf("status: %v", res)
		}
		want("stock", stockOf(p), 6)
		want("open marks", openOn(p, id), 1)
		want("the mark says what was sold", count(`SELECT count(*) FROM stock_count_late_sales l
			JOIN stock_movements m ON m.id=l.movement_id JOIN orders o ON o.id=l.order_id
			WHERE l.product_id=$1 AND l.qty=2 AND l.outlet_id=$2 AND l.order_number=o.order_number
			  AND l.sold_at=m.sold_at AND l.arrived_at=m.recorded_at`, p, outlet), 1)
		wantOK(item)
		want("the same batch again: still one mark", marks(p), 1)
		want("stock after replay", stockOf(p), 6)
	})

	sub("a sale that lands between saving the line and completing is marked", func(t *testing.T) {
		p := newProduct(10)
		id := start(p)
		saveLine(id, p, n(8))
		wantOK(early(p, 2))
		want("no mark while the count runs", marks(p), 0)
		complete(id)
		want("stock", stockOf(p), 6)
		want("open marks", openOn(p, id), 1)
	})

	sub("a sale made after the line was counted is not marked", func(t *testing.T) {
		p := newProduct(10)
		id := start(p)
		saveLine(id, p, n(10))
		wantOK(late(p, 1))
		complete(id)
		wantOK(late(p, 1))
		want("marks", marks(p), 0)
		want("stock", stockOf(p), 8)
	})

	sub("a sale already in stock when the line was counted is not marked", func(t *testing.T) {
		p := newProduct(10)
		id := start(p)
		wantOK(early(p, 2))
		saveLine(id, p, n(8))
		complete(id)
		want("marks", marks(p), 0)
		want("stock", stockOf(p), 8)
	})

	sub("the tablet clock does not decide", func(t *testing.T) {
		p := newProduct(10)
		id := counted(p, 10)
		ahead, behind := time.Now().Add(2*time.Hour), time.Now().Add(-2*time.Hour)
		wantOK(sale(30*time.Minute, &ahead, "", soldLine{p, 1}))
		wantOK(sale(30*time.Minute, &behind, "", soldLine{p, 1}))
		want("sold before the count, either clock", openOn(p, id), 2)
		item := sale(0, &behind, "", soldLine{p, 1})
		c := syncpkg.SignContact(key, device, time.Now())
		env := item["envelope"].(map[string]any)
		env["contact"], env["offlineMs"] = map[string]any{"at": c.At, "sig": c.Sig}, 0
		wantOK(item)
		want("sold after the count with a slow clock", marks(p), 2)
	})

	sub("only the newest completed count is marked", func(t *testing.T) {
		p := newProduct(10)
		first := counted(p, 10)
		second := counted(p, 10)
		wantOK(early(p, 1))
		want("marks", marks(p), 1)
		want("on the first", openOn(p, first), 0)
		want("on the second", openOn(p, second), 1)
	})

	sub("the mark moves to a newer count that did not weigh the sale", func(t *testing.T) {
		p := newProduct(10)
		first := counted(p, 10)
		second := start(p)
		saveLine(second, p, n(9))
		wantOK(early(p, 1))
		want("on the first", openOn(p, first), 1)
		complete(second)
		want("marks", marks(p), 1)
		want("moved to the second, open", openOn(p, second), 1)
	})

	sub("a recount after the sale arrived closes the mark", func(t *testing.T) {
		p := newProduct(10)
		first := counted(p, 8)
		wantOK(early(p, 2))
		want("open", openOn(p, first), 1)
		second := counted(p, 8)
		want("stock", stockOf(p), 8)
		want("no new mark", marks(p), 1)
		want("recounted by the second count", count(`SELECT count(*) FROM stock_count_late_sales
			WHERE product_id=$1 AND stock_count_id=$2 AND resolution='recounted' AND resolved_count_id=$3
			  AND resolved_by=$4 AND resolved_at IS NOT NULL`, p, first, second, user), 1)
	})

	sub("a cancelled recount leaves the mark open", func(t *testing.T) {
		p := newProduct(10)
		first := counted(p, 8)
		wantOK(early(p, 2))
		second := start(p)
		saveLine(second, p, n(8))
		if err := wr.UpdateStockCountBy(ctx, second, outlet, user, false, write.StockCountUpdate{Status: "cancelled"}); err != nil {
			t.Fatal(err)
		}
		want("open", openOn(p, first), 1)
	})

	sub("voiding a marked sale restocks and leaves the mark", func(t *testing.T) {
		p := newProduct(10)
		id := counted(p, 8)
		item := early(p, 2)
		wantOK(item)
		orderID := str(`SELECT id::text FROM orders WHERE idempotency_key=$1`, item["idempotencyKey"])
		uid := "00000000-0000-4000-8d30-000000000001"
		wantOK(map[string]any{"type": "void", "idempotencyKey": device + ":" + uid,
			"payload":  map[string]any{"orderId": orderID, "reasonCode": "salah_barang", "mode": "none", "deviceId": device, "orderUuid": uid},
			"envelope": map[string]any{"v": 1, "outletId": outlet, "userId": user, "deviceId": device, "capturedAt": time.Now().UTC().Format(time.RFC3339Nano)}})
		want("stock", stockOf(p), 8)
		want("mark stays open", openOn(p, id), 1)
	})

	sub("with approval on the marks appear at approve", func(t *testing.T) {
		exec(`INSERT INTO app_settings(id,inventory_approval_required) VALUES(1,true)
			ON CONFLICT (id) DO UPDATE SET inventory_approval_required=true`)
		defer exec(`UPDATE app_settings SET inventory_approval_required=false WHERE id=1`)
		p := newProduct(10)
		id := start(p)
		saveLine(id, p, n(8))
		wantOK(early(p, 2))
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if err := wr.SubmitStockCountTx(ctx, tx, id, outlet, user, false, write.CountSubmit{ReasonCode: "count_variance"}); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		want("no mark before approval", marks(p), 0)
		tx2, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx2.Rollback(ctx)
		if err := wr.ApproveStockCountTx(ctx, tx2, id, admin, false, ""); err != nil {
			t.Fatal(err)
		}
		if err := tx2.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		want("open marks", openOn(p, id), 1)
		want("stock", stockOf(p), 6)
	})

	sub("a go-live count is marked the same way", func(t *testing.T) {
		p := newProduct(10)
		id := startTyped("go_live", p)
		saveLine(id, p, n(8))
		wantOK(early(p, 2))
		complete(id)
		wantOK(early(p, 1))
		want("open marks", openOn(p, id), 2)
	})

	sub("one mark per sale line, the giveaway line included", func(t *testing.T) {
		p, bag := newProduct(10), newProduct(10)
		exec(`INSERT INTO outlet_giveaways(outlet_id,product_id,variant_size) VALUES($1,$2,'110ml')`, outlet, bag)
		defer exec(`DELETE FROM outlet_giveaways WHERE outlet_id=$1`, outlet)
		id := start(p, bag)
		saveLine(id, p, n(10))
		saveLine(id, bag, n(10))
		complete(id)
		wantOK(sale(30*time.Minute, nil, "", soldLine{p, 1}, soldLine{p, 1}))
		want("two lines of one item", openOn(p, id), 2)
		want("giveaway line", openOn(bag, id), 1)
	})

	sub("a sale of a deleted customer is marked too", func(t *testing.T) {
		const customer = "00000000-0000-4000-8d40-000000000001"
		exec(`INSERT INTO customers(id,name,phone,deleted_at) VALUES($1,'LS deleted','',now())`, customer)
		p := newProduct(10)
		id := counted(p, 10)
		wantOK(sale(30*time.Minute, nil, customer, soldLine{p, 1}))
		want("open marks", openOn(p, id), 1)
	})

	sub("a mark that cannot be written never stops the sale", func(t *testing.T) {
		p := newProduct(10)
		counted(p, 10)
		exec(`ALTER TABLE stock_count_late_sales RENAME TO stock_count_late_sales_away`)
		res, err := send(early(p, 2))
		exec(`ALTER TABLE stock_count_late_sales_away RENAME TO stock_count_late_sales`)
		if err != nil || res["status"] != "ok" {
			t.Fatalf("sale must be accepted: %v %v", res, err)
		}
		want("stock moved", stockOf(p), 8)
		want("marks", marks(p), 0)
		want("ledger row", count(`SELECT count(*) FROM stock_movements WHERE product_id=$1 AND kind='sale'`, p), 1)
	})

	sub("sales in parallel with a completion: no deadlock, one mark each", func(t *testing.T) {
		const sales = 8
		a, b := newProduct(100), newProduct(100)
		id := start(a, b)
		saveLine(id, a, n(90))
		saveLine(id, b, n(100)) // no difference: the line must still hold back a parallel sale
		items := make([]map[string]any, sales)
		for i := range items {
			first, second := a, b
			if i%2 == 1 {
				first, second = b, a
			}
			items[i] = sale(30*time.Minute, nil, "", soldLine{first, 1}, soldLine{second, 1})
		}
		errs := make(chan error, sales+1)
		for _, item := range items {
			go func() {
				res, err := send(item)
				if err == nil && res["status"] != "ok" {
					err = fmt.Errorf("sale: %v", res)
				}
				errs <- err
			}()
		}
		go func() { errs <- wr.CompleteStockCountBy(ctx, id, outlet, user, false, nil) }()
		for range sales + 1 {
			if err := <-errs; err != nil {
				t.Error(err)
			}
		}
		want("stock a", stockOf(a), 100-10-sales)
		want("stock b", stockOf(b), 100-sales)
		want("marks a", openOn(a, id), sales)
		want("marks b", openOn(b, id), sales)
	})

	sub("counted_seq follows the baseline", func(t *testing.T) {
		p := newProduct(10)
		wantOK(late(p, 1))
		first := str(`SELECT max(seq)::text FROM stock_movements WHERE product_id=$1`, p)
		id := start(p)
		seqOf := func() string {
			return str(`SELECT coalesce(counted_seq::text,'null') FROM stock_count_items WHERE stock_count_id=$1 AND product_id=$2`, id, p)
		}
		expect := func(what, exp string) {
			t.Helper()
			if got := seqOf(); got != exp {
				t.Errorf("%s: counted_seq = %s, want %s", what, got, exp)
			}
		}
		saveLine(id, p, n(9))
		expect("counted", first)
		wantOK(late(p, 1))
		saveLine(id, p, n(9))
		expect("unchanged value keeps it", first)
		saveLine(id, p, n(8))
		expect("changed value reads it again", str(`SELECT max(seq)::text FROM stock_movements WHERE product_id=$1`, p))
		saveLine(id, p, nil)
		expect("cleared line", "null")
		complete(id, countLine(p, n(8)))
		expect("set at completion, no baseline", "null")
	})

	sub("a line without counted_seq follows the time rule", func(t *testing.T) {
		p := newProduct(10)
		wantOK(early(p, 1)) // in stock before the line was counted
		id := start(p)
		saveLine(id, p, n(9))
		exec(`UPDATE stock_count_items SET counted_seq=NULL WHERE stock_count_id=$1`, id)
		complete(id)
		want("recorded before the count: not marked", marks(p), 0)

		// No baseline (a number first sent at completion): compared with the start of the count.
		q := newProduct(10)
		wantOK(early(q, 1))
		id = start(q)
		wantOK(early(q, 2))
		complete(id, countLine(q, n(7)))
		want("only the sale recorded after the start", openOn(q, id), 1)
	})

	sub("a line compared with the start marks a sale sold before the start that arrived after it", func(t *testing.T) {
		p := newProduct(10)
		id := start(p)
		wantOK(early(p, 2))
		saveLine(id, p, n(8))
		// Weighed by sequence, yet compared with the stock at the start: taken off twice for certain.
		exec(`UPDATE stock_count_items SET baseline_qty=NULL WHERE stock_count_id=$1`, id)
		complete(id)
		want("stock", stockOf(p), 6)
		want("open marks", openOn(p, id), 1)
	})

	// soldAt is a sale of one product sold at t on the server's clock.
	soldAt := func(at time.Time, pid string, qty int) map[string]any {
		return sale(time.Since(at), nil, "", soldLine{pid, qty})
	}
	// syncedOrder sends a sale and returns the stored order's id.
	syncedOrder := func(item map[string]any) string {
		cur.Helper()
		wantOK(item)
		return str(`SELECT id::text FROM orders WHERE idempotency_key=$1`, item["idempotencyKey"])
	}

	sub("a sale made between counting a line and completing is not marked when it arrives later", func(t *testing.T) {
		p := newProduct(10)
		id := start(p)
		saveLine(id, p, n(10))
		exec(`UPDATE stock_count_items SET counted_at=now()-interval '2 hours' WHERE stock_count_id=$1`, id)
		at := time.Now().Add(-time.Hour) // after the line, before the completion
		complete(id)
		wantOK(soldAt(at, p, 1))
		want("marks", marks(p), 0)
	})

	sub("another size and a line left uncounted are not marked and keep their marks", func(t *testing.T) {
		p, q := newProduct(10), newProduct(10)
		exec(`INSERT INTO product_variants(product_id,size,price,stock,sku) VALUES($1,'50ml',100000,0,$2)`, p, "LS50")
		exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'50ml',10)`, outlet, p)
		small := func() map[string]any {
			item := early(p, 1)
			item["payload"].(map[string]any)["items"].([]map[string]any)[0]["variantSize"] = "50ml"
			return item
		}
		bySize := func(size string) int {
			return count(`SELECT count(*) FROM stock_count_late_sales WHERE product_id=$1 AND variant_size=$2 AND resolved_at IS NULL`, p, size)
		}
		withUncounted := func(during ...map[string]any) {
			id := start(p, q)
			saveLine(id, p, n(stockOf(p)))
			for _, item := range during {
				wantOK(item)
			}
			complete(id)
		}
		withUncounted(small()) // arrives while the count runs
		want("another size sold during the count", marks(p), 0)
		wantOK(small()) // arrives after it
		wantOK(early(q, 1))
		want("another size", marks(p), 0)
		want("an uncounted line", marks(q), 0)

		both := start(p, q)
		saveLine(both, q, n(9))
		items := countLine(p, n(10))
		items.VariantSize = "50ml"
		exec(`INSERT INTO stock_count_items(stock_count_id,product_id,product_name,variant_size,sku,frozen_qty) VALUES($1,$2,'LS product','50ml','LS',10)`, both, p)
		complete(both, items)
		wantOK(small())
		wantOK(early(q, 1))
		want("open on the small size", bySize("50ml"), 1)
		want("open on the other product", openOn(q, both), 1)
		withUncounted() // counts the 110ml of p only, q stays uncounted
		want("the small size stays open", bySize("50ml"), 1)
		want("the uncounted product stays open", openOn(q, both), 1)
	})

	sub("a count at another outlet neither gets nor closes a mark", func(t *testing.T) {
		const other = "00000000-0000-4000-8d00-000000000004"
		exec(`INSERT INTO outlets(id,name) VALUES($1,'LS other outlet')`, other)
		p := newProduct(10)
		exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'110ml',5)`, other, p)
		countThere := func() {
			id, err := wr.CreateStockCount(ctx, other, admin, false, write.StockCountCreate{Name: "LS other", Items: []write.StockCountItem{countLine(p, nil)}})
			if err != nil {
				cur.Fatal(err)
			}
			for _, u := range []write.StockCountUpdate{{Status: "in_progress"}, {Items: []write.StockCountItem{countLine(p, n(5))}}} {
				if err := wr.UpdateStockCountBy(ctx, id, other, admin, false, u); err != nil {
					cur.Fatal(err)
				}
			}
			if err := wr.CompleteStockCountBy(ctx, id, other, admin, false, nil); err != nil {
				cur.Fatal(err)
			}
		}
		countThere()
		wantOK(early(p, 1))
		want("no mark from the other outlet's count", marks(p), 0)
		here := counted(p, 9)
		wantOK(early(p, 1))
		want("open here", openOn(p, here), 1)
		countThere()
		want("still open here", openOn(p, here), 1)
	})

	sub("a closed mark stays with its count", func(t *testing.T) {
		p := newProduct(10)
		first := counted(p, 10)
		second := start(p)
		saveLine(second, p, n(9))
		wantOK(early(p, 1))
		exec(`UPDATE stock_count_late_sales SET resolved_at=now(), resolution='closed', note='LS' WHERE product_id=$1`, p)
		complete(second)
		want("on the first", count(`SELECT count(*) FROM stock_count_late_sales WHERE product_id=$1 AND stock_count_id=$2 AND resolution='closed'`, p, first), 1)
	})

	sub("a replacement sent with its void is marked like the sale it replaces", func(t *testing.T) {
		p := newProduct(10)
		id := counted(p, 10)
		orderID := syncedOrder(early(p, 1))
		repl := early(p, 1)
		payload := repl["payload"].(map[string]any)
		delete(payload, "paymentMethod")
		delete(payload, "amountPaid")
		payload["tenders"] = []any{map[string]any{"method": "cash", "amount": 100000}}
		uid := "00000000-0000-4000-8d30-000000000002"
		env := repl["envelope"]
		wantOK(map[string]any{"type": "void", "idempotencyKey": device + ":" + uid, "envelope": env,
			"payload": map[string]any{"orderId": orderID, "reasonCode": "salah_barang", "mode": "replace",
				"deviceId": device, "orderUuid": uid, "replacement": payload}})
		// The void was sent before the count too: its return is one more line to weigh again.
		want("sale, replacement and return", openOn(p, id), 3)
	})

	sub("a replacement made later counts as sold when the replaced sale was", func(t *testing.T) {
		p := newProduct(10)
		orderID := syncedOrder(late(p, 2))
		if _, err := svc.VoidOrder(ctx, service.VoidInput{OutletID: outlet, OrderID: orderID, Reason: "salah_barang",
			Mode: service.VoidModeLater, Source: service.VoidSourceBackoffice, UserID: admin, UserName: "LS admin",
			DeviceID: "bo", ClientVoidUUID: "00000000-0000-4000-8d30-000000000003", CanVoidAny: true}); err != nil {
			t.Fatal(err)
		}
		id := counted(p, 8) // the goods of the voided sale are off the shelf
		item := late(p, 2)
		payload := item["payload"].(map[string]any)
		delete(payload, "paymentMethod")
		delete(payload, "amountPaid")
		payload["tenders"] = []any{map[string]any{"method": "cash", "amount": 200000}}
		payload["replacesOrderId"] = orderID
		wantOK(item)
		want("stock", stockOf(p), 6)
		want("open marks", openOn(p, id), 1)
		want("sold_at is that of the replaced sale", count(`SELECT count(*) FROM stock_movements m
			JOIN stock_movements o ON o.ref_id=$2 AND o.kind='sale'
			WHERE m.product_id=$1 AND m.kind='sale' AND m.ref_id<>o.ref_id AND m.sold_at=LEAST(o.sold_at,(SELECT created_at FROM orders WHERE id=$2))`, p, orderID), 1)
	})

	// A count completed between a sale and its void: the void leaves the counted goods off the shelf,
	// so the replacement takes them off a second time and must be marked for a recount.
	replaceUUID := 100
	// replaceSkipped voids the sale with "skip_counted" for its lines and replaces it with qty of pid.
	replaceSkipped := func(orderID, pid string, qty int) {
		cur.Helper()
		replaceUUID++
		repl := late(pid, qty)
		payload := repl["payload"].(map[string]any)
		delete(payload, "paymentMethod")
		delete(payload, "amountPaid")
		payload["tenders"] = []any{map[string]any{"method": "cash", "amount": 100000 * qty}}
		uid := fmt.Sprintf("00000000-0000-4000-8d30-%012d", replaceUUID)
		choice := str(`SELECT dedupe_key FROM stock_movements WHERE ref_id=$1 AND kind='sale'`, orderID)
		wantOK(map[string]any{"type": "void", "idempotencyKey": device + ":" + uid, "envelope": repl["envelope"],
			"payload": map[string]any{"orderId": orderID, "reasonCode": "salah_barang", "mode": "replace",
				"deviceId": device, "orderUuid": uid, "stockChoices": map[string]string{choice: "skip_counted"}, "replacement": payload}})
	}

	sub("a replacement sent with a void that skips a counted line is marked", func(t *testing.T) {
		p := newProduct(10)
		orderID := syncedOrder(late(p, 2))
		id := counted(p, 8)
		replaceSkipped(orderID, p, 2)
		want("stock", stockOf(p), 6)
		want("open marks", openOn(p, id), 1)
	})

	sub("a replacement made later after a void that skips a counted line is marked", func(t *testing.T) {
		p := newProduct(10)
		orderID := syncedOrder(late(p, 2))
		id := counted(p, 8)
		choice := str(`SELECT dedupe_key FROM stock_movements WHERE ref_id=$1 AND kind='sale'`, orderID)
		if _, err := svc.VoidOrder(ctx, service.VoidInput{OutletID: outlet, OrderID: orderID, Reason: "salah_barang",
			Mode: service.VoidModeLater, Source: service.VoidSourceBackoffice, UserID: admin, UserName: "LS admin",
			DeviceID: "bo", ClientVoidUUID: "00000000-0000-4000-8d30-000000000004", CanVoidAny: true,
			StockChoices: map[string]service.VoidStockChoice{choice: service.VoidStockSkipCounted}}); err != nil {
			t.Fatal(err)
		}
		item := late(p, 2)
		payload := item["payload"].(map[string]any)
		delete(payload, "paymentMethod")
		delete(payload, "amountPaid")
		payload["tenders"] = []any{map[string]any{"method": "cash", "amount": 200000}}
		payload["replacesOrderId"] = orderID
		wantOK(item)
		want("stock", stockOf(p), 6)
		want("open marks", openOn(p, id), 1)
	})

	sub("a replacement with another product counted in between is marked", func(t *testing.T) {
		p, q := newProduct(10), newProduct(10)
		orderID := syncedOrder(late(p, 1))
		countedP, countedQ := counted(p, 10), counted(q, 9) // q is what really left the shelf
		replaceSkipped(orderID, q, 1)
		want("stock of the replaced product", stockOf(p), 10)
		want("stock of the replacement", stockOf(q), 8)
		want("marks on the replaced product", openOn(p, countedP), 0)
		want("open marks", openOn(q, countedQ), 1)
	})

	sub("a replacement while the count that weighed the sale still runs is marked at completion", func(t *testing.T) {
		p := newProduct(10)
		orderID := syncedOrder(late(p, 2))
		id := start(p)
		saveLine(id, p, n(8))
		replaceSkipped(orderID, p, 2)
		complete(id)
		want("stock", stockOf(p), 6)
		want("open marks", openOn(p, id), 1)
	})

	sub("a sale made directly on the server is sold when it is made", func(t *testing.T) {
		p := newProduct(10)
		if _, _, _, err := svc.CreateOrder(ctx, service.CreateOrderInput{OutletID: outlet, CashierID: user, CashierName: "LS cashier",
			IdempotencyKey: "ls-direct", OrderUUID: "00000000-0000-4000-8d20-999999999999", OrderNumber: "LS-DIRECT", PaymentMethod: "cash", AmountPaid: 100000,
			Items: []service.OrderItem{{ProductID: p, ProductName: "LS product", VariantSize: "110ml", Price: 100000, Quantity: 1, Subtotal: 100000}}}); err != nil {
			t.Fatal(err)
		}
		want("sold_at", count(`SELECT count(*) FROM stock_movements WHERE product_id=$1 AND kind='sale' AND sold_at BETWEEN now()-interval '1 minute' AND now()`, p), 1)
	})

	// typed saves one line the way the Backoffice does: movementSeen is always sent.
	typed := func(id, pid string, actual int, seen int64, when string) error {
		item := countLine(pid, n(actual))
		item.MovementSeen, item.CountedWhen = &seen, when
		return wr.UpdateStockCountBy(ctx, id, outlet, user, false, write.StockCountUpdate{Items: []write.StockCountItem{item}})
	}
	// wantMoved expects the question about one moved line and returns it.
	wantMoved := func(err error, pid string, qty int) write.CountLineMoved {
		cur.Helper()
		var moved *write.CountLineMovedError
		if !errors.As(err, &moved) || len(moved.Lines) != 1 || moved.Lines[0].ProductID != pid || moved.Lines[0].MovedQty != qty ||
			moved.Lines[0].MovementSeq <= 0 || moved.Lines[0].LastMovedAt.IsZero() {
			cur.Fatalf("want the line to be refused as moved, got %v", err)
		}
		return moved.Lines[0]
	}
	actualOf := func(id, pid string) string {
		cur.Helper()
		return str(`SELECT coalesce(actual_qty::text,'null') FROM stock_count_items WHERE stock_count_id=$1 AND product_id=$2`, id, pid)
	}

	sub("typed: a moved line is saved only with an answer", func(t *testing.T) {
		p := newProduct(10)
		id := start(p)
		wantOK(late(p, 2))
		q := wantMoved(typed(id, p, 10, 0, ""), p, -2)
		if actualOf(id, p) != "null" {
			t.Fatal("a refused save stores nothing")
		}
		// An answer for an older movement than the current one is no answer.
		wantOK(late(p, 1))
		again := wantMoved(typed(id, p, 10, q.MovementSeq, "before_movement"), p, -3)
		if err := typed(id, p, 10, again.MovementSeq, "before_movement"); err != nil {
			t.Fatal(err)
		}
		want("counted_seq", count(`SELECT count(*) FROM stock_count_items WHERE stock_count_id=$1 AND baseline_qty IS NULL
			AND counted_seq=$2 AND counted_at IS NOT NULL`, id, again.MovementSeq), 1)
		complete(id)
		want("stock", stockOf(p), 7)
		want("marks", marks(p), 0)
	})

	sub("typed: counted after the movement compares with stock now", func(t *testing.T) {
		p := newProduct(10)
		id := start(p)
		wantOK(late(p, 2))
		q := wantMoved(typed(id, p, 8, 0, ""), p, -2)
		if err := typed(id, p, 8, q.MovementSeq, "after_movement"); err != nil {
			t.Fatal(err)
		}
		complete(id)
		want("stock", stockOf(p), 8)
		want("marks", marks(p), 0)
	})

	sub("typed: before the movement still marks a sale sold before the start", func(t *testing.T) {
		p := newProduct(10)
		id := start(p)
		wantOK(early(p, 2))
		q := wantMoved(typed(id, p, 10, 0, ""), p, -2)
		if err := typed(id, p, 10, q.MovementSeq, "before_movement"); err != nil {
			t.Fatal(err)
		}
		complete(id)
		want("open marks", openOn(p, id), 1)
	})

	sub("typed: unmoved, unchanged and cleared lines are not asked about", func(t *testing.T) {
		p := newProduct(10)
		id := start(p)
		if err := typed(id, p, 10, 0, ""); err != nil {
			t.Fatal(err)
		}
		wantOK(late(p, 1))
		if err := typed(id, p, 10, 0, ""); err != nil {
			t.Fatalf("an unchanged value: %v", err)
		}
		clear := countLine(p, nil)
		zero := int64(0)
		clear.MovementSeen = &zero
		if err := wr.UpdateStockCountBy(ctx, id, outlet, user, false, write.StockCountUpdate{Items: []write.StockCountItem{clear}}); err != nil {
			t.Fatalf("a cleared line: %v", err)
		}
		saveLine(id, p, n(10)) // without movementSeen, as an older Backoffice saves
		if actualOf(id, p) != "10" {
			t.Fatal("saved without the field")
		}
		for _, bad := range []struct {
			seen *int64
			when string
		}{{&zero, "skip"}, {&zero, "later"}, {nil, "after_movement"}} {
			item := countLine(p, n(9))
			item.MovementSeen, item.CountedWhen = bad.seen, bad.when
			err := wr.UpdateStockCountBy(ctx, id, outlet, user, false, write.StockCountUpdate{Items: []write.StockCountItem{item}})
			if err == nil || actualOf(id, p) != "10" {
				t.Errorf("countedWhen %q must be refused: %v", bad.when, err)
			}
		}
		complete(id)
	})

	sub("typed: the same number typed after a clear is asked about again", func(t *testing.T) {
		p := newProduct(10)
		id := start(p)
		if err := typed(id, p, 10, 0, ""); err != nil {
			t.Fatal(err)
		}
		wantOK(late(p, 1))
		clear := countLine(p, nil)
		zero := int64(0)
		clear.MovementSeen = &zero
		if err := wr.UpdateStockCountBy(ctx, id, outlet, user, false, write.StockCountUpdate{Items: []write.StockCountItem{clear}}); err != nil {
			t.Fatalf("a cleared line: %v", err)
		}
		var moved *write.CountLineMovedError
		if err := typed(id, p, 10, 0, ""); !errors.As(err, &moved) || actualOf(id, p) == "10" {
			t.Fatalf("the number typed again must be asked about: %v", err)
		}
		complete(id)
	})

	sub("typed: the answer of a moved line is a 409 with its movement", func(t *testing.T) {
		p := newProduct(10)
		id := start(p)
		wantOK(late(p, 2))
		put := chi.NewRouter()
		put.With(authWrap).Put("/stock-counts/{id}", h.UpdateStockCount)
		body, _ := json.Marshal(map[string]any{"items": []any{map[string]any{"productId": p, "variantSize": "110ml", "actualQty": 10, "movementSeen": 0}}})
		r := httptest.NewRequest("PUT", "/stock-counts/"+id, bytes.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+tok)
		w := httptest.NewRecorder()
		put.ServeHTTP(w, r)
		var out struct {
			Error string
			Data  struct {
				Code  string
				Lines []map[string]any
			}
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 409 || out.Data.Code != "count_line_moved" || len(out.Data.Lines) != 1 {
			t.Fatalf("%d %s", w.Code, w.Body.String())
		}
		l := out.Data.Lines[0]
		if l["productId"] != p || l["variantSize"] != "110ml" || l["movedQty"] != float64(-2) || l["lastMovedAt"] == nil || l["movementSeq"] == nil {
			t.Fatalf("line: %v", l)
		}
		if out.Error != "Stok baris ini bergerak sejak opname dimulai. Pilih kapan rak dihitung, atau hitung ulang." {
			t.Fatalf("message: %s", out.Error)
		}
		if err := wr.UpdateStockCountBy(ctx, id, outlet, user, false, write.StockCountUpdate{Status: "cancelled"}); err != nil {
			t.Fatal(err)
		}
	})

	// The reads and actions on marks, through the real server router so the permission group and the
	// outlet scope are the ones in use.
	const (
		otherOutlet  = "00000000-0000-4000-8d00-000000000005"
		otherManager = "00000000-0000-4000-8d00-000000000006"
		creator      = "00000000-0000-4000-8d00-000000000007"
	)
	exec(`INSERT INTO outlets(id,name) VALUES($1,'LS read other')`, otherOutlet)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id) VALUES($1,'lsm@example.invalid','x','LS manager','manager',$2)`, otherManager, otherOutlet)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id) VALUES($1,'lsc@example.invalid','x','LS creator','manager',$2)`, creator, outlet)
	srv := FullRouter(&config.Config{AccessSecret: secret, RefreshSecret: []byte("LS-SYNTHETIC-REFRESH-KEY"),
		AccessTTL: time.Hour, RefreshTTL: time.Hour, RateLimitRPS: 1000, TrustedProxyHops: 1}, pool)
	token := func(uid, role, outletID string, perms ...string) string {
		cur.Helper()
		tk, err := auth.IssueAccess(secret, time.Hour, uid, role, outletID, perms)
		if err != nil {
			cur.Fatal(err)
		}
		return tk
	}
	counter := token(creator, "manager", outlet, "manage_stock_count")
	elsewhere := token(otherManager, "manager", otherOutlet, "manage_stock_count")
	keys := 0
	api := func(tk, method, path string, body any) (int, map[string]any) {
		cur.Helper()
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		r := httptest.NewRequest(method, "/api/v1"+path, bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+tk)
		r.Header.Set("Content-Type", "application/json")
		keys++
		r.Header.Set("Idempotency-Key", fmt.Sprintf("ls-api-%d", keys))
		w := httptest.NewRecorder()
		srv.ServeHTTP(w, r)
		out := map[string]any{}
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	ok := func(tk, method, path string, body any, status int) map[string]any {
		cur.Helper()
		code, out := api(tk, method, path, body)
		if code != status {
			cur.Fatalf("%s %s: %d %v, want %d", method, path, code, out, status)
		}
		return out
	}
	// clean closes off what earlier subtests left: running counts and marks.
	clean := func() {
		cur.Helper()
		exec(`UPDATE stock_counts SET status='cancelled' WHERE status IN ('planned','in_progress','pending_approval')`)
		exec(`DELETE FROM stock_count_late_sales`)
	}
	openCount := func(tk string) int {
		cur.Helper()
		return int(ok(tk, "GET", "/stock-counts/late-sales/open-count", nil, 200)["data"].(map[string]any)["openCount"].(float64))
	}
	listed := func(tk string) []string {
		cur.Helper()
		var ids []string
		out := ok(tk, "GET", "/stock-counts?lateSales=open", nil, 200)
		for _, c := range out["data"].([]any) {
			ids = append(ids, c.(map[string]any)["id"].(string))
		}
		return ids
	}
	lateOf := func(id string) []map[string]any {
		cur.Helper()
		data := ok(counter, "GET", "/stock-counts/"+id, nil, 200)["data"].(map[string]any)
		var out []map[string]any
		list, _ := data["lateSales"].([]any)
		for _, l := range list {
			out = append(out, l.(map[string]any))
		}
		return out
	}
	// countedBoth completes one count of two products.
	countedBoth := func(p, q string) string {
		cur.Helper()
		id := start(p, q)
		saveLine(id, p, n(10))
		saveLine(id, q, n(10))
		complete(id)
		return id
	}

	sub("the count lists its late sales, and the filter and counter follow the open ones", func(t *testing.T) {
		clean()
		p, q := newProduct(10), newProduct(10)
		id := countedBoth(p, q)
		if got := ok(counter, "GET", "/stock-counts/"+id, nil, 200)["data"].(map[string]any); got["lateSales"] != nil {
			t.Fatalf("no marks, no field: %v", got["lateSales"])
		}
		want("counter", openCount(counter), 0)
		first := early(p, 2)
		wantOK(first)
		wantOK(early(p, 1))
		wantOK(early(q, 1))
		got := lateOf(id)
		if len(got) != 3 || got[0]["productId"] != p || got[0]["variantSize"] != "110ml" || got[0]["qty"] != float64(2) ||
			got[0]["orderNumber"] != first["payload"].(map[string]any)["orderNumber"] || got[0]["orderId"] == nil ||
			got[0]["kind"] != "sale" || got[0]["movementId"] == nil || got[0]["soldAt"] == nil || got[0]["arrivedAt"] == nil || got[0]["resolvedAt"] != nil {
			t.Fatalf("late sales: %v", got)
		}
		want("lines to recount", openCount(counter), 2)
		if ids := listed(counter); len(ids) != 1 || ids[0] != id {
			t.Fatalf("filtered: %v", ids)
		}
		want("other outlet's counter", openCount(elsewhere), 0)
		want("other outlet's list", len(listed(elsewhere)), 0)
		want("unknown filter", func() int { code, _ := api(counter, "GET", "/stock-counts?lateSales=all", nil); return code }(), 400)
		exec(`UPDATE stock_count_late_sales SET resolved_at=now(), resolution='closed', note='LS'`)
		want("no open mark, not listed", len(listed(counter)), 0)
		want("no open mark, not counted", openCount(counter), 0)
	})

	sub("a recount holds only the marked lines", func(t *testing.T) {
		clean()
		p, q := newProduct(10), newProduct(10)
		id := countedBoth(p, q)
		ok(counter, "POST", "/stock-counts/"+id+"/recount", nil, 409) // nothing marked
		wantOK(early(p, 2))
		wantOK(early(p, 1))
		ok(elsewhere, "POST", "/stock-counts/"+id+"/recount", nil, 404)
		re := ok(counter, "POST", "/stock-counts/"+id+"/recount", nil, 201)["data"].(map[string]any)["id"].(string)
		want("the recount", count(`SELECT count(*) FROM stock_counts WHERE id=$1 AND status='in_progress' AND type='regular'
			AND name='Hitung ulang: LS count' AND outlet_id=$2 AND created_by=$3 AND started_at IS NOT NULL AND planned_date IS NOT NULL`, re, outlet, creator), 1)
		want("its lines", count(`SELECT count(*) FROM stock_count_items WHERE stock_count_id=$1`, re), 1)
		want("the marked line, from stock now", count(`SELECT count(*) FROM stock_count_items WHERE stock_count_id=$1 AND product_id=$2
			AND variant_size='110ml' AND frozen_qty=7 AND actual_qty IS NULL`, re, p), 1)
		ok(counter, "POST", "/stock-counts/"+id+"/recount", nil, 409) // one running count per outlet
		ok(counter, "POST", "/stock-counts/"+re+"/recount", nil, 409) // not completed
		saveLine(re, p, n(10))
		complete(re)
		want("stock", stockOf(p), 10)
		want("lines to recount", openCount(counter), 0)
		// A recount of a recount keeps one prefix.
		sold := early(p, 1)
		wantOK(sold)
		again := ok(counter, "POST", "/stock-counts/"+re+"/recount", nil, 201)["data"].(map[string]any)["id"].(string)
		want("name", count(`SELECT count(*) FROM stock_counts WHERE id=$1 AND name='Hitung ulang: LS count'`, again), 1)
	})

	sub("with approval on the person who starts a recount cannot approve it", func(t *testing.T) {
		clean()
		p := newProduct(10)
		id := counted(p, 10)
		wantOK(early(p, 2))
		exec(`INSERT INTO app_settings(id,inventory_approval_required) VALUES(1,true)
			ON CONFLICT (id) DO UPDATE SET inventory_approval_required=true`)
		exec(`UPDATE app_settings SET receive_approver_roles='{manager}' WHERE id=1`)
		defer exec(`UPDATE app_settings SET inventory_approval_required=false WHERE id=1`)
		re := ok(counter, "POST", "/stock-counts/"+id+"/recount", nil, 201)["data"].(map[string]any)["id"].(string)
		// Someone else counts and submits, so only having started it can refuse the creator.
		const second = "00000000-0000-4000-8d00-000000000008"
		exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id) VALUES($1,'lsn@example.invalid','x','LS second','manager',$2)`, second, outlet)
		if err := wr.UpdateStockCountBy(ctx, re, outlet, second, false, write.StockCountUpdate{Items: []write.StockCountItem{countLine(p, n(10))}}); err != nil {
			t.Fatal(err)
		}
		ok(token(second, "manager", outlet, "manage_stock_count"), "POST", "/stock-counts/"+re+"/submit", map[string]any{"reasonCode": "count_variance"}, 200)
		approve := func(uid string) error {
			tx, err := pool.Begin(ctx)
			if err != nil {
				return err
			}
			defer tx.Rollback(ctx)
			return wr.ApproveStockCountTx(ctx, tx, re, uid, false, "")
		}
		if err := approve(creator); !errors.Is(err, write.ErrApprovalSelf) {
			t.Fatalf("own recount: %v", err)
		}
		if err := approve(admin); err != nil {
			t.Fatalf("another approver: %v", err)
		}
	})

	sub("closing a mark needs a reason and closes only what is named", func(t *testing.T) {
		clean()
		p, q := newProduct(10), newProduct(10)
		id := countedBoth(p, q)
		wantOK(early(p, 1))
		wantOK(early(q, 1))
		marks := lateOf(id)
		first, second := marks[0]["movementId"].(string), marks[1]["movementId"].(string)
		closePath := "/stock-counts/" + id + "/late-sales/close"
		closeBody := func(note string, ids ...string) map[string]any {
			return map[string]any{"movementIds": ids, "note": note}
		}
		for _, note := range []string{"", "   "} {
			if out := ok(counter, "POST", closePath, closeBody(note, first), 400); out["error"] != "Alasan wajib diisi." {
				t.Fatalf("empty reason: %v", out)
			}
		}
		ok(counter, "POST", closePath, closeBody(strings.Repeat("é", 501), first), 400)
		ok(counter, "POST", closePath, closeBody("LS"), 400)
		ok(counter, "POST", closePath, closeBody("LS", "not-a-uuid"), 400)
		tooMany := make([]string, 201)
		for i := range tooMany {
			tooMany[i] = first
		}
		ok(counter, "POST", closePath, closeBody("LS", tooMany...), 400)
		ok(elsewhere, "POST", closePath, closeBody("LS", first), 404)
		want("nothing closed yet", openCount(counter), 2)
		otherCount := counted(newProduct(10), 10)
		ok(counter, "POST", "/stock-counts/"+otherCount+"/late-sales/close", closeBody("LS", first), 200)
		want("another count's mark stays", openCount(counter), 2)
		ok(counter, "POST", closePath, closeBody("  "+strings.Repeat("é", 500)+"  ", first), 200)
		wantOK(early(p, 1)) // arrives after the close
		ok(counter, "POST", closePath, closeBody("again", first), 200)
		want("closed, with person and reason", count(`SELECT count(*) FROM stock_count_late_sales WHERE movement_id=$1
			AND resolution='closed' AND resolved_by=$2 AND note=$3 AND resolved_count_id IS NULL`, first, creator, strings.Repeat("é", 500)), 1)
		want("the unnamed and the later mark stay open", count(`SELECT count(*) FROM stock_count_late_sales WHERE resolved_at IS NULL`), 2)
		want("second still open", count(`SELECT count(*) FROM stock_count_late_sales WHERE movement_id=$1 AND resolved_at IS NULL`, second), 1)
		for _, l := range lateOf(id) {
			if l["movementId"] == first && (l["resolution"] != "closed" || l["resolvedByName"] != "LS creator" || l["note"] == nil || l["resolvedAt"] == nil) {
				t.Fatalf("closed mark: %v", l)
			}
		}
	})

	sub("the new routes need manage_stock_count", func(t *testing.T) {
		clean()
		cashier := token(user, "cashier", outlet, "create_order")
		id := counted(newProduct(10), 10)
		for _, c := range []struct {
			method, path string
			body         any
		}{
			{"GET", "/stock-counts/late-sales/open-count", nil},
			{"POST", "/stock-counts/" + id + "/recount", nil},
			{"POST", "/stock-counts/" + id + "/late-sales/close", map[string]any{"movementIds": []string{id}, "note": "LS"}},
			{"GET", "/inventory/count-readiness", nil},
		} {
			ok(cashier, c.method, c.path, c.body, 403)
		}
	})

	sub("count readiness names quiet tablets and sales waiting for review", func(t *testing.T) {
		tablet := func(dev, outletID, code string, ago time.Duration) {
			exec(`INSERT INTO pos_devices(device_id,outlet_id,code,registered_at,last_seen_at) VALUES($1,$2,$3,now()-interval '90 days',$4)`,
				"00000000-0000-4000-8d60-"+dev, outletID, code, time.Now().Add(-ago))
		}
		tablet("000000000001", outlet, "LSA", 4*time.Minute)
		tablet("000000000002", outlet, "LSB", 20*time.Minute)
		tablet("000000000003", outlet, "LSC", 31*24*time.Hour)
		tablet("000000000004", outlet, "LSD", 2*time.Hour)
		tablet("000000000004", otherOutlet, "LSE", time.Minute) // the same tablet lives elsewhere now
		review := func(key, at, captured, op string, resolved bool) {
			exec(`INSERT INTO sync_review_items(idempotency_key,outlet_id,captured_outlet_id,op_type,payload,client_created_at,reported_by,
				resolved_at,resolved_by,resolution_note)
				VALUES($1,$2,NULLIF($3,'')::uuid,$4,'{}',now(),$5,CASE WHEN $6 THEN now() END,CASE WHEN $6 THEN $5::uuid END,CASE WHEN $6 THEN 'LS' END)`,
				key, at, captured, op, user, resolved)
		}
		review("lsr1", outlet, "", "order", false)
		review("lsr2", otherOutlet, outlet, "order", false) // sold here, reported elsewhere
		review("lsr3", outlet, otherOutlet, "order", false)
		review("lsr4", outlet, "", "void", false)
		review("lsr5", outlet, "", "order", true)
		review("lsr6", outlet, "", "refund", false)
		review("lsr7", outlet, "", "transfer_receive", false)
		review("lsr8", outlet, "", "cash_flow", false) // moves no stock
		data := ok(counter, "GET", "/inventory/count-readiness", nil, 200)["data"].(map[string]any)
		got := map[string]any{}
		for _, v := range data["tablets"].([]any) {
			tb := v.(map[string]any)
			if tb["lastSeenAt"] == nil {
				t.Fatalf("tablet without a time: %v", tb)
			}
			got[tb["code"].(string)] = tb["quiet"]
		}
		if len(got) != 2 || got["LSA"] != false || got["LSB"] != true {
			t.Fatalf("tablets: %v", got)
		}
		if data["waitingReviewSales"] != float64(5) { // two sales, a void, a refund, a receipt
			t.Fatalf("waiting: %v", data["waitingReviewSales"])
		}
	})

	sub("a warehouse count reads counted_seq from the warehouse's movements", func(t *testing.T) {
		const wh = "00000000-0000-4000-8d50-000000000001"
		exec(`INSERT INTO warehouses(id,name) VALUES($1,'LS warehouse')`, wh)
		p := newProduct(0)
		exec(`INSERT INTO warehouse_variant_stock(warehouse_id,product_id,variant_size,stock) VALUES($1,$2,'110ml',10)`, wh, p)
		save := func(actual int) string {
			id, err := wr.CreateStockCount(ctx, "", admin, true, write.StockCountCreate{Name: "LS warehouse", WarehouseID: wh, Items: []write.StockCountItem{countLine(p, nil)}})
			if err != nil {
				cur.Fatal(err)
			}
			for _, u := range []write.StockCountUpdate{{Status: "in_progress"}, {Items: []write.StockCountItem{countLine(p, n(actual))}}} {
				if err := wr.UpdateStockCountBy(ctx, id, "", admin, true, u); err != nil {
					cur.Fatal(err)
				}
			}
			return id
		}
		if err := wr.CompleteStockCountBy(ctx, save(8), "", admin, true, nil); err != nil {
			t.Fatal(err)
		}
		id := save(8)
		want("counted_seq", count(`SELECT count(*) FROM stock_count_items WHERE stock_count_id=$1
			AND counted_seq=(SELECT max(seq) FROM stock_movements WHERE location_type='warehouse' AND product_id=$2)`, id, p), 1)
	})

	lineState := func(id, pid string) string {
		cur.Helper()
		return str(`SELECT format('%s/%s', coalesce(actual_qty::text,'-'), coalesce(baseline_qty::text,'-'))
			FROM stock_count_items WHERE stock_count_id=$1 AND product_id=$2`, id, pid)
	}
	wantLine := func(what, id, pid, exp string) {
		cur.Helper()
		if got := lineState(id, pid); got != exp {
			cur.Errorf("%s: number/baseline = %s, want %s", what, got, exp)
		}
	}
	// answer saves one line with the answer to the question about its latest movement.
	answer := func(id, pid string, actual int, when string) {
		cur.Helper()
		seen := int64(count(`SELECT coalesce(max(seq),0)::int FROM stock_movements WHERE product_id=$1`, pid))
		if err := typed(id, pid, actual, seen, when); err != nil {
			cur.Fatal(err)
		}
	}

	sub("typed: a corrected answer counts although the number is the same", func(t *testing.T) {
		clean()
		p := newProduct(10)
		id := start(p)
		wantOK(late(p, 2))
		answer(id, p, 8, "before_movement") // picked by mistake
		answer(id, p, 8, "after_movement")
		wantLine("after", id, p, "8/8")
		complete(id)
		want("stock", stockOf(p), 8)

		q := newProduct(10)
		id = start(q)
		wantOK(late(q, 2))
		answer(id, q, 10, "after_movement") // the shelf was counted before the sale
		answer(id, q, 10, "before_movement")
		wantLine("before", id, q, "10/-")
		complete(id)
		want("stock", stockOf(q), 8)
	})

	sub("typed: an answer does not move a line that was right before a later sale", func(t *testing.T) {
		clean()
		p := newProduct(10)
		id := start(p)
		answer(id, p, 10, "") // nothing moved yet
		wantOK(late(p, 1))
		for _, when := range []string{"after_movement", "before_movement"} {
			if err := typed(id, p, 10, 0, when); err != nil {
				t.Fatalf("%s on an unchanged line: %v", when, err)
			}
			wantLine(when, id, p, "10/10")
		}
		complete(id)
		want("stock", stockOf(p), 9)
	})

	sub("typed: a number corrected after a later sale keeps what it was compared with", func(t *testing.T) {
		clean()
		p := newProduct(10)
		id := start(p)
		wantOK(late(p, 2))
		answer(id, p, 9, "after_movement") // a typing mistake: the shelf held 8
		wantOK(late(p, 1))
		q := wantMoved(typed(id, p, 8, 0, ""), p, -1) // only what came after the stored number
		want("movements asked about", q.MovementCount, 1)
		answer(id, p, 8, "before_movement")
		wantLine("corrected", id, p, "8/8")
		complete(id)
		want("stock", stockOf(p), 7)
		want("marks", marks(p), 0)
	})

	sub("typed: the question tells the first and the last time of sale", func(t *testing.T) {
		clean()
		p := newProduct(10)
		id := start(p)
		first, last := time.Now().Add(-3*time.Hour), time.Now().Add(-2*time.Hour)
		wantOK(soldAt(first, p, 1))
		wantOK(soldAt(last, p, 2))
		q := wantMoved(typed(id, p, 9, 0, ""), p, -3)
		want("movements", q.MovementCount, 2)
		if q.FirstMovedAt.Sub(first).Abs() > time.Minute || q.LastMovedAt.Sub(last).Abs() > time.Minute {
			t.Errorf("first %v last %v, want the times of sale %v and %v", q.FirstMovedAt, q.LastMovedAt, first, last)
		}
	})

	sub("typed: a warehouse line that moved is asked about", func(t *testing.T) {
		const wh = "00000000-0000-4000-8d50-000000000009"
		exec(`INSERT INTO warehouses(id,name) VALUES($1,'LS warehouse 2')`, wh)
		p := newProduct(0)
		exec(`INSERT INTO warehouse_variant_stock(warehouse_id,product_id,variant_size,stock) VALUES($1,$2,'110ml',10)`, wh, p)
		id, err := wr.CreateStockCount(ctx, "", admin, true, write.StockCountCreate{Name: "LS warehouse 2", WarehouseID: wh, Items: []write.StockCountItem{countLine(p, nil)}})
		if err != nil {
			t.Fatal(err)
		}
		if err := wr.UpdateStockCountBy(ctx, id, "", admin, true, write.StockCountUpdate{Status: "in_progress"}); err != nil {
			t.Fatal(err)
		}
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if _, err := ledger.RecordDeltas(ctx, tx, ledger.Document{Key: "ls-wh-move", Kind: ledger.KindAdjust,
			LocationType: ledger.LocWarehouse, LocationID: wh, RefType: "adjustment", OccurredAt: time.Now(),
			Lines: []ledger.Line{{ProductID: p, VariantSize: "110ml", Qty: -2, DedupeKey: "ls-wh-move:1"}}}); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		item := countLine(p, n(8))
		item.MovementSeen = new(int64)
		wantMoved(wr.UpdateStockCountBy(ctx, id, "", admin, true, write.StockCountUpdate{Items: []write.StockCountItem{item}}), p, -2)
		if err := wr.UpdateStockCountBy(ctx, id, "", admin, true, write.StockCountUpdate{Status: "cancelled"}); err != nil {
			t.Fatal(err)
		}
	})

	// saleWhileSaving holds the count's lines so that save stops at its write, commits a sale in that
	// gap and then lets the save go on.
	saleWhileSaving := func(id, pid string, save func() error) error {
		cur.Helper()
		hold, err := pool.Begin(ctx)
		if err != nil {
			cur.Fatal(err)
		}
		defer hold.Rollback(ctx)
		if _, err := hold.Exec(ctx, `SELECT 1 FROM stock_count_items WHERE stock_count_id=$1 FOR UPDATE`, id); err != nil {
			cur.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- save() }()
		for wait := 0; count(`SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%UPDATE stock_count_items%'`) == 0; wait++ {
			if wait > 200 {
				cur.Fatal("the save never reached its write")
			}
			time.Sleep(10 * time.Millisecond)
		}
		wantOK(late(pid, 1))
		if err := hold.Rollback(ctx); err != nil {
			cur.Fatal(err)
		}
		return <-done
	}

	sub("typed: a sale committed during the save refuses it", func(t *testing.T) {
		clean()
		p := newProduct(10)
		id := start(p)
		wantOK(late(p, 2))
		seen := int64(count(`SELECT max(seq)::int FROM stock_movements WHERE product_id=$1`, p))
		err := saleWhileSaving(id, p, func() error { return typed(id, p, 8, seen, "after_movement") })
		wantMoved(err, p, -3)
		wantLine("nothing stored", id, p, "-/-")
	})

	sub("scanner: a sale committed during the save makes the preview stale", func(t *testing.T) {
		clean()
		p := newProduct(10)
		id := start(p)
		wantOK(late(p, 2))
		req := write.ImportRequest{Kind: csvimport.KindStockCount, TargetID: id, OutletID: outlet, UserID: user,
			CSV: "sku,counted_qty\n" + str(`SELECT sku FROM product_variants WHERE product_id=$1`, p) + ",8\n", DryRun: true}
		prev, err := wr.RunImport(ctx, req)
		if err != nil {
			t.Fatal(err)
		}
		req.DryRun, req.Key, req.MovedChoice = false, "ls-scan-gap", "after_movement"
		req.FileSHA256, req.ExpectedCount = prev.Count.FileSHA256, &prev.Count.Summary
		var res write.ImportResult
		if err := saleWhileSaving(id, p, func() (e error) { res, e = wr.RunImport(ctx, req); return e }); err != nil {
			t.Fatal(err)
		}
		if res.Outcome != write.ImportStale {
			t.Errorf("outcome %v, want stale", res.Outcome)
		}
		wantLine("nothing stored", id, p, "-/-")
	})

	sub("a sale the count was told it did not weigh can be voided without a choice", func(t *testing.T) {
		clean()
		p := newProduct(10)
		id := start(p)
		orderID := syncedOrder(late(p, 2))
		answer(id, p, 10, "before_movement")
		complete(id)
		want("stock after the count", stockOf(p), 8)
		in := service.VoidInput{OutletID: outlet, OrderID: orderID, Reason: "salah_barang", Mode: service.VoidModeNone,
			Source: service.VoidSourceBackoffice, UserID: admin, UserName: "LS admin", DeviceID: "bo",
			ClientVoidUUID: "00000000-0000-4000-8d30-000000000005", CanVoidAny: true}
		preview, err := svc.VoidPreview(ctx, outlet, orderID, in)
		if err != nil {
			t.Fatal(err)
		}
		if len(preview.Lines) != 1 || preview.Lines[0].CountedAfter {
			t.Errorf("preview: %+v", preview.Lines)
		}
		if _, err := svc.VoidOrder(ctx, in); err != nil {
			t.Fatal(err)
		}
		want("stock after the void", stockOf(p), 10)
	})

	sub("a replacement of a sale stored without its time of sale uses the device's time", func(t *testing.T) {
		clean()
		p := newProduct(10)
		id := counted(p, 8) // the goods are already off the shelf
		orderID := syncedOrder(late(p, 2))
		// As the server of before stored it: no time of sale, and no mark.
		exec(`UPDATE stock_movements SET sold_at=NULL WHERE ref_id=$1`, orderID)
		exec(`UPDATE orders SET client_created_at=$2 WHERE id=$1`, orderID, time.Now().Add(-time.Hour))
		replaceSkipped(orderID, p, 2) // stored after the count: the void restocks
		want("stock", stockOf(p), 6)
		want("open marks", openOn(p, id), 1)

		// Without the device's time either, the server's is all there is.
		q := newProduct(10)
		id = counted(q, 8)
		orderID = syncedOrder(late(q, 2))
		exec(`UPDATE stock_movements SET sold_at=NULL WHERE ref_id=$1`, orderID)
		exec(`UPDATE orders SET client_created_at=NULL WHERE id=$1`, orderID)
		replaceSkipped(orderID, q, 2)
		want("stock without any time", stockOf(q), 6)
		want("marks without any time", openOn(q, id), 0)
	})

	sub("a recount leaves out closed marks and needs a completed count", func(t *testing.T) {
		clean()
		p, q := newProduct(10), newProduct(10)
		id := countedBoth(p, q)
		wantOK(early(p, 1))
		wantOK(early(q, 1))
		closed := str(`SELECT movement_id::text FROM stock_count_late_sales WHERE product_id=$1`, p)
		if err := wr.CloseLateSales(ctx, id, outlet, admin, []string{closed}, "LS"); err != nil {
			t.Fatal(err)
		}
		re, err := wr.RecountLateSales(ctx, id, outlet, admin)
		if err != nil {
			t.Fatal(err)
		}
		want("lines", count(`SELECT count(*) FROM stock_count_items WHERE stock_count_id=$1`, re), 1)
		want("the open one", count(`SELECT count(*) FROM stock_count_items WHERE stock_count_id=$1 AND product_id=$2`, re, q), 1)
		if _, err := wr.RecountLateSales(ctx, re, outlet, admin); !errors.Is(err, write.ErrCountState) {
			t.Errorf("a running count: %v", err)
		}
	})

	sub("closing is tried again after a lock conflict", func(t *testing.T) {
		clean()
		p := newProduct(10)
		id := counted(p, 10)
		wantOK(early(p, 1))
		mark := str(`SELECT movement_id::text FROM stock_count_late_sales WHERE product_id=$1`, p)
		exec(`CREATE SEQUENCE ls_conflict`)
		exec(`CREATE FUNCTION ls_conflict() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
			IF nextval('ls_conflict') = 1 THEN RAISE EXCEPTION 'LS conflict' USING ERRCODE = '40P01'; END IF;
			RETURN NEW; END $$`)
		exec(`CREATE TRIGGER ls_conflict BEFORE UPDATE ON stock_count_late_sales FOR EACH ROW EXECUTE FUNCTION ls_conflict()`)
		defer exec(`DROP FUNCTION ls_conflict() CASCADE`)
		if err := wr.CloseLateSales(ctx, id, outlet, admin, []string{mark}, "LS"); err != nil {
			t.Fatal(err)
		}
		want("open marks", openOn(p, id), 0)
	})

	// Returns, cancellations and deliveries that arrive after a count.
	// envAt is the envelope of something done on the tablet ago; 0 = now, with the tablet's clock only.
	envAt := func(ago time.Duration) map[string]any {
		env := map[string]any{"v": 1, "outletId": outlet, "userId": user, "deviceId": device, "capturedAt": time.Now().UTC().Format(time.RFC3339Nano)}
		if ago > 0 {
			const offline = 30 * time.Minute
			c := syncpkg.SignContact(key, device, time.Now().Add(-ago-offline))
			env["contact"] = map[string]any{"at": c.At, "sig": c.Sig}
			env["offlineMs"] = offline.Milliseconds()
		}
		return env
	}
	lateUUID := 0
	op := func(kind, orderID string, env map[string]any, extra map[string]any) map[string]any {
		lateUUID++
		uid := fmt.Sprintf("00000000-0000-4000-8d70-%012d", lateUUID)
		payload := map[string]any{"orderId": orderID, "deviceId": device, "orderUuid": uid}
		for k, v := range extra {
			payload[k] = v
		}
		item := map[string]any{"type": kind, "idempotencyKey": device + ":" + uid, "payload": payload}
		if env != nil {
			item["envelope"] = env
		}
		return item
	}
	// refundAgo is a refund of the whole sale, or of the named lines, made on the tablet ago.
	refundAgo := func(ago time.Duration, orderID string, lines ...int) map[string]any {
		extra := map[string]any{"reason": "salah"}
		if len(lines) > 0 {
			var items []map[string]any
			for _, l := range lines {
				items = append(items, map[string]any{"lineNo": l, "quantity": 1})
			}
			extra["items"] = items
		}
		return op("refund", orderID, envAt(ago), extra)
	}
	returnMarks := func(pid, kind string) int {
		cur.Helper()
		return count(`SELECT count(*) FROM stock_count_late_sales l JOIN stock_movements m ON m.id=l.movement_id
			WHERE l.product_id=$1 AND m.kind=$2 AND l.resolved_at IS NULL`, pid, kind)
	}
	const ago = 30 * time.Minute
	// kindOfFirst is the kind the API names for a count's first mark.
	kindOfFirst := func(id string) any {
		cur.Helper()
		list, _ := ok(counter, "GET", "/stock-counts/"+id, nil, 200)["data"].(map[string]any)["lateSales"].([]any)
		if len(list) == 0 {
			return nil
		}
		return list[0].(map[string]any)["kind"]
	}

	sub("a refund made before the count that arrives after it is marked and a recount settles it", func(t *testing.T) {
		clean()
		p := newProduct(10)
		orderID := syncedOrder(late(p, 1))
		item := refundAgo(ago, orderID) // the bottle is back on the shelf
		id := counted(p, 10)
		if res := wantOK(item); res["status"] != "ok" {
			t.Fatalf("status: %v", res)
		}
		want("stock one too high", stockOf(p), 11)
		want("open mark", openOn(p, id), 1)
		want("of the refund", returnMarks(p, "refund"), 1)
		want("the mark says when", count(`SELECT count(*) FROM stock_count_late_sales l JOIN stock_movements m ON m.id=l.movement_id
			WHERE l.product_id=$1 AND l.qty=1 AND l.sold_at=m.sold_at AND l.order_id=m.ref_id
			  AND m.sold_at BETWEEN now()-interval '31 minutes' AND now()-interval '29 minutes'`, p), 1)
		wantOK(item)
		want("the same batch again: still one mark", marks(p), 1)
		if got := kindOfFirst(id); got != "refund" {
			t.Errorf("kind: %v", got)
		}
		counted(p, 10)
		want("settled", openOn(p, id), 0)
		want("recounted", count(`SELECT count(*) FROM stock_count_late_sales WHERE product_id=$1 AND resolution='recounted'`, p), 1)
	})

	sub("a refund that lands between saving the line and completing is marked", func(t *testing.T) {
		clean()
		p := newProduct(10)
		orderID := syncedOrder(late(p, 1))
		item := refundAgo(ago, orderID)
		id := start(p)
		saveLine(id, p, n(10))
		wantOK(item)
		want("no mark while the count runs", marks(p), 0)
		complete(id)
		want("open mark", openOn(p, id), 1)
		want("stock", stockOf(p), 11)
	})

	sub("with approval on a refund is marked at approval", func(t *testing.T) {
		clean()
		exec(`INSERT INTO app_settings(id,inventory_approval_required) VALUES(1,true)
			ON CONFLICT (id) DO UPDATE SET inventory_approval_required=true`)
		defer exec(`UPDATE app_settings SET inventory_approval_required=false WHERE id=1`)
		p := newProduct(10)
		orderID := syncedOrder(late(p, 1))
		item := refundAgo(ago, orderID)
		id := start(p)
		saveLine(id, p, n(10))
		wantOK(item)
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if err := wr.SubmitStockCountTx(ctx, tx, id, outlet, user, false, write.CountSubmit{ReasonCode: "count_variance"}); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		want("no mark before approval", marks(p), 0)
		tx2, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx2.Rollback(ctx)
		if err := wr.ApproveStockCountTx(ctx, tx2, id, admin, false, ""); err != nil {
			t.Fatal(err)
		}
		if err := tx2.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		want("open mark", openOn(p, id), 1)
	})

	sub("a void whose restock was chosen before a newer count is marked", func(t *testing.T) {
		clean()
		p := newProduct(10)
		orderID := syncedOrder(late(p, 1))
		counted(p, 9)
		choice := str(`SELECT dedupe_key FROM stock_movements WHERE ref_id=$1 AND kind='sale'`, orderID)
		item := op("void", orderID, envAt(0), map[string]any{"reasonCode": "salah_barang", "mode": "none",
			"stockChoices": map[string]string{choice: "restock"}})
		id := counted(p, 10) // the bottle is back on the shelf
		wantOK(item)
		want("stock one too high", stockOf(p), 11)
		want("open mark", openOn(p, id), 1)
		want("of the void", returnMarks(p, "void"), 1)
		wantOK(item)
		want("the same batch again: still one mark", marks(p), 1)
	})

	sub("a refund of a bundle marks every piece", func(t *testing.T) {
		clean()
		pids := []string{newProduct(10), newProduct(10), newProduct(10)}
		orderID := syncedOrder(sale(0, nil, "", soldLine{pids[0], 1}, soldLine{pids[1], 1}, soldLine{pids[2], 1}))
		exec(`UPDATE order_items SET bundle_group=1, bundle_role=(ARRAY['large','atomizer','vial'])[line_no+1] WHERE order_id=$1`, orderID)
		item := refundAgo(ago, orderID)
		id := start(pids...)
		for _, p := range pids {
			saveLine(id, p, n(10))
		}
		complete(id)
		wantOK(item)
		for _, p := range pids {
			want("one mark per piece", openOn(p, id), 1)
		}
	})

	sub("every line of a refund document split into parts is marked", func(t *testing.T) {
		clean()
		const lines = 201 // one more than a ledger document holds
		p := newProduct(500)
		sold := make([]soldLine, lines)
		for i := range sold {
			sold[i] = soldLine{p, 1}
		}
		orderID := syncedOrder(sale(0, nil, "", sold...))
		item := refundAgo(ago, orderID)
		id := counted(p, 500)
		wantOK(item)
		want("parts", count(`SELECT count(DISTINCT document_id) FROM stock_movements WHERE product_id=$1 AND kind='refund'`, p), 2)
		want("every line", openOn(p, id), lines)
	})

	sub("returns that the count did weigh are not marked", func(t *testing.T) {
		clean()
		p := newProduct(10)
		// Made after the count.
		orderID := syncedOrder(late(p, 2))
		counted(p, 8)
		wantOK(refundAgo(0, orderID, 0))
		want("refund after the count", marks(p), 0)

		// A sale and a first refund stored before a count that weighed both, then a refund in the Backoffice:
		// neither the sale nor the first refund is looked at again.
		q := newProduct(10)
		orderID = syncedOrder(sale(ago, nil, "", soldLine{q, 1}, soldLine{q, 1}))
		wantOK(refundAgo(ago, orderID, 0))
		counted(q, 9)
		if err := svc.Refund(ctx, service.RefundInput{OutletID: outlet, OrderID: orderID, Reason: "LS", UserID: admin, UserName: "LS admin",
			Items: []service.RefundItemInput{{LineNo: 1, Quantity: 1}}}); err != nil {
			t.Fatal(err)
		}
		want("an online refund of a sale counted correctly", marks(q), 0)
		want("it has the time it was made", count(`SELECT count(*) FROM stock_movements WHERE product_id=$1 AND kind='refund'
			AND sold_at BETWEEN now()-interval '1 minute' AND now()`, q), 1)

		// No envelope, so no time from the tablet.
		r := newProduct(10)
		orderID = syncedOrder(late(r, 1))
		counted(r, 10)
		wantOK(op("refund", orderID, nil, map[string]any{"reason": "salah"}))
		want("no evidence", marks(r), 0)

		// A return at another outlet is online, so it is made when it arrives.
		x := newProduct(10)
		orderID = syncedOrder(late(x, 1))
		const shift = "00000000-0000-4000-8d80-000000000001"
		exec(`INSERT INTO shifts(id,outlet_id,cashier_id,cashier_name,status,opened_at,starting_cash)
			VALUES($1,$2,$3,'LS','open',now(),0)`, shift, otherOutlet, otherManager)
		exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'110ml',5)`, otherOutlet, x)
		there, err := wr.CreateStockCount(ctx, otherOutlet, otherManager, false, write.StockCountCreate{Name: "LS other", Items: []write.StockCountItem{countLine(x, nil)}})
		if err != nil {
			t.Fatal(err)
		}
		if err := wr.UpdateStockCountBy(ctx, there, otherOutlet, otherManager, false, write.StockCountUpdate{Status: "in_progress"}); err != nil {
			t.Fatal(err)
		}
		if err := wr.CompleteStockCountBy(ctx, there, otherOutlet, otherManager, false, []write.StockCountItem{countLine(x, n(5))}); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.RefundCrossOutlet(ctx, service.RefundInput{OutletID: otherOutlet, OrderID: orderID, Reason: "LS", ShiftID: shift,
			UserID: otherManager, UserName: "LS manager", DeviceID: "bo", ClientRefundUUID: "00000000-0000-4000-8d80-000000000002"}); err != nil {
			t.Fatal(err)
		}
		want("return at another outlet", marks(x), 0)
	})

	sub("a mark that cannot be written never stops a refund or a void", func(t *testing.T) {
		clean()
		p := newProduct(10)
		first := syncedOrder(late(p, 1))
		second := syncedOrder(late(p, 1))
		refund := refundAgo(ago, first)
		void := op("void", second, envAt(0), map[string]any{"reasonCode": "salah_barang", "mode": "none",
			"stockChoices": map[string]string{str(`SELECT dedupe_key FROM stock_movements WHERE ref_id=$1 AND kind='sale'`, second): "restock"}})
		counted(p, 10)
		exec(`ALTER TABLE stock_count_late_sales RENAME TO stock_count_late_sales_away`)
		a, errA := send(refund)
		b, errB := send(void)
		exec(`ALTER TABLE stock_count_late_sales_away RENAME TO stock_count_late_sales`)
		if errA != nil || errB != nil || a["status"] != "ok" || b["status"] != "ok" {
			t.Fatalf("must be accepted: %v %v %v %v", a, errA, b, errB)
		}
		want("stock moved", stockOf(p), 12)
		want("marks", marks(p), 0)
	})

	sub("a void that lands between saving the line and completing is marked", func(t *testing.T) {
		clean()
		p := newProduct(10)
		orderID := syncedOrder(late(p, 1))
		choice := str(`SELECT dedupe_key FROM stock_movements WHERE ref_id=$1 AND kind='sale'`, orderID)
		item := op("void", orderID, envAt(ago), map[string]any{"reasonCode": "salah_barang", "mode": "none",
			"stockChoices": map[string]string{choice: "restock"}})
		id := start(p)
		saveLine(id, p, n(10)) // the bottle is back on the shelf
		wantOK(item)
		want("no mark while the count runs", marks(p), 0)
		complete(id)
		want("stock", stockOf(p), 11)
		want("open mark", openOn(p, id), 1)
		want("of the void", returnMarks(p, "void"), 1)
	})

	sub("an online void has the time it was made", func(t *testing.T) {
		clean()
		p := newProduct(10)
		orderID := syncedOrder(late(p, 1))
		if _, err := svc.VoidOrder(ctx, service.VoidInput{OutletID: outlet, OrderID: orderID, Reason: "salah_barang",
			Mode: service.VoidModeNone, Source: service.VoidSourceBackoffice, UserID: admin, UserName: "LS admin",
			DeviceID: "bo", ClientVoidUUID: "00000000-0000-4000-8d30-0000000000f1", CanVoidAny: true}); err != nil {
			t.Fatal(err)
		}
		want("sold_at", count(`SELECT count(*) FROM stock_movements WHERE product_id=$1 AND kind='void'
			AND sold_at BETWEEN now()-interval '1 minute' AND now()`, p), 1)
	})

	sub("refunds in parallel with a completion: no deadlock, one mark each", func(t *testing.T) {
		clean()
		const refunds = 8
		a, b := newProduct(100), newProduct(100)
		items := make([]map[string]any, refunds)
		for i := range items {
			first, second := a, b
			if i%2 == 1 {
				first, second = b, a
			}
			items[i] = refundAgo(ago, syncedOrder(sale(0, nil, "", soldLine{first, 1}, soldLine{second, 1})))
		}
		id := start(a, b)
		saveLine(id, a, n(100))
		saveLine(id, b, n(100-refunds))
		errs := make(chan error, refunds+1)
		for _, item := range items {
			go func() {
				res, err := send(item)
				if err == nil && res["status"] != "ok" {
					err = fmt.Errorf("refund: %v", res)
				}
				errs <- err
			}()
		}
		go func() { errs <- wr.CompleteStockCountBy(ctx, id, outlet, user, false, nil) }()
		for range refunds + 1 {
			if err := <-errs; err != nil {
				t.Error(err)
			}
		}
		want("marks a", openOn(a, id), refunds)
		want("marks b", openOn(b, id), refunds)
	})

	// Deliveries: the goods are on the shelf from the first time their count was confirmed on the tablet.
	const (
		depot    = "00000000-0000-4000-8d50-0000000000a1"
		approver = "00000000-0000-4000-8d00-0000000000b1"
		pin      = "135790"
	)
	hash, err := rules.HashPassword(pin)
	if err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO warehouses(id,name) VALUES($1,'LS depot')`, depot)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role) VALUES($1,'lsb@example.invalid','x','LS second admin','admin')`, approver)
	exec(`UPDATE users SET receive_pin_hash=$2, receive_pin_set_at=now() WHERE id=$1`, admin, hash)
	// sent makes a transfer of 5 bottles of pid to the outlet.
	sent := func(pid string) string {
		cur.Helper()
		exec(`INSERT INTO warehouse_variant_stock(warehouse_id,product_id,variant_size,stock) VALUES($1,$2,'110ml',50)`, depot, pid)
		id, err := wr.CreateTransfer(ctx, admin, write.TransferCreate{
			Source: write.TransferLoc{Kind: "warehouse", ID: depot}, Dest: write.TransferLoc{Kind: "outlet", ID: outlet},
			Items: []write.TransferItemInput{{ProductID: pid, VariantSize: "110ml", Qty: 5}},
		})
		if err != nil {
			cur.Fatal(err)
		}
		if err := wr.SendTransferBy(ctx, id, admin); err != nil {
			cur.Fatal(err)
		}
		return id
	}
	reasonFor := func(got int) string {
		if got == 5 {
			return ""
		}
		return "selisih"
	}
	receiveItems := func(pid string, got int) []write.TransferReceiveItem {
		return []write.TransferReceiveItem{{ProductID: pid, VariantSize: "110ml", ReceivedQty: got}}
	}
	receipts := 0
	// grant is what the tablet asks for when the count is confirmed with a PIN.
	grant := func(transferID, pid string, got int) (receiptKey, grantID string) {
		cur.Helper()
		receipts++
		receiptKey = fmt.Sprintf("%s:receipt-%d", device, receipts)
		res, err := wr.MintReceiveApproval(ctx, write.MintInput{OutletID: outlet, RequesterID: user, DeviceID: device,
			TransferID: transferID, ReceiptKey: receiptKey, ApproverID: admin, PIN: pin, Items: receiveItems(pid, got), Reason: reasonFor(got)})
		if err != nil {
			cur.Fatal(err)
		}
		return receiptKey, res.GrantID
	}
	receipt := func(transferID, pid string, got int, receiptKey, grantID string) map[string]any {
		return map[string]any{"type": "transfer_receive", "idempotencyKey": receiptKey, "envelope": envAt(0), "payload": map[string]any{
			"transferId": transferID, "approvalGrantId": grantID, "discrepancyReason": reasonFor(got),
			"items": []map[string]any{{"productId": pid, "variantSize": "110ml", "receivedQty": got}}}}
	}
	// expire makes a grant one of thirteen hours ago that was never used.
	expire := func(grantID string) {
		cur.Helper()
		exec(`UPDATE transfer_receive_approvals SET issued_at=now()-interval '13 hours', expires_at=now()-interval '1 hour' WHERE id=$1`, grantID)
	}
	sub("a delivery confirmed before the count that arrives after it is marked", func(t *testing.T) {
		clean()
		p := newProduct(10)
		tr := sent(p)
		rk, g := grant(tr, p, 5)
		id := counted(p, 15)
		wantOK(receipt(tr, p, 5, rk, g))
		want("stock", stockOf(p), 20)
		want("open mark", openOn(p, id), 1)
		if got := kindOfFirst(id); got != "transfer_in" {
			t.Errorf("kind: %v", got)
		}
		// The same between saving the line and completing.
		q := newProduct(10)
		tr = sent(q)
		rk, g = grant(tr, q, 5)
		id = start(q)
		saveLine(id, q, n(15))
		wantOK(receipt(tr, q, 5, rk, g))
		complete(id)
		want("marked at completion", openOn(q, id), 1)
		// Made after the count.
		x := newProduct(10)
		tr = sent(x)
		counted(x, 10)
		rk, g = grant(tr, x, 5)
		wantOK(receipt(tr, x, 5, rk, g))
		want("confirmed after the count", marks(x), 0)
	})

	sub("a delivery with a difference is marked when it is approved", func(t *testing.T) {
		clean()
		p := newProduct(10)
		tr := sent(p)
		rk, g := grant(tr, p, 4)
		id := counted(p, 14)
		exec(`INSERT INTO app_settings(id,inventory_approval_required) VALUES(1,true)
			ON CONFLICT (id) DO UPDATE SET inventory_approval_required=true`)
		defer exec(`UPDATE app_settings SET inventory_approval_required=false WHERE id=1`)
		wantOK(receipt(tr, p, 4, rk, g))
		want("held", marks(p), 0)
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		if err := wr.ApproveTransferReceiveTx(ctx, tx, tr, str(`SELECT id::text FROM transfer_receive_requests WHERE transfer_id=$1`, tr), approver, ""); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		want("stock", stockOf(p), 18)
		want("open mark", openOn(p, id), 1)
	})

	sub("a delivery done again after its grant expired keeps the first time", func(t *testing.T) {
		clean()
		p, q := newProduct(10), newProduct(10)
		onTablet, inBackoffice := sent(p), sent(q)
		_, first := grant(onTablet, p, 5)
		expire(first)
		_, second := grant(inBackoffice, q, 5)
		expire(second)
		idP, idQ := counted(p, 15), counted(q, 15)
		rk, g := grant(onTablet, p, 5)
		wantOK(receipt(onTablet, p, 5, rk, g))
		want("done again under a new key", openOn(p, idP), 1)
		if err := wr.ReceiveTransfer(ctx, inBackoffice, write.TransferReceive{Items: receiveItems(q, 5)},
			write.ReceiveMeta{ReceivedBy: admin, ReceivedVia: "backoffice"}); err != nil {
			t.Fatal(err)
		}
		want("done in the Backoffice", openOn(q, idQ), 1)
	})

	sub("typed: a delivery booked during the count is asked about by when it was counted in", func(t *testing.T) {
		clean()
		p := newProduct(10)
		tr := sent(p)
		id := start(p)
		exec(`UPDATE stock_counts SET started_at=started_at-interval '10 minutes' WHERE id=$1`, id)
		rk, g := grant(tr, p, 5)
		exec(`UPDATE transfer_receive_approvals SET issued_at=issued_at-interval '5 minutes' WHERE id=$1`, g)
		wantOK(receipt(tr, p, 5, rk, g)) // the shelf was weighed between the two: 15
		var countedIn time.Time
		if err := pool.QueryRow(ctx, `SELECT issued_at FROM transfer_receive_approvals WHERE id=$1`, g).Scan(&countedIn); err != nil {
			t.Fatal(err)
		}
		q := wantMoved(typed(id, p, 15, 0, ""), p, 5)
		if !q.FirstMovedAt.Equal(countedIn) || !q.LastMovedAt.Equal(countedIn) {
			t.Errorf("first %v last %v, want the time the goods were counted in %v", q.FirstMovedAt, q.LastMovedAt, countedIn)
		}
		answer(id, p, 15, "after_movement")
		complete(id)
		want("stock", stockOf(p), 15)
		want("marks", marks(p), 0)
	})

	sub("a mark that cannot be written never stops a delivery", func(t *testing.T) {
		clean()
		p := newProduct(10)
		tr := sent(p)
		rk, g := grant(tr, p, 5)
		counted(p, 15)
		exec(`ALTER TABLE stock_count_late_sales RENAME TO stock_count_late_sales_away`)
		res, err := send(receipt(tr, p, 5, rk, g))
		exec(`ALTER TABLE stock_count_late_sales_away RENAME TO stock_count_late_sales`)
		if err != nil || res["status"] != "ok" {
			t.Fatalf("receipt must be accepted: %v %v", res, err)
		}
		want("stock", stockOf(p), 20)
		want("marks", marks(p), 0)
	})
}
