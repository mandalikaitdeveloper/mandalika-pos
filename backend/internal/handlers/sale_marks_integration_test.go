package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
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

// The price mark of a sale: a normal line sold at a price other than the price list is stored as
// captured and marked, on the direct and the sync route (opt-in fresh synthetic cluster, port
// 26510, prefix SM).
func TestSaleMarksPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "SM", 26510)
	const (
		outlet  = "00000000-0000-4000-9900-000000000001"
		cashier = "00000000-0000-4000-9900-000000000011"
		device  = "00000000-0000-4000-9900-0000000000d1"
		// priced: general 100000, this outlet 90000. plain: 50000. twice: one size stored twice.
		priced = "00000000-0000-4000-9900-000000000021"
		plain  = "00000000-0000-4000-9900-000000000022"
		twice  = "00000000-0000-4000-9900-000000000023"
		gift   = "00000000-0000-4000-9900-000000000024"
		champ  = "00000000-0000-4000-9900-000000000025"
		size   = "110ml"
		large  = "120ml EXTRAIT DE PARFUM"
		atom   = "10ml ATOMIZER"
		vial   = "2ml EXTRAIT DE PARFUM"
	)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	str := func(q string, args ...any) string {
		t.Helper()
		var s *string
		if err := pool.QueryRow(ctx, q, args...).Scan(&s); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		if s == nil {
			return "<null>"
		}
		return *s
	}
	exec(`INSERT INTO outlets(id,name) VALUES($1,'SM outlet')`, outlet)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id)
	      VALUES($1,'sm@example.invalid','x','SM cashier','cashier',$2)`, cashier, outlet)
	exec(`INSERT INTO products(id,name) VALUES($1,'SM priced'),($2,'SM plain'),($3,'SM twice'),($4,'SM gift'),($5,'SM champion')`,
		priced, plain, twice, gift, champ)
	for i, v := range []struct {
		pid, size, category string
		price               int
	}{
		{priced, size, "OTHER", 100000}, {plain, size, "OTHER", 50000},
		{twice, size, "OTHER", 70000}, {twice, size, "OTHER", 80000}, {gift, size, "OTHER", 40000},
		{champ, large, "EXT", 1200000}, {champ, atom, "ATOMIZER", 250000}, {champ, vial, "EXT", 60000},
	} {
		exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
		      VALUES($1,$2,$3,0,$4,$5,$6)`, v.pid, v.size, v.price, fmt.Sprintf("SMSKU%d", i), fmt.Sprintf("sm-%d", i), v.category)
	}
	exec(`INSERT INTO outlet_variant_price(outlet_id,product_id,variant_size,price) VALUES($1,$2,$3,90000)`, outlet, priced, size)
	exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock)
	      SELECT DISTINCT $1::uuid, product_id, size, 100 FROM product_variants`, outlet)
	exec(`INSERT INTO bundle_prices(line,size,price) VALUES('','120ml',795000),('EXTRAIT DE PARFUM','120ml',850000)`)

	rd, wr, svc := read.New(pool), write.New(pool), service.NewOrderService(pool)
	key := []byte("SM-INTEGRATION-SYNTHETIC-KEY")
	eng := syncpkg.New(pool, rd, svc, wr)
	eng.ContactKey = syncpkg.DeriveContactKey(key)
	h := New(rd, nil, auth.NewStore(pool), wr, svc, eng, nil)
	tok, err := auth.IssueAccess(key, time.Hour, cashier, "cashier", outlet, []string{"create_order", "void_any"})
	if err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	router.Use(mw.RequireAuth(&config.Config{AccessSecret: key}))
	router.Post("/sync/batch", h.SyncBatch)
	router.Post("/orders", h.CreateOrder)
	router.Post("/orders/{id}/void", h.VoidOrder)
	call := func(path, idem string, body any) (int, map[string]any, string) {
		t.Helper()
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+tok)
		r.Header.Set("Content-Type", "application/json")
		if idem != "" {
			r.Header.Set("Idempotency-Key", idem)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out, w.Body.String()
	}

	var seq atomic.Int64
	newID := func() string { return fmt.Sprintf("00000000-0000-4000-9900-a%011d", seq.Add(1)) }
	line := func(pid, size string, price float64, qty int) map[string]any {
		return map[string]any{"productId": pid, "productName": "SM", "variantSize": size,
			"price": price, "quantity": qty, "subtotal": price * float64(qty)}
	}
	// sale builds a cash sale that pays exactly the sum of its captured line subtotals.
	sale := func(lines ...map[string]any) map[string]any {
		total := 0.0
		for _, l := range lines {
			total += l["subtotal"].(float64)
		}
		return map[string]any{"orderUuid": newID(), "deviceId": device, "paymentMethod": "cash", "amountPaid": total, "items": lines}
	}
	online := func(t *testing.T, p map[string]any) {
		t.Helper()
		if code, _, raw := call("/orders", "sm-"+newID(), p); code != http.StatusCreated {
			t.Fatalf("direct sale: %d %s", code, raw)
		}
	}
	batchItem := func(p map[string]any) map[string]any {
		env := map[string]any{"v": 1, "outletId": outlet, "userId": cashier, "deviceId": device,
			"capturedAt": time.Now().UTC().Format(time.RFC3339Nano), "offlineMs": time.Hour.Milliseconds()}
		return map[string]any{"type": "order", "idempotencyKey": device + ":" + p["orderUuid"].(string), "payload": p, "envelope": env}
	}
	send := func(t *testing.T, item map[string]any, want string) {
		t.Helper()
		code, out, raw := call("/sync/batch", "", map[string]any{"items": []any{item}})
		if code != http.StatusOK {
			t.Fatalf("batch %d %s", code, raw)
		}
		if res := out["data"].(map[string]any)["results"].([]any)[0].(map[string]any); res["status"] != want {
			t.Fatalf("result = %v, want %s", res, want)
		}
	}
	synced := func(t *testing.T, p map[string]any) {
		t.Helper()
		send(t, batchItem(p), "ok")
	}
	routes := []struct {
		name string
		sell func(*testing.T, map[string]any)
	}{{"direct", online}, {"sync", synced}}
	orderID := func(p map[string]any) string {
		return str(`SELECT id::text FROM orders WHERE order_uuid=$1`, p["orderUuid"].(string))
	}
	// marks reads the three mark columns and the total of a sale.
	marks := func(id string) string {
		return str(`SELECT concat_ws('|', COALESCE(price_warning_reason,'-'), COALESCE(gift_warning_reason,'-'), total::text) FROM orders WHERE id=$1`, id)
	}
	// lines reads every line of a sale as price/quantity/subtotal/list price, in sale order.
	lines := func(id string) string {
		return str(`SELECT string_agg(concat_ws('/', price::text, quantity::text, subtotal::text, COALESCE(list_price::text,'-')), ' ' ORDER BY line_no)
		              FROM order_items WHERE order_id=$1`, id)
	}
	stock := func(pid, size string) int {
		t.Helper()
		var n int
		if err := pool.QueryRow(ctx, `SELECT stock FROM outlet_variant_stock WHERE outlet_id=$1 AND product_id=$2 AND variant_size=$3`, outlet, pid, size).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	want := func(t *testing.T, p map[string]any, wantMarks, wantLines string) {
		t.Helper()
		id := orderID(p)
		if got := marks(id); got != wantMarks {
			t.Errorf("marks = %s, want %s", got, wantMarks)
		}
		if got := lines(id); got != wantLines {
			t.Errorf("lines = %s, want %s", got, wantLines)
		}
	}

	for _, route := range routes {
		t.Run("price_"+route.name, func(t *testing.T) {
			for _, c := range []struct {
				name             string
				line             map[string]any
				marks, wantLines string
			}{
				{"outlet price", line(priced, size, 90000, 1), "-|-|90000.00", "90000.00/1/90000.00/-"},
				{"general price at an outlet with its own", line(priced, size, 100000, 1), "list_price_differs|-|100000.00", "100000.00/1/100000.00/90000.00"},
				{"general price", line(plain, size, 50000, 2), "-|-|100000.00", "50000.00/2/100000.00/-"},
				{"free of charge without being a gift", line(plain, size, 0, 1), "list_price_differs|-|0.00", "0.00/1/0.00/50000.00"},
				{"under a rupiah off", line(plain, size, 49999.6, 1), "-|-|49999.60", "49999.60/1/49999.60/-"},
				{"variant no longer there", line(plain, "9ml", 12345, 1), "-|-|12345.00", "12345.00/1/12345.00/-"},
			} {
				p := sale(c.line)
				before := stock(plain, size) + stock(priced, size)
				route.sell(t, p)
				t.Log(c.name)
				want(t, p, c.marks, c.wantLines)
				moved := c.line["quantity"].(int)
				if c.line["variantSize"] != size {
					moved = 0
				}
				if got := before - stock(plain, size) - stock(priced, size); got != moved {
					t.Errorf("%s: stock moved %d, want %d", c.name, got, moved)
				}
				if got := str(`SELECT discount_warning::text FROM orders WHERE id=$1`, orderID(p)); got != "false" {
					t.Errorf("%s: discount_warning = %s", c.name, got)
				}
			}
			// Only the differing line carries the list price, and the sale is marked once.
			p := sale(line(plain, size, 50000, 1), line(plain, size, 45000, 1), line(priced, size, 95000, 1))
			route.sell(t, p)
			want(t, p, "list_price_differs|-|190000.00", "50000.00/1/50000.00/- 45000.00/1/45000.00/50000.00 95000.00/1/95000.00/90000.00")
		})

		t.Run("same_size_twice_"+route.name, func(t *testing.T) {
			for _, price := range []float64{70000, 80000} {
				p := sale(line(twice, size, price, 1))
				route.sell(t, p)
				if got := str(`SELECT COALESCE(price_warning_reason,'-') FROM orders WHERE id=$1`, orderID(p)); got != "-" {
					t.Errorf("price %v: mark = %s, want none", price, got)
				}
			}
			p := sale(line(twice, size, 75000, 1))
			route.sell(t, p)
			if got := str(`SELECT COALESCE(price_warning_reason,'-') FROM orders WHERE id=$1`, orderID(p)); got != "list_price_differs" {
				t.Errorf("price between the two: mark = %s", got)
			}
		})
	}

	// A line with only the old isBundle flag is a normal line.
	t.Run("old_bundle_flag_is_no_exemption", func(t *testing.T) {
		l := line(plain, size, 45000, 1)
		l["isBundle"] = true
		p := sale(l)
		synced(t, p)
		want(t, p, "list_price_differs|-|45000.00", "45000.00/1/45000.00/50000.00")
	})

	t.Run("no_price_mark_on_a_gift", func(t *testing.T) {
		promo, err := wr.CreatePromotion(ctx, write.Promotion{Name: "SM bxgy", Type: "buy_x_get_y", IsActive: true,
			BXGYConfig: &write.BXGYConfigInput{BuyQuantity: 1, GetQuantity: 1, BuyProductIDs: []string{plain},
				GetProductIDs: []string{gift}, GetDiscountKind: "percentage", GetDiscountValue: 100}})
		if err != nil {
			t.Fatal(err)
		}
		for _, route := range routes {
			free := line(gift, size, 0, 1)
			free["isReward"], free["rewardPromotionId"] = true, promo
			p := sale(line(plain, size, 50000, 1), free)
			route.sell(t, p)
			want(t, p, "-|-|50000.00", "50000.00/1/50000.00/- 0.00/1/0.00/-")
			if got := str(`SELECT count(*)::text FROM promo_reward_grants WHERE order_id=$1`, orderID(p)); got != "1" {
				t.Errorf("%s: grants = %s, want 1", route.name, got)
			}
		}
	})

	piece := func(pid, size, role string, price, basis float64) map[string]any {
		l := line(pid, size, price, 1)
		l["bundleGroup"], l["bundleRole"], l["bundlePrice"], l["bundleBasisPrice"] = 1, role, 850000.0, basis
		return l
	}
	t.Run("no_price_mark_on_bundle_pieces", func(t *testing.T) {
		for _, route := range routes {
			p := sale(piece(champ, large, "large", 675498, 1200000), piece(champ, atom, "atomizer", 140728, 250000),
				piece(champ, vial, "vial", 33774, 60000))
			p["amountPaid"] = 850000
			route.sell(t, p)
			if got := marks(orderID(p)); got != "-|-|850000.00" {
				t.Errorf("%s: marks = %s", route.name, got)
			}
			if got := str(`SELECT count(*)::text FROM order_items WHERE order_id=$1 AND bundle_group=1 AND list_price IS NULL`, orderID(p)); got != "3" {
				t.Errorf("%s: unmarked pieces = %s, want 3", route.name, got)
			}
		}
	})

	// Broken bundle fields are removed from a synced sale later on; the line was still captured
	// as a piece, so it gets no price mark.
	t.Run("no_price_mark_on_a_stripped_bundle", func(t *testing.T) {
		l := piece(champ, large, "large", 400000, 1200000)
		l["quantity"], l["subtotal"] = 2, 800000.0
		p := sale(l)
		synced(t, p)
		want(t, p, "-|-|800000.00", "400000.00/2/800000.00/-")
		if got := str(`SELECT COALESCE(discount_warning_reason,'-') FROM orders WHERE id=$1`, orderID(p)); got != "bundle_invalid" {
			t.Errorf("discount reason = %s, want the fields removed", got)
		}
	})

	openShift := func(status string) string {
		id := newID()
		exec(`UPDATE shifts SET status='closed', closed_at=now() WHERE outlet_id=$1 AND status='open'`, outlet)
		exec(`INSERT INTO shifts(id,outlet_id,cashier_id,cashier_name,status,opened_at) VALUES($1,$2,$3,'SM',$4,now() - interval '1 hour')`,
			id, outlet, cashier, status)
		return id
	}
	// voidSale cancels a sale from the Backoffice and returns the id of its replacement, if any.
	voidSale := func(t *testing.T, id, mode string) string {
		t.Helper()
		if code, _, raw := call("/orders/"+id+"/void", "", map[string]any{"reasonCode": "salah_barang", "mode": mode, "clientVoidUuid": newID()}); code != http.StatusOK {
			t.Fatalf("void %s: %d %s", mode, code, raw)
		}
		return str(`SELECT (SELECT id::text FROM orders WHERE replaces_order_id=$1)`, id)
	}

	t.Run("no_price_mark_on_a_replacement", func(t *testing.T) {
		shift := openShift("open")
		sold := func() string {
			t.Helper()
			p := sale(line(plain, size, 45000, 1))
			p["shiftId"] = shift
			synced(t, p)
			if got := marks(orderID(p)); got != "list_price_differs|-|45000.00" {
				t.Fatalf("original marks = %s", got)
			}
			return orderID(p)
		}
		// "Batalkan & perbaiki" in the Backoffice.
		repl := voidSale(t, sold(), "replace")
		if got := marks(repl) + " " + lines(repl); got != "-|-|45000.00 45000.00/1/45000.00/-" {
			t.Errorf("Backoffice replacement = %s", got)
		}
		// Voided for later, then replaced by the tablet.
		original := sold()
		voidSale(t, original, "later")
		p := sale(line(plain, size, 45000, 1))
		p["replacesOrderId"], p["shiftId"] = original, shift
		synced(t, p)
		want(t, p, "-|-|45000.00", "45000.00/1/45000.00/-")
		if got := str(`SELECT replaces_order_id::text FROM orders WHERE id=$1`, orderID(p)); got != original {
			t.Errorf("replaces_order_id = %s", got)
		}
	})

	t.Run("batch_sent_twice", func(t *testing.T) {
		p := sale(line(plain, size, 45000, 1))
		item := batchItem(p)
		send(t, item, "ok")
		row := func() string {
			return marks(orderID(p)) + " " + lines(orderID(p)) + fmt.Sprintf(" %d %s", stock(plain, size),
				str(`SELECT count(*)::text FROM orders WHERE order_uuid=$1`, p["orderUuid"]))
		}
		first := row()
		send(t, item, "duplicate")
		if got := row(); got != first {
			t.Errorf("after the resend = %s, was %s", got, first)
		}
	})

	// A sale without its number, or with one that is no uuid, is wrong data and leaves nothing.
	t.Run("direct_sale_without_its_number", func(t *testing.T) {
		counts := func() string {
			return fmt.Sprintf("%s %d", str(`SELECT (SELECT count(*) FROM orders)::text||'/'||(SELECT count(*) FROM processed_keys)::text`), stock(plain, size))
		}
		before := counts()
		for name, number := range map[string]any{"missing": nil, "empty": "", "malformed": "not-a-number"} {
			p := sale(line(plain, size, 50000, 1))
			if delete(p, "orderUuid"); number != nil {
				p["orderUuid"] = number
			}
			code, out, raw := call("/orders", "sm-"+newID(), p)
			if msg, _ := out["error"].(string); code != http.StatusBadRequest || !strings.HasPrefix(msg, "Data penjualan tidak valid") {
				t.Errorf("%s: %d %s", name, code, raw)
			}
		}
		if got := counts(); got != before {
			t.Errorf("after the refused sales = %s, was %s", got, before)
		}
	})

	t.Run("sale_into_a_closed_shift", func(t *testing.T) {
		p := sale(line(plain, size, 45000, 1))
		p["shiftId"] = openShift("closed")
		synced(t, p)
		want(t, p, "list_price_differs|-|45000.00", "45000.00/1/45000.00/50000.00")
		if got := str(`SELECT arrived_after_close::text FROM orders WHERE id=$1`, orderID(p)); got != "true" {
			t.Errorf("arrived_after_close = %s", got)
		}
	})
}
