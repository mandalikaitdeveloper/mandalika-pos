package handlers

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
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
	tok, err := auth.IssueAccess(secret, time.Hour, user, "cashier", outlet, []string{"create_order", "void_any"})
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
		want("sale and replacement", openOn(p, id), 2)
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
}
