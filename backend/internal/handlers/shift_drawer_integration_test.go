package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http/httptest"
	"reflect"
	"slices"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/config"
	mw "github.com/mandalika/pos-backend/internal/middleware"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/service"
	syncpkg "github.com/mandalika/pos-backend/internal/sync"
	"github.com/mandalika/pos-backend/internal/write"
)

// A closing that names its drawer methods compares the whole cash drawer (opt-in fresh synthetic cluster, port
// 26521, prefix DRW).
func TestShiftDrawerPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "DRW", 26521)
	const (
		outletA = "00000000-0000-4000-9d00-000000000001"
		outletB = "00000000-0000-4000-9d00-000000000002"
		cashier = "00000000-0000-4000-9d00-000000000011"
		product = "00000000-0000-4000-9d00-000000000021"
		device  = "drwdev"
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
	exec(`INSERT INTO outlets(id,name) VALUES($1,'DRW outlet A'),($2,'DRW outlet B')`, outletA, outletB)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id)
	      VALUES($1,'drw@example.invalid','x','DRW cashier','cashier',$2)`, cashier, outletA)
	exec(`INSERT INTO products(id,name) VALUES($1,'DRW product')`, product)
	exec(`INSERT INTO product_variants(product_id,size,price,stock,sku) VALUES($1,$2,100000,1000,'DRW-1')`, product, size)
	exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$3,$4,1000),($2,$3,$4,1000)`, outletA, outletB, product, size)
	exec(`UPDATE app_settings SET split_tender_enabled=true`)

	rd, wr, svc := read.New(pool), write.New(pool), service.NewOrderService(pool)
	h := New(rd, nil, auth.NewStore(pool), wr, svc, syncpkg.New(pool, rd, svc, wr), nil)
	secret := []byte("DRW-INTEGRATION-SYNTHETIC-KEY")
	tok, err := auth.IssueAccess(secret, time.Hour, cashier, "cashier", outletA, []string{"create_order"})
	if err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	router.Use(mw.RequireAuth(&config.Config{AccessSecret: secret}))
	router.Post("/sync/batch", h.SyncBatch)

	var seq atomic.Int64
	newID := func() string { return fmt.Sprintf("00000000-0000-4000-9d00-a%011d", seq.Add(1)) }
	openShift := func(outlet string, startingCash float64) string {
		t.Helper()
		exec(`UPDATE shifts SET status='closed', closed_at=now() WHERE outlet_id=$1 AND status='open'`, outlet)
		id := newID()
		exec(`INSERT INTO shifts(id,outlet_id,cashier_id,cashier_name,status,opened_at,starting_cash)
		      VALUES($1,$2,$3,'DRW','open',now() - interval '3 days',$4)`, id, outlet, cashier, startingCash)
		return id
	}
	saleAt := func(outlet, shift, method string, amount float64, tenders string) string {
		t.Helper()
		in := service.CreateOrderInput{
			IdempotencyKey: "drw-sale-" + newID(), OrderUUID: newID(), OutletID: outlet, CashierID: cashier,
			CashierName: "DRW cashier", ShiftID: shift, Offline: true, PaymentMethod: method, AmountPaid: amount,
			Items: []service.OrderItem{{ProductID: product, ProductName: "DRW product", VariantSize: size, Price: amount, Quantity: 1, Subtotal: amount}},
		}
		if tenders != "" {
			in.Tenders, in.PaymentMethod, in.AmountPaid = json.RawMessage(tenders), "", 0
		}
		id, dup, _, err := svc.CreateOrder(ctx, in)
		if err != nil || dup {
			t.Fatalf("sale: dup=%v err=%v", dup, err)
		}
		return id
	}
	sale := func(shift, method string, amount float64) string {
		t.Helper()
		return saleAt(outletA, shift, method, amount, "")
	}
	// refund of a whole sale of outlet A; an empty shift is the Backoffice.
	refund := func(order, shift string) {
		t.Helper()
		if err := svc.Refund(ctx, service.RefundInput{OutletID: outletA, OrderID: order, Reason: "x", ShiftID: shift, UserID: cashier, UserName: "DRW"}); err != nil {
			t.Fatalf("refund: %v", err)
		}
	}
	flow := func(shift, kind string, amount float64) {
		t.Helper()
		if _, err := svc.AddCashFlow(ctx, service.CashFlowInput{OutletID: outletA, ShiftID: shift, Type: kind, Amount: amount,
			Description: "drw", CashierID: cashier, CashierName: "DRW", FromTablet: true}); err != nil {
			t.Fatal(err)
		}
	}
	closeWith := func(shift string, count float64, counted map[string]float64, drawerMethods []string) {
		t.Helper()
		if err := svc.CloseShiftCounted(ctx, outletA, shift, service.CloseShiftBody{ClosingCash: count, CountedByMethod: counted, DrawerMethods: drawerMethods}, ""); err != nil {
			t.Fatal(err)
		}
	}
	type drawer struct {
		StartingCash, CashSales, CashIn, CashOut, CashRefunds, OfficeRefunds, Expected float64
		CashMethodIds                                                                  []string
		CountedAt                                                                      *time.Time
	}
	amounts := func(column, shift string) map[string]float64 {
		t.Helper()
		var m map[string]float64
		if err := json.Unmarshal([]byte(str(`SELECT COALESCE(`+column+`::text,'null') FROM shifts WHERE id=$1`, shift)), &m); err != nil {
			t.Fatal(err)
		}
		return m
	}
	stored := func(shift string) *drawer {
		t.Helper()
		var d *drawer
		if err := json.Unmarshal([]byte(str(`SELECT COALESCE(drawer::text,'null') FROM shifts WHERE id=$1`, shift)), &d); err != nil {
			t.Fatal(err)
		}
		return d
	}
	money := func(column, shift string) float64 {
		t.Helper()
		var v float64
		if err := pool.QueryRow(ctx, `SELECT `+column+`::float8 FROM shifts WHERE id=$1`, shift).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	// marked checks the stored drawer and per-method counts, then that a reader who only compares sales (all counts
	// less sales minus refunds paid) sees the drawer difference plus the non-cash differences.
	marked := func(t *testing.T, shift string, want drawer, counted map[string]float64) {
		t.Helper()
		got := stored(shift)
		if got == nil {
			t.Fatal("drawer is NULL")
		}
		countedAt := got.CountedAt
		got.CountedAt = want.CountedAt
		if !reflect.DeepEqual(*got, want) {
			t.Errorf("drawer = %+v, want %+v", *got, want)
		}
		if want.CountedAt == nil && countedAt != nil {
			t.Errorf("countedAt = %v, want none", countedAt)
		}
		by := amounts("counted_by_method", shift)
		if !reflect.DeepEqual(by, counted) {
			t.Errorf("counted_by_method = %v, want %v", by, counted)
		}
		sales, paid := amounts("sales_by_method", shift), amounts("refunds_paid_by_method", shift)
		var all, recorded, soldAll, nonCash float64
		methods := map[string]bool{}
		for m, v := range by {
			all += v
			methods[m] = true
		}
		for m, v := range sales {
			soldAll += v
			recorded += v
			methods[m] = true
		}
		for m, v := range paid {
			recorded -= v
			methods[m] = true
		}
		for m := range methods {
			if !slices.Contains(want.CashMethodIds, m) {
				nonCash += by[m] - (sales[m] - paid[m])
			}
		}
		if total := money("total_sales", shift); math.Abs(soldAll-total) > 0.001 {
			t.Errorf("sum of sales_by_method %v = %v, total_sales %v", sales, soldAll, total)
		}
		if old, new := all-recorded, money("closing_cash", shift)-want.Expected+nonCash; math.Abs(old-new) > 0.001 {
			t.Errorf("the old comparison shows %v, drawer and non-cash differences are %v", old, new)
		}
	}
	cash := []string{"cash"}

	t.Run("opening cash, cash sales and every kind of cash entry", func(t *testing.T) {
		shift := openShift(outletA, 100000)
		sale(shift, "cash", 200000)
		flow(shift, "in", 50000)
		flow(shift, "out", 20000)
		flow(shift, "expense", 3000)
		flow(shift, "withdrawal", 7000)
		closeWith(shift, 320000, nil, cash)
		marked(t, shift, drawer{StartingCash: 100000, CashSales: 200000, CashIn: 50000, CashOut: 30000, Expected: 320000, CashMethodIds: cash},
			map[string]float64{"cash": 200000})
	})

	t.Run("refunds this shift paid: its own, an older shift's and another outlet's sale", func(t *testing.T) {
		older := openShift(outletA, 0)
		old := sale(older, "cash", 75000)
		closeWith(older, 0, nil, nil)
		theirs := openShift(outletB, 0)
		other := saleAt(outletB, theirs, "cash", 60000, "")
		shift := openShift(outletA, 100000)
		sale(shift, "cash", 200000)
		own := sale(shift, "cash", 20000)
		refund(own, shift)
		refund(old, shift)
		if _, err := svc.RefundCrossOutlet(ctx, service.RefundInput{OutletID: outletA, OrderID: other, Reason: "x", ShiftID: shift,
			UserID: cashier, UserName: "DRW", DeviceID: device, ClientRefundUUID: newID()}); err != nil {
			t.Fatal(err)
		}
		closeWith(shift, 160000, map[string]float64{}, cash)
		marked(t, shift, drawer{StartingCash: 100000, CashSales: 220000, CashRefunds: 155000, Expected: 165000, CashMethodIds: cash},
			map[string]float64{"cash": 60000})
	})

	t.Run("a Backoffice refund left no drawer", func(t *testing.T) {
		for _, out := range []float64{0, 50000} {
			shift := openShift(outletA, 100000)
			sale(shift, "cash", 150000)
			back := sale(shift, "cash", 50000)
			refund(back, "")
			if out > 0 {
				flow(shift, "out", out) // the cashier handed out the money
			}
			closeWith(shift, 300000-out, nil, cash)
			marked(t, shift, drawer{StartingCash: 100000, CashSales: 200000, CashOut: out, OfficeRefunds: 50000, Expected: 300000 - out, CashMethodIds: cash},
				map[string]float64{"cash": 150000})
			if got := money("cash_sales", shift); got != 150000 {
				t.Fatalf("cash_sales = %v, want 150000", got)
			}
		}
	})

	t.Run("only cash refunds move the drawer", func(t *testing.T) {
		older := openShift(outletA, 0)
		old := sale(older, "qris", 75000)
		closeWith(older, 0, nil, nil)
		shift := openShift(outletA, 100000)
		sale(shift, "cash", 200000)
		back := sale(shift, "qris", 50000)
		refund(old, shift)
		refund(back, "")
		closeWith(shift, 300000, nil, cash)
		marked(t, shift, drawer{StartingCash: 100000, CashSales: 200000, Expected: 300000, CashMethodIds: cash},
			map[string]float64{"cash": 200000})
	})

	t.Run("a refund paid at another outlet is not an office refund", func(t *testing.T) {
		shift := openShift(outletA, 100000)
		sale(shift, "cash", 150000)
		away := sale(shift, "cash", 50000)
		theirs := openShift(outletB, 0)
		if _, err := svc.RefundCrossOutlet(ctx, service.RefundInput{OutletID: outletB, OrderID: away, Reason: "x", ShiftID: theirs,
			UserID: cashier, UserName: "DRW", DeviceID: device, ClientRefundUUID: newID()}); err != nil {
			t.Fatal(err)
		}
		closeWith(shift, 300000, nil, cash)
		marked(t, shift, drawer{StartingCash: 100000, CashSales: 200000, Expected: 300000, CashMethodIds: cash},
			map[string]float64{"cash": 200000})
	})

	t.Run("a split payment with change", func(t *testing.T) {
		shift := openShift(outletA, 100000)
		saleAt(outletA, shift, "", 275000, `[{"method":"qris","amount":100000},{"method":"cash","amount":175000,"tendered":200000}]`)
		closeWith(shift, 275000, map[string]float64{"qris": 100000}, cash)
		marked(t, shift, drawer{StartingCash: 100000, CashSales: 175000, Expected: 275000, CashMethodIds: cash},
			map[string]float64{"cash": 175000, "qris": 100000})
	})

	t.Run("two cash methods hold one cash entry", func(t *testing.T) {
		for _, sent := range [][]string{{"cash", "tunai"}, {"cash"}} {
			shift := openShift(outletA, 100000)
			sale(shift, "cash", 200000)
			sale(shift, "tunai", 50000)
			sale(shift, "qris", 100000)
			closeWith(shift, 345000, map[string]float64{"cash": 1, "qris": 100000}, sent)
			marked(t, shift, drawer{StartingCash: 100000, CashSales: 250000, Expected: 350000, CashMethodIds: []string{"cash", "tunai"}},
				map[string]float64{"cash": 245000, "qris": 100000})
		}
	})

	t.Run("a count sent for a second drawer method is not kept", func(t *testing.T) {
		shift := openShift(outletA, 100000)
		sale(shift, "cash", 200000)
		sale(shift, "tunai", 50000)
		closeWith(shift, 350000, map[string]float64{"tunai": 50000}, []string{"cash", "tunai"})
		marked(t, shift, drawer{StartingCash: 100000, CashSales: 250000, Expected: 350000, CashMethodIds: []string{"cash", "tunai"}},
			map[string]float64{"cash": 250000})
	})

	t.Run("an empty list still keeps the cash entry under a drawer method", func(t *testing.T) {
		for _, tc := range []struct {
			name, method, id string
			sold, count      float64
		}{
			{"no sale", "", "cash", 0, 100000},
			{"a real shortage", "cash", "cash", 200000, 290000},
			{"only the other cash method", "tunai", "tunai", 200000, 300000},
		} {
			shift := openShift(outletA, 100000)
			if tc.method != "" {
				sale(shift, tc.method, tc.sold)
			}
			closeWith(shift, tc.count, nil, []string{})
			marked(t, shift, drawer{StartingCash: 100000, CashSales: tc.sold, Expected: 100000 + tc.sold, CashMethodIds: []string{tc.id}},
				map[string]float64{tc.id: tc.count - 100000})
		}
	})

	t.Run("no sale at all", func(t *testing.T) {
		shift := openShift(outletA, 100000)
		closeWith(shift, 100000, nil, cash)
		marked(t, shift, drawer{StartingCash: 100000, Expected: 100000, CashMethodIds: cash}, map[string]float64{"cash": 0})
		if got := str(`SELECT sales_by_method::text FROM shifts WHERE id=$1`, shift); got != "{}" {
			t.Fatalf("sales_by_method = %s", got)
		}
	})

	t.Run("a void before the closing lowers the expected amount by itself", func(t *testing.T) {
		shift := openShift(outletA, 100000)
		sale(shift, "cash", 100000)
		voided := sale(shift, "cash", 100000)
		if _, err := svc.VoidOrder(ctx, service.VoidInput{OutletID: outletA, OrderID: voided, Reason: service.VoidReasonWrongPayment,
			Mode: service.VoidModeNone, Source: service.VoidSourceBackoffice, UserID: cashier, UserName: "DRW", CanVoidAny: true}); err != nil {
			t.Fatal(err)
		}
		closeWith(shift, 200000, nil, cash)
		marked(t, shift, drawer{StartingCash: 100000, CashSales: 100000, Expected: 200000, CashMethodIds: cash}, map[string]float64{"cash": 100000})
	})

	t.Run("a non-cash method with money and no count counts as 0", func(t *testing.T) {
		shift := openShift(outletA, 0)
		sale(shift, "cash", 200000)
		sale(shift, "qris", 100000)
		sale(shift, "bca", 100000)
		closeWith(shift, 200000, map[string]float64{"qris": 100000}, cash)
		marked(t, shift, drawer{CashSales: 200000, Expected: 200000, CashMethodIds: cash}, map[string]float64{"cash": 200000, "qris": 100000})
		if got := amounts("sales_by_method", shift); !reflect.DeepEqual(got, map[string]float64{"cash": 200000, "qris": 100000, "bca": 100000}) {
			t.Fatalf("sales_by_method = %v", got)
		}
	})

	t.Run("without the list the closing is stored as before", func(t *testing.T) {
		shift := openShift(outletA, 100000)
		sale(shift, "cash", 200000)
		flow(shift, "out", 20000)
		closeWith(shift, 5000, map[string]float64{"cash": 123, "qris": 5}, nil)
		if d := stored(shift); d != nil {
			t.Fatalf("drawer = %+v", d)
		}
		if got := amounts("counted_by_method", shift); !reflect.DeepEqual(got, map[string]float64{"cash": 123, "qris": 5}) {
			t.Fatalf("counted_by_method = %v", got)
		}
		if got := amounts("sales_by_method", shift); !reflect.DeepEqual(got, map[string]float64{"cash": 200000}) {
			t.Fatalf("sales_by_method = %v", got)
		}
		shift = openShift(outletA, 0)
		closeWith(shift, 0, nil, nil)
		if got := str(`SELECT COALESCE(counted_by_method::text,'null') FROM shifts WHERE id=$1`, shift); got != "null" {
			t.Fatalf("counted_by_method = %s", got)
		}
	})

	t.Run("the drawer methods are the ones of the count, not of the arrival", func(t *testing.T) {
		defer exec(`UPDATE app_settings SET payment_methods='[]'::jsonb`)
		voucher := func(isCash bool) {
			exec(`UPDATE app_settings SET payment_methods=$1::jsonb`,
				fmt.Sprintf(`[{"id":"voucher","label":"Voucher","isEnabled":true,"isCash":%v}]`, isCash))
		}
		// switched ON after the count: Voucher was counted on its own and stays outside the drawer
		shift := openShift(outletA, 100000)
		sale(shift, "cash", 200000)
		sale(shift, "voucher", 50000)
		voucher(true)
		closeWith(shift, 300000, map[string]float64{"voucher": 50000}, cash)
		marked(t, shift, drawer{StartingCash: 100000, CashSales: 200000, Expected: 300000, CashMethodIds: cash},
			map[string]float64{"cash": 200000, "voucher": 50000})
		// switched OFF after the count: Voucher was in the drawer and stays there
		shift = openShift(outletA, 100000)
		sale(shift, "cash", 200000)
		sale(shift, "voucher", 50000)
		voucher(false)
		both := []string{"cash", "voucher"}
		closeWith(shift, 350000, nil, both)
		marked(t, shift, drawer{StartingCash: 100000, CashSales: 250000, Expected: 350000, CashMethodIds: both},
			map[string]float64{"cash": 250000})
	})

	// everything a closing writes
	closed := func(shift string) string {
		return str(`SELECT concat_ws('|', closed_at::text, closing_cash::text, total_sales::text, cash_sales::text,
		       COALESCE(counted_by_method::text,'null'), COALESCE(sales_by_method::text,'null'), COALESCE(drawer::text,'null'))
		       FROM shifts WHERE id=$1`, shift)
	}

	t.Run("a second closing changes nothing", func(t *testing.T) {
		shift := openShift(outletA, 100000)
		sale(shift, "cash", 200000)
		closeWith(shift, 300000, nil, cash)
		before := closed(shift)
		sale(shift, "cash", 100000)
		flow(shift, "out", 1000)
		closeWith(shift, 1, map[string]float64{"qris": 9}, cash)
		closeWith(shift, 2, nil, nil)
		if got := closed(shift); got != before {
			t.Fatalf("closing changed: %s, was %s", got, before)
		}
	})

	// queuedClose sends one shift_close through /sync/batch, counted at capturedAt.
	queuedClose := func(t *testing.T, shift, capturedAt string, drawerMethods []string) {
		t.Helper()
		key := newID()
		raw, err := json.Marshal(map[string]any{"items": []any{map[string]any{
			"type": "shift_close", "idempotencyKey": device + ":close:" + key,
			"envelope": map[string]any{"v": 1, "outletId": outletA, "userId": cashier, "deviceId": device,
				"capturedAt": capturedAt, "shiftId": shift},
			"payload": map[string]any{"shiftId": shift, "closingCash": 90000, "drawerMethods": drawerMethods},
		}}})
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest("POST", "/sync/batch", bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+tok)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != 200 || !bytes.Contains(w.Body.Bytes(), []byte(`"status":"ok"`)) {
			t.Fatalf("batch %d %s", w.Code, w.Body.String())
		}
	}

	t.Run("a queued closing carries its capture time", func(t *testing.T) {
		// Two days ago, so also before the shift's opened_at: a shift opened offline is stored after its count.
		shift := openShift(outletA, 100000)
		exec(`UPDATE shifts SET opened_at=now() WHERE id=$1`, shift)
		at := time.Now().UTC().Add(-48 * time.Hour).Truncate(time.Second)
		queuedClose(t, shift, at.Format(time.RFC3339), cash)
		marked(t, shift, drawer{StartingCash: 100000, Expected: 100000, CashMethodIds: cash, CountedAt: &at}, map[string]float64{"cash": -10000})
		if got := stored(shift).CountedAt; got == nil || !got.Equal(at) {
			t.Fatalf("countedAt = %v, want %v", got, at)
		}
	})

	t.Run("a capture time no clock can show is not stored", func(t *testing.T) {
		for _, at := range []string{"0000-01-01T00:00:00Z", "1999-12-31T23:59:59Z", "9999-12-31T23:59:59-12:00",
			time.Now().UTC().Add(72 * time.Hour).Format(time.RFC3339)} {
			shift := openShift(outletA, 100000)
			queuedClose(t, shift, at, cash)
			if _, _, err := rd.Shifts(ctx, read.Scope{OutletID: outletA}, "", "", 1, 200); err != nil {
				t.Fatalf("list after a closing captured at %s: %v", at, err)
			}
			if _, err := rd.Shift(ctx, read.Scope{OutletID: outletA}, shift); err != nil {
				t.Fatalf("read of a closing captured at %s: %v", at, err)
			}
			marked(t, shift, drawer{StartingCash: 100000, Expected: 100000, CashMethodIds: cash}, map[string]float64{"cash": -10000})
		}
	})

	t.Run("a drawer method id that cannot be stored does not stop the closing", func(t *testing.T) {
		shift := openShift(outletA, 100000)
		queuedClose(t, shift, time.Now().UTC().Format(time.RFC3339), []string{"cash", "\x00"})
		if got := stored(shift); got == nil || !reflect.DeepEqual(got.CashMethodIds, cash) {
			t.Fatalf("drawer = %+v", got)
		}
	})

	t.Run("a cash entry waiting on the closing is not counted", func(t *testing.T) {
		for _, fromTablet := range []bool{true, false} {
			shift := openShift(outletA, 100000)
			tx, err := pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback(context.Background())
			if err := svc.CloseShiftCapturedTx(ctx, tx, outletA, shift,
				service.CloseShiftBody{ClosingCash: 100000, DrawerMethods: cash}, time.Time{}, time.Now(), ""); err != nil {
				t.Fatal(err)
			}
			done := make(chan error, 1)
			go func() {
				_, err := svc.AddCashFlow(ctx, service.CashFlowInput{OutletID: outletA, ShiftID: shift, Type: "in", Amount: 5000,
					Description: "drw-wait", CashierID: cashier, CashierName: "DRW", FromTablet: fromTablet})
				done <- err
			}()
			for i := 0; str(`SELECT count(*)::text FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`) == "0"; i++ {
				if i > 200 {
					t.Fatal("the entry does not wait for the closing")
				}
				time.Sleep(25 * time.Millisecond)
			}
			if err := tx.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			select {
			case err := <-done:
				if fromTablet && err != nil || !fromTablet && !errors.Is(err, service.ErrCashFlowNoShift) {
					t.Fatalf("tablet=%v: %v", fromTablet, err)
				}
			case <-time.After(20 * time.Second):
				t.Fatal("the entry did not finish")
			}
			marked(t, shift, drawer{StartingCash: 100000, Expected: 100000, CashMethodIds: cash}, map[string]float64{"cash": 0})
			want := "0"
			if fromTablet {
				want = "1"
			}
			if got := str(`SELECT count(*)::text FROM cash_flows WHERE shift_id=$1`, shift); got != want {
				t.Fatalf("tablet=%v: %s entries, want %s", fromTablet, got, want)
			}
		}
	})

	t.Run("the list and the single read return the stored drawer, whatever happens after the closing", func(t *testing.T) {
		shift := openShift(outletA, 100000)
		first := sale(shift, "cash", 200000)
		sale(shift, "qris", 100000)
		flow(shift, "out", 20000)
		closeWith(shift, 275000, map[string]float64{"qris": 100000}, cash)
		old := openShift(outletA, 0)
		sale(old, "cash", 100000)
		closeWith(old, 0, nil, nil)
		sc := read.Scope{OutletID: outletA}
		reads := func(t *testing.T, id string) []api.Shift {
			t.Helper()
			one, err := rd.Shift(ctx, sc, id)
			if err != nil {
				t.Fatal(err)
			}
			list, _, err := rd.Shifts(ctx, sc, "", "", 1, 200)
			if err != nil {
				t.Fatal(err)
			}
			i := slices.IndexFunc(list, func(s api.Shift) bool { return s.Id == one.Id })
			if i < 0 {
				t.Fatal("not listed")
			}
			return []api.Shift{one, list[i]}
		}
		want := api.ShiftDrawer{StartingCash: 100000, CashSales: 200000, CashOut: 20000, Expected: 280000, Counted: 275000,
			Difference: -5000, CashMethodIds: cash}
		check := func(t *testing.T) {
			t.Helper()
			for _, got := range reads(t, shift) {
				if got.Drawer == nil || !reflect.DeepEqual(*got.Drawer, want) {
					t.Fatalf("drawer = %+v, want %+v", got.Drawer, want)
				}
				by, err := got.SalesByMethod.Get()
				if err != nil || !reflect.DeepEqual(by, map[string]float64{"cash": 200000, "qris": 100000}) {
					t.Fatalf("salesByMethod = %v %v", by, err)
				}
			}
		}
		check(t)
		sale(shift, "cash", 100000) // arrives late
		flow(shift, "out", 1000)
		if _, err := svc.VoidOrder(ctx, service.VoidInput{OutletID: outletA, OrderID: first, Reason: service.VoidReasonWrongPayment,
			Mode: service.VoidModeNone, Source: service.VoidSourceBackoffice, UserID: cashier, UserName: "DRW", CanVoidAny: true}); err != nil {
			t.Fatal(err)
		}
		check(t)
		for _, got := range reads(t, old) {
			if got.Drawer != nil || !got.SalesByMethod.IsSpecified() {
				t.Fatalf("closed the old way: drawer = %+v salesByMethod specified=%v", got.Drawer, got.SalesByMethod.IsSpecified())
			}
		}
	})
}
