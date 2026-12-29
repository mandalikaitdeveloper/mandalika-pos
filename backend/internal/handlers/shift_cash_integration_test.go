package handlers

import (
	"bytes"
	"context"
	"encoding/json"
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

	type result struct {
		Status  string `json:"status"`
		OrderID string `json:"orderId"`
		Code    string `json:"code"`
		Error   string `json:"error"`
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
		       card_sales::bigint||'|'||transfer_sales::bigint||'|'||qris_sales::bigint||'|'||closed_at::text FROM shifts WHERE id=$1`, shift)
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
