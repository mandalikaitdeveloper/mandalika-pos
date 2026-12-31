package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/config"
	mw "github.com/mandalika/pos-backend/internal/middleware"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/service"
	syncpkg "github.com/mandalika/pos-backend/internal/sync"
	"github.com/mandalika/pos-backend/internal/write"
)

// What belongs to a shift: a sale saved after the close is marked, and both void paths read
// the mark (opt-in fresh synthetic cluster, port 26508, prefix SHC).
func TestShiftCashPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "SHC", 26508)
	const (
		outletA = "00000000-0000-4000-9800-000000000001"
		outletB = "00000000-0000-4000-9800-000000000002"
		cashier = "00000000-0000-4000-9800-000000000011"
		product = "00000000-0000-4000-9800-000000000021"
		device  = "shcdev"
		size    = "110ml"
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
	exec(`INSERT INTO outlets(id,name) VALUES($1,'SHC outlet A'),($2,'SHC outlet B')`, outletA, outletB)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id)
	      VALUES($1,'shc@example.invalid','x','SHC cashier','cashier',$2)`, cashier, outletA)
	exec(`INSERT INTO products(id,name) VALUES($1,'SHC product')`, product)
	exec(`INSERT INTO product_variants(product_id,size,price,stock,sku) VALUES($1,$2,100000,1000,'SHC-1')`, product, size)
	exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,$3,1000)`, outletA, product, size)
	rd, wr, svc := read.New(pool), write.New(pool), service.NewOrderService(pool)
	h := New(rd, nil, auth.NewStore(pool), wr, svc, syncpkg.New(pool, rd, svc, wr), nil)
	secret := []byte("SHC-INTEGRATION-SYNTHETIC-KEY")
	tok, err := auth.IssueAccess(secret, time.Hour, cashier, "cashier", outletA, []string{"create_order"})
	if err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	router.Use(mw.RequireAuth(&config.Config{AccessSecret: secret}))
	router.Post("/sync/batch", h.SyncBatch)
	router.Post("/cash-flows", h.CreateCashFlow)
	router.Get("/cash-flows", h.CashFlows)

	type result struct {
		Status    string `json:"status"`
		OrderID   string `json:"orderId"`
		Code      string `json:"code"`
		Error     string `json:"error"`
		Retryable *bool  `json:"retryable"`
	}
	send := func(item map[string]any) result {
		t.Helper()
		raw, err := json.Marshal(map[string]any{"items": []any{item}})
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "/sync/batch", bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+tok)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		var out struct {
			Data struct {
				Results []result `json:"results"`
			} `json:"data"`
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &out) != nil || len(out.Data.Results) != 1 {
			t.Fatalf("batch %d %s", w.Code, w.Body.String())
		}
		return out.Data.Results[0]
	}

	var seq atomic.Int64
	newID := func() string { return fmt.Sprintf("00000000-0000-4000-9800-a%011d", seq.Add(1)) }
	// openShift closes whatever is open at the outlet and inserts a shift opened an hour ago.
	openShift := func(outlet string) string {
		exec(`UPDATE shifts SET status='closed', closed_at=now() WHERE outlet_id=$1 AND status='open'`, outlet)
		id := newID()
		exec(`INSERT INTO shifts(id,outlet_id,cashier_id,cashier_name,status,opened_at) VALUES($1,$2,$3,'SHC','open',now() - interval '1 hour')`, id, outlet, cashier)
		return id
	}
	items := []service.OrderItem{{ProductID: product, ProductName: "SHC product", VariantSize: size, Price: 100000, Quantity: 1, Subtotal: 100000}}
	saleInput := func(shift string) service.CreateOrderInput {
		return service.CreateOrderInput{
			IdempotencyKey: "shc-sale-" + newID(), OrderUUID: newID(), OutletID: outletA,
			CashierID: cashier, CashierName: "SHC cashier", Items: items,
			PaymentMethod: "cash", AmountPaid: 100000, ShiftID: shift, Offline: true,
		}
	}
	sell := func(shift string) string {
		t.Helper()
		id, dup, _, err := svc.CreateOrder(ctx, saleInput(shift))
		if err != nil || dup {
			t.Fatalf("sale: dup=%v err=%v", dup, err)
		}
		return id
	}
	// begin takes the subtest, so a subtest that fails half way does not keep its locks.
	begin := func(t *testing.T) pgx.Tx {
		t.Helper()
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = tx.Rollback(context.Background()) })
		return tx
	}
	commit := func(tx pgx.Tx) {
		t.Helper()
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
	}
	closeIn := func(tx pgx.Tx, shift string) {
		t.Helper()
		if err := svc.CloseShiftTx(ctx, tx, outletA, shift, 0, nil); err != nil {
			t.Fatal(err)
		}
	}
	closeShift := func(shift string) {
		t.Helper()
		tx := begin(t)
		closeIn(tx, shift)
		commit(tx)
	}
	// waitBlocked returns once a session of this database waits for a lock.
	waitBlocked := func() {
		t.Helper()
		for i := 0; i < 200; i++ {
			if str(`SELECT count(*)::text FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`) != "0" {
				return
			}
			time.Sleep(25 * time.Millisecond)
		}
		t.Fatal("no session is waiting for a lock")
	}
	type saleResult struct {
		id  string
		err error
	}
	// sellAsync starts a sale that is expected to block; wait returns its id.
	sellAsync := func(shift string) (wait func() string) {
		done := make(chan saleResult, 1)
		in := saleInput(shift)
		go func() {
			id, _, _, err := svc.CreateOrder(ctx, in)
			done <- saleResult{id, err}
		}()
		return func() string {
			t.Helper()
			select {
			case r := <-done:
				if r.err != nil {
					t.Fatalf("sale: %v", r.err)
				}
				return r.id
			case <-time.After(20 * time.Second):
				t.Fatal("the sale did not finish")
				return ""
			}
		}
	}
	// saleMissedByClose: the sale's transaction starts before the close, waits for a stock row and
	// commits after it, so it is NOT counted although created_at <= closed_at.
	saleMissedByClose := func(t *testing.T) (shift, orderID string) {
		t.Helper()
		shift = openShift(outletA)
		holder := begin(t)
		if _, err := holder.Exec(ctx, `SELECT 1 FROM outlet_variant_stock WHERE outlet_id=$1 AND product_id=$2 FOR UPDATE`, outletA, product); err != nil {
			t.Fatal(err)
		}
		wait := sellAsync(shift)
		waitBlocked()
		closeShift(shift)
		commit(holder)
		return shift, wait()
	}
	// saleCountedAfterCloseStarted: the close's transaction starts first, the sale commits, then the
	// close counts it, so it IS counted although created_at > closed_at.
	saleCountedAfterCloseStarted := func(t *testing.T) (shift, orderID string) {
		t.Helper()
		shift = openShift(outletA)
		closing := begin(t)
		if _, err := closing.Exec(ctx, `SELECT now()`); err != nil {
			t.Fatal(err)
		}
		orderID = sell(shift)
		closeIn(closing, shift)
		commit(closing)
		return shift, orderID
	}
	mark := func(orderID string) string {
		return str(`SELECT COALESCE(arrived_after_close::text,'null') FROM orders WHERE id=$1`, orderID)
	}
	createdBeforeClose := func(orderID string) string {
		return str(`SELECT (o.created_at <= s.closed_at)::text FROM orders o JOIN shifts s ON s.id=o.shift_id WHERE o.id=$1`, orderID)
	}
	snapshot := func(shift string) string {
		return str(`SELECT total_sales::bigint||'|'||total_orders||'|'||total_refunds::bigint||'|'||cash_sales::bigint||'|'||
		       card_sales::bigint||'|'||transfer_sales::bigint||'|'||qris_sales::bigint||'|'||closed_at::text||'|'||
			       COALESCE(sales_by_method::text,'-')||'|'||COALESCE(drawer::text,'-') FROM shifts WHERE id=$1`, shift)
	}
	corrections := func(shift string) string {
		return str(`SELECT COALESCE(string_agg(kind||':'||method||':'||amount::bigint::text, ',' ORDER BY kind DESC, method, amount), '')
		              FROM shift_corrections WHERE shift_id=$1`, shift)
	}
	backoffice := func(orderID string, mode service.VoidMode) service.VoidInput {
		return service.VoidInput{OutletID: outletA, OrderID: orderID, Reason: service.VoidReasonWrongPayment, Mode: mode,
			Source: service.VoidSourceBackoffice, UserID: cashier, UserName: "SHC cashier", CanVoidAny: true}
	}
	// voidSale voids a sale and returns order_voids.counted_in_close.
	voidSale := func(orderID string) string {
		t.Helper()
		res, err := svc.VoidOrder(ctx, backoffice(orderID, service.VoidModeNone))
		if err != nil {
			t.Fatal(err)
		}
		return str(`SELECT counted_in_close::text FROM order_voids WHERE id=$1`, res.VoidID)
	}
	replacement := func() service.CreateOrderInput {
		in := saleInput("")
		in.Tenders = json.RawMessage(`[{"method":"qris","amount":100000}]`)
		in.PaymentMethod, in.AmountPaid = "", 0
		return in
	}
	replacePaths := map[string]func(orderID string) string{
		"void and replace": func(orderID string) string {
			t.Helper()
			res, err := svc.VoidAndReplace(ctx, backoffice(orderID, service.VoidModeReplace), replacement())
			if err != nil {
				t.Fatal(err)
			}
			return res.ReplacementOrderID
		},
		"void later, then replacement": func(orderID string) string {
			t.Helper()
			if _, err := svc.VoidOrder(ctx, backoffice(orderID, service.VoidModeLater)); err != nil {
				t.Fatal(err)
			}
			in := replacement()
			in.ReplacesOrderID = orderID
			res, err := svc.CreateReplacementOrder(ctx, in, true, "")
			if err != nil {
				t.Fatal(err)
			}
			return res.OrderID
		},
	}

	t.Run("a sale the close did not count, although created before it", func(t *testing.T) {
		shift, id := saleMissedByClose(t)
		if got := createdBeforeClose(id); got != "true" {
			t.Fatalf("fixture: created_at <= closed_at = %s", got)
		}
		if got := mark(id); got != "true" {
			t.Fatalf("mark = %s, want true", got)
		}
		if got := str(`SELECT total_orders::text FROM shifts WHERE id=$1`, shift); got != "0" {
			t.Fatalf("fixture: the close counted %s sales", got)
		}
		if got := voidSale(id); got != "false" {
			t.Fatalf("counted_in_close = %s, want false", got)
		}
		if got := corrections(shift); got != "" {
			t.Fatalf("corrections = %q, want none", got)
		}
	})

	t.Run("a sale the close counted, although created after it", func(t *testing.T) {
		shift, id := saleCountedAfterCloseStarted(t)
		if got := createdBeforeClose(id); got != "false" {
			t.Fatalf("fixture: created_at <= closed_at = %s", got)
		}
		if got := mark(id); got != "false" {
			t.Fatalf("mark = %s, want false", got)
		}
		if got := str(`SELECT total_orders::text FROM shifts WHERE id=$1`, shift); got != "1" {
			t.Fatalf("fixture: the close counted %s sales", got)
		}
		if got := voidSale(id); got != "true" {
			t.Fatalf("counted_in_close = %s, want true", got)
		}
		if got := corrections(shift); got != "void:cash:-100000" {
			t.Fatalf("corrections = %q", got)
		}
	})

	t.Run("a sale waiting on a running close reads its outcome", func(t *testing.T) {
		for _, tc := range []struct {
			name, want string
			end        func(pgx.Tx)
		}{
			{"committed", "true", commit},
			{"rolled back", "false", func(tx pgx.Tx) {
				if err := tx.Rollback(ctx); err != nil {
					t.Fatal(err)
				}
			}},
		} {
			shift := openShift(outletA)
			closing := begin(t)
			closeIn(closing, shift)
			wait := sellAsync(shift)
			waitBlocked()
			tc.end(closing)
			if got := mark(wait()); got != tc.want {
				t.Fatalf("close %s: mark = %s, want %s", tc.name, got, tc.want)
			}
		}
	})

	t.Run("replacements of a sale the close did not count book nothing", func(t *testing.T) {
		for name, replace := range replacePaths {
			shift, id := saleMissedByClose(t)
			repl := replace(id)
			if got := corrections(shift); got != "" {
				t.Fatalf("%s: corrections = %q, want none", name, got)
			}
			voidSale(repl)
			if got := corrections(shift); got != "" {
				t.Fatalf("%s: corrections after voiding the replacement = %q, want none", name, got)
			}
		}
	})

	t.Run("replacements of a counted sale are booked", func(t *testing.T) {
		for name, replace := range replacePaths {
			shift, id := saleCountedAfterCloseStarted(t)
			repl := replace(id)
			if got := corrections(shift); got != "void:cash:-100000,replacement:qris:100000" {
				t.Fatalf("%s: corrections = %q", name, got)
			}
			voidSale(repl)
			if got := corrections(shift); got != "void:cash:-100000,void:qris:-100000,replacement:qris:100000" {
				t.Fatalf("%s: corrections after voiding the replacement = %q", name, got)
			}
		}
	})

	t.Run("without a mark the times decide, as before", func(t *testing.T) {
		unmark := func(id string) { exec(`UPDATE orders SET arrived_after_close=NULL WHERE id=$1`, id) }
		shift, id := saleMissedByClose(t)
		unmark(id)
		if got := voidSale(id); got != "true" || corrections(shift) != "void:cash:-100000" {
			t.Fatalf("created before the close: counted=%s corrections=%q", got, corrections(shift))
		}
		shift, id = saleCountedAfterCloseStarted(t)
		unmark(id)
		if got := voidSale(id); got != "false" || corrections(shift) != "" {
			t.Fatalf("created after the close: counted=%s corrections=%q", got, corrections(shift))
		}
		for name, replace := range replacePaths {
			shift, id = saleMissedByClose(t)
			unmark(id)
			replace(id)
			if got := corrections(shift); got != "void:cash:-100000,replacement:qris:100000" {
				t.Fatalf("%s: corrections = %q", name, got)
			}
		}
	})

	t.Run("a sale captured before its opening arrived is not late", func(t *testing.T) {
		exec(`UPDATE shifts SET status='closed', closed_at=now() WHERE outlet_id=$1 AND status='open'`, outletA)
		envelope := func(openKey string) map[string]any {
			e := map[string]any{"v": 1, "outletId": outletA, "userId": cashier, "deviceId": device,
				"capturedAt": time.Now().UTC().Format(time.RFC3339)}
			if openKey != "" {
				e["shiftOpenKey"] = openKey
			}
			return e
		}
		sold := send(map[string]any{"type": "order", "idempotencyKey": device + ":early", "envelope": envelope(device + ":open"),
			"payload": map[string]any{"orderUuid": newID(), "paymentMethod": "cash", "amountPaid": 100000,
				"items": []map[string]any{{"productId": product, "productName": "SHC product", "variantSize": size,
					"price": 100000, "quantity": 1, "subtotal": 100000}}}})
		opened := send(map[string]any{"type": "shift_open", "idempotencyKey": device + ":open", "envelope": envelope(""),
			"payload": map[string]any{"startingCash": 0, "outletName": "SHC outlet A"}})
		if sold.Status != "ok" || opened.Status != "ok" {
			t.Fatalf("sold=%+v opened=%+v", sold, opened)
		}
		closeShift(opened.OrderID)
		if got := mark(sold.OrderID); got != "false" {
			t.Fatalf("mark = %s, want false", got)
		}
		if got := voidSale(sold.OrderID); got != "true" || corrections(opened.OrderID) != "void:cash:-100000" {
			t.Fatalf("counted=%s corrections=%q", got, corrections(opened.OrderID))
		}
	})

	t.Run("a sale that arrives after its shift was opened and closed is late", func(t *testing.T) {
		exec(`UPDATE shifts SET status='closed', closed_at=now() WHERE outlet_id=$1 AND status='open'`, outletA)
		envelope := func() map[string]any {
			return map[string]any{"v": 1, "outletId": outletA, "userId": cashier, "deviceId": device,
				"capturedAt": time.Now().UTC().Format(time.RFC3339)}
		}
		opened := send(map[string]any{"type": "shift_open", "idempotencyKey": device + ":open-closed", "envelope": envelope(),
			"payload": map[string]any{"startingCash": 0, "outletName": "SHC outlet A"}})
		if opened.Status != "ok" {
			t.Fatalf("opened=%+v", opened)
		}
		closeShift(opened.OrderID)
		before := snapshot(opened.OrderID)
		late := envelope()
		late["shiftOpenKey"] = device + ":open-closed"
		sold := send(map[string]any{"type": "order", "idempotencyKey": device + ":after-close", "envelope": late,
			"payload": map[string]any{"orderUuid": newID(), "paymentMethod": "cash", "amountPaid": 100000,
				"items": []map[string]any{{"productId": product, "productName": "SHC product", "variantSize": size,
					"price": 100000, "quantity": 1, "subtotal": 100000}}}})
		if sold.Status != "ok" {
			t.Fatalf("sold=%+v", sold)
		}
		if got := str(`SELECT COALESCE(shift_id::text,'none') FROM orders WHERE id=$1`, sold.OrderID); got != opened.OrderID {
			t.Fatalf("shift = %s, want %s", got, opened.OrderID)
		}
		if got := mark(sold.OrderID); got != "true" {
			t.Fatalf("mark = %s, want true", got)
		}
		if got := snapshot(opened.OrderID); got != before {
			t.Fatalf("recap changed: %s, was %s", got, before)
		}
		if got := voidSale(sold.OrderID); got != "false" || corrections(opened.OrderID) != "" {
			t.Fatalf("counted=%s corrections=%q", got, corrections(opened.OrderID))
		}
	})

	t.Run("an item without an envelope never enters another outlet's shift", func(t *testing.T) {
		mine, theirs := openShift(outletA), openShift(outletB)
		saleItem := func(key, shift string) map[string]any {
			return map[string]any{"type": "order", "idempotencyKey": device + ":" + key,
				"payload": map[string]any{"orderUuid": newID(), "paymentMethod": "cash", "amountPaid": 100000, "shiftId": shift,
					"items": []map[string]any{{"productId": product, "productName": "SHC product", "variantSize": size,
						"price": 100000, "quantity": 1, "subtotal": 100000}}}}
		}
		cashItem := func(key, shift string) map[string]any {
			return map[string]any{"type": "cash_flow", "idempotencyKey": device + ":" + key,
				"payload": map[string]any{"shiftId": shift, "type": "in", "amount": 5000, "description": key}}
		}
		stored := func(key string) string {
			return str(`SELECT outlet_id::text||'|'||COALESCE(shift_id::text,'none') FROM orders WHERE idempotency_key=$1`, device+":"+key)
		}
		for key, shift := range map[string]string{"other": theirs, "unknown": newID(), "malformed": "nope"} {
			item := saleItem("sale-"+key, shift)
			if r := send(item); r.Status != "ok" {
				t.Fatalf("sale with %s shift: %+v", key, r)
			}
			if got := stored("sale-" + key); got != outletA+"|none" {
				t.Fatalf("sale with %s shift stored as %s", key, got)
			}
			if r := send(item); r.Status != "duplicate" {
				t.Fatalf("sale with %s shift sent again: %+v", key, r)
			}
			if got := str(`SELECT count(*)::text FROM orders WHERE idempotency_key=$1`, device+":sale-"+key); got != "1" {
				t.Fatalf("sale with %s shift: %s rows", key, got)
			}
			if r := send(cashItem("cash-"+key, shift)); r.Status != "ok" {
				t.Fatalf("cash with %s shift: %+v", key, r)
			}
			if got := str(`SELECT outlet_id::text||'|'||COALESCE(shift_id::text,'none') FROM cash_flows WHERE description=$1`,
				"cash-"+key); got != outletA+"|none" {
				t.Fatalf("cash with %s shift stored as %s", key, got)
			}
		}
		if r := send(saleItem("own", mine)); r.Status != "ok" || stored("own") != outletA+"|"+mine {
			t.Fatalf("own shift: %+v stored %s", r, stored("own"))
		}
		enveloped := saleItem("enveloped", theirs)
		enveloped["envelope"] = map[string]any{"v": 1, "outletId": outletA, "userId": cashier, "deviceId": device,
			"capturedAt": time.Now().UTC().Format(time.RFC3339)}
		if r := send(enveloped); r.Code != "actor_mismatch" {
			t.Fatalf("enveloped item with another outlet's shift: %+v", r)
		}
		if got := str(`SELECT count(*)::text FROM orders WHERE idempotency_key=$1`, device+":enveloped"); got != "0" {
			t.Fatalf("refused item wrote %s rows", got)
		}
		closing := begin(t)
		if err := svc.CloseShiftTx(ctx, closing, outletB, theirs, 0, nil); err != nil {
			t.Fatal(err)
		}
		commit(closing)
		if got := snapshot(theirs); !strings.HasPrefix(got, "0|0|0|0|") {
			t.Fatalf("the other outlet's recap holds foreign money: %s", got)
		}
	})

	direct := func(key string, body map[string]any) *httptest.ResponseRecorder {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Error(err)
		}
		r := httptest.NewRequest("POST", "/cash-flows", bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+tok)
		if key != "" {
			r.Header.Set("Idempotency-Key", key)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	entry := func(shift, kind string, amount float64, note string) map[string]any {
		return map[string]any{"shiftId": shift, "type": kind, "amount": amount, "description": note}
	}
	flows := func(note string) string {
		return str(`SELECT count(*)::text FROM cash_flows WHERE description=$1`, note)
	}
	tabletCash := func(key, shift string, payload map[string]any) map[string]any {
		env := map[string]any{"v": 1, "outletId": outletA, "userId": cashier, "deviceId": device,
			"capturedAt": time.Now().UTC().Format(time.RFC3339)}
		if shift != "" {
			env["shiftId"], payload["shiftId"] = shift, shift
		}
		return map[string]any{"type": "cash_flow", "idempotencyKey": device + ":" + key, "envelope": env, "payload": payload}
	}

	t.Run("the direct route takes a positive in or out on an open shift only", func(t *testing.T) {
		closed := openShift(outletA)
		closeShift(closed)
		open := openShift(outletA)
		noAmount := entry(open, "in", 0, "shc-direct-bad")
		delete(noAmount, "amount")
		for name, body := range map[string]map[string]any{
			"zero":         entry(open, "in", 0, "shc-direct-bad"),
			"negative":     entry(open, "in", -5, "shc-direct-bad"),
			"no amount":    noAmount,
			"unknown type": entry(open, "cash_in", 5, "shc-direct-bad"),
			"old type":     entry(open, "expense", 5, "shc-direct-bad"),
			"closed shift": entry(closed, "in", 5, "shc-direct-bad"),
			"no shift":     entry("", "in", 5, "shc-direct-bad"),
		} {
			for _, key := range []string{"", "shc-bad-" + name} {
				if w := direct(key, body); w.Code != 400 {
					t.Errorf("%s (key %q): %d %s", name, key, w.Code, w.Body.String())
				}
			}
		}
		if got := flows("shc-direct-bad"); got != "0" {
			t.Fatalf("refused entries wrote %s rows", got)
		}
		for _, kind := range []string{"in", "out"} {
			if w := direct("", entry(open, kind, 5, "shc-direct-ok")); w.Code != 201 {
				t.Fatalf("%s: %d %s", kind, w.Code, w.Body.String())
			}
		}
	})

	t.Run("a direct entry names an open shift of its own outlet", func(t *testing.T) {
		theirs := openShift(outletB)
		for name, c := range map[string]struct {
			shift string
			want  error
		}{
			"another outlet's shift": {theirs, service.ErrShiftNotInOutlet},
			"no shift":               {"", service.ErrCashFlowNoShift},
		} {
			_, err := svc.AddCashFlow(ctx, service.CashFlowInput{OutletID: outletA, ShiftID: c.shift, Type: "in", Amount: 5,
				Description: "shc-direct-shift", CashierID: cashier, CashierName: "SHC cashier"})
			if !errors.Is(err, c.want) {
				t.Errorf("%s: %v, want %v", name, err, c.want)
			}
		}
		if got := flows("shc-direct-shift"); got != "0" {
			t.Fatalf("refused entries wrote %s rows", got)
		}
	})

	t.Run("a direct entry sent again after the close gets its first answer", func(t *testing.T) {
		shift := openShift(outletA)
		body := entry(shift, "in", 5000, "shc-replay")
		first := direct("shc-replay", body)
		if first.Code != 201 {
			t.Fatalf("first: %d %s", first.Code, first.Body.String())
		}
		closeShift(shift)
		again := direct("shc-replay", body)
		if again.Code != 201 || again.Body.String() != first.Body.String() || flows("shc-replay") != "1" {
			t.Fatalf("again: %d %s rows=%s", again.Code, again.Body.String(), flows("shc-replay"))
		}
	})

	t.Run("a direct entry waiting on a running close is never saved after it", func(t *testing.T) {
		for _, tc := range []struct {
			name, key, rows string
			status          int
			commit          bool
		}{
			{"committed", "", "0", 400, true},
			{"committed, keyed", "shc-wait-1", "0", 400, true},
			{"rolled back", "", "1", 201, false},
			{"rolled back, keyed", "shc-wait-2", "1", 201, false},
		} {
			note := "shc-wait " + tc.name
			shift := openShift(outletA)
			closing := begin(t)
			closeIn(closing, shift)
			done := make(chan *httptest.ResponseRecorder, 1)
			body := entry(shift, "in", 5, note)
			go func() { done <- direct(tc.key, body) }()
			waitBlocked()
			if tc.commit {
				commit(closing)
			} else if err := closing.Rollback(ctx); err != nil {
				t.Fatal(err)
			}
			select {
			case w := <-done:
				if w.Code != tc.status || flows(note) != tc.rows {
					t.Fatalf("%s: %d %s rows=%s", tc.name, w.Code, w.Body.String(), flows(note))
				}
			case <-time.After(20 * time.Second):
				t.Fatalf("%s: the request did not finish", tc.name)
			}
		}
	})

	t.Run("a tablet entry is stored on an open shift, a closed one and without a shift", func(t *testing.T) {
		closed := openShift(outletA)
		sell(closed)
		closeShift(closed)
		before := snapshot(closed)
		open := openShift(outletA)
		for where, shift := range map[string]string{"open": open, "closed": closed, "none": ""} {
			for _, kind := range []string{"in", "out", "expense", "withdrawal"} {
				key := "shc-tab-" + where + "-" + kind
				if r := send(tabletCash(key, shift, map[string]any{"type": kind, "amount": 5000, "description": key})); r.Status != "ok" {
					t.Fatalf("%s: %+v", key, r)
				}
				if got := str(`SELECT COALESCE(shift_id::text,'') FROM cash_flows WHERE description=$1`, key); got != shift {
					t.Fatalf("%s: shift %q, want %q", key, got, shift)
				}
			}
		}
		if got := snapshot(closed); got != before {
			t.Fatalf("recap changed: %s, was %s", got, before)
		}
	})

	t.Run("a bad tablet entry goes to review", func(t *testing.T) {
		shift := openShift(outletA)
		for name, payload := range map[string]map[string]any{
			"zero":         {"type": "in", "amount": 0},
			"negative":     {"type": "out", "amount": -5},
			"no-amount":    {"type": "in"},
			"unknown-type": {"type": "cash_in", "amount": 5},
			"no-type":      {"amount": 5},
		} {
			key := "shc-review-" + name
			payload["description"] = key
			r := send(tabletCash(key, shift, payload))
			if r.Status != "error" || r.Code != "rejected" || r.Retryable == nil || *r.Retryable {
				t.Fatalf("%s: %+v", name, r)
			}
			if flows(key) != "0" || str(`SELECT count(*)::text FROM operation_receipts WHERE idempotency_key=$1`, device+":"+key) != "0" {
				t.Fatalf("%s: left a row or a receipt", name)
			}
		}
	})

	t.Run("an entry stored before the check is still replayed", func(t *testing.T) {
		item := tabletCash("shc-old-zero", "", map[string]any{"type": "in", "amount": 0, "description": "shc-old-zero"})
		payload, err := json.Marshal(item["payload"])
		if err != nil {
			t.Fatal(err)
		}
		var id string
		if _, _, err := service.RunWithReceipt(ctx, pool, service.ReceiptClaim{Key: device + ":shc-old-zero", OpType: "cash_flow",
			Scope: outletA, Payload: payload}, func(tx pgx.Tx) (json.RawMessage, error) {
			if err := tx.QueryRow(ctx, `INSERT INTO cash_flows(outlet_id,type,amount,description) VALUES($1,'in',0,'shc-old-zero') RETURNING id`,
				outletA).Scan(&id); err != nil {
				return nil, err
			}
			return json.Marshal(map[string]string{"orderId": id})
		}); err != nil {
			t.Fatal(err)
		}
		if r := send(item); r.Status != "ok" || r.OrderID != id || flows("shc-old-zero") != "1" {
			t.Fatalf("resend: %+v rows=%s", r, flows("shc-old-zero"))
		}
	})

	t.Run("entries without a shift can be listed by outlet and day", func(t *testing.T) {
		exec(`UPDATE outlets SET timezone='Asia/Makassar' WHERE id=$1`, outletA)
		shift := openShift(outletA)
		exec(`DELETE FROM cash_flows`)
		add := func(outlet, shiftID, note, at string) {
			exec(`INSERT INTO cash_flows(outlet_id,shift_id,type,amount,description,created_at) VALUES($1,NULLIF($2,'')::uuid,'in',5,$3,$4)`,
				outlet, shiftID, note, at)
		}
		// 23:30 on the 10th and 00:30 on the 11th in Makassar (UTC+8); both are the 10th in Jakarta.
		add(outletA, "", "shc-late", "2026-03-10T15:30:00Z")
		add(outletA, "", "shc-early", "2026-03-10T16:30:00Z")
		add(outletA, shift, "shc-shift", "2026-03-10T15:00:00Z")
		add(outletB, "", "shc-other", "2026-03-10T15:00:00Z")
		list := func(query string) (int, string) {
			t.Helper()
			r := httptest.NewRequest("GET", "/cash-flows?"+query, nil)
			r.Header.Set("Authorization", "Bearer "+tok)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, r)
			var out struct {
				Data []struct {
					Description string `json:"description"`
				} `json:"data"`
				Meta struct {
					Total int `json:"total"`
				} `json:"meta"`
			}
			if w.Code == 200 {
				if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
					t.Fatal(err)
				}
			}
			notes := []string{}
			for _, row := range out.Data {
				notes = append(notes, row.Description)
			}
			if out.Meta.Total != len(notes) {
				t.Fatalf("%s: total %d, rows %v", query, out.Meta.Total, notes)
			}
			return w.Code, strings.Join(notes, ",")
		}
		for query, want := range map[string]string{
			"":                   "shc-early,shc-late,shc-shift",
			"withoutShift=false": "shc-early,shc-late,shc-shift",
			"withoutShift=true":  "shc-early,shc-late",
			"withoutShift=true&dateFrom=2026-03-10&dateTo=2026-03-10": "shc-late",
			"withoutShift=true&dateFrom=2026-03-11":                   "shc-early",
			"dateTo=2026-03-10":                                       "shc-late,shc-shift",
			"shiftId=" + shift:                                        "shc-shift",
		} {
			if code, got := list(query); code != 200 || got != want {
				t.Errorf("%q: %d %q, want %q", query, code, got, want)
			}
		}
		for _, bad := range []string{"dateFrom=10-03-2026", "dateTo=2026-02-30", "withoutShift=1"} {
			if code, _ := list(bad); code != 400 {
				t.Errorf("%q: %d, want 400", bad, code)
			}
		}
	})

	t.Run("a late sale on a closed shift is accepted and leaves the recap alone", func(t *testing.T) {
		shift := openShift(outletA)
		sell(shift)
		closeShift(shift)
		before := snapshot(shift)
		late := sell(shift)
		if got := mark(late); got != "true" {
			t.Fatalf("mark = %s, want true", got)
		}
		if got := snapshot(shift); got != before {
			t.Fatalf("recap changed: %s, was %s", got, before)
		}
		if strings.HasPrefix(before, "0|") {
			t.Fatalf("fixture: the recap is empty: %s", before)
		}
	})
}
