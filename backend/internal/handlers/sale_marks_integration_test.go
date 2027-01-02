package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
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

// The marks of a sale. A normal line sold at a price other than the price list, or one that is not
// in the price list, and a gift line the server cannot confirm are stored as captured and marked,
// on the direct and the sync route
// (opt-in fresh synthetic cluster, port 26510, prefix SM).
func TestSaleMarksPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "SM", 26510)
	const (
		outlet  = "00000000-0000-4000-9900-000000000001"
		other   = "00000000-0000-4000-9900-000000000002" // has its own price for plain
		cashier = "00000000-0000-4000-9900-000000000011"
		device  = "00000000-0000-4000-9900-0000000000d1"
		// priced: general 100000, this outlet 90000. plain: 50000. twice: one size stored twice.
		priced = "00000000-0000-4000-9900-000000000021"
		plain  = "00000000-0000-4000-9900-000000000022"
		twice  = "00000000-0000-4000-9900-000000000023"
		gift   = "00000000-0000-4000-9900-000000000024"
		champ  = "00000000-0000-4000-9900-000000000025"
		duo    = "00000000-0000-4000-9900-000000000026" // 100000, sold in a bundle promotion
		size   = "110ml"
		large  = "120ml EXTRAIT DE PARFUM"
		atom   = "10ml ATOMIZER"
		vial   = "2ml EXTRAIT DE PARFUM"
		// priced in the small size: general 30000, this outlet 25000.
		small = "50ml"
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
	exec(`INSERT INTO products(id,name) VALUES($1,'SM priced'),($2,'SM plain'),($3,'SM twice'),($4,'SM gift'),($5,'SM champion'),($6,'SM duo')`,
		priced, plain, twice, gift, champ, duo)
	for i, v := range []struct {
		pid, size, category string
		price               int
	}{
		{priced, size, "OTHER", 100000}, {priced, small, "OTHER", 30000}, {plain, size, "OTHER", 50000},
		{twice, size, "OTHER", 70000}, {twice, size, "OTHER", 80000}, {gift, size, "OTHER", 40000},
		{duo, size, "OTHER", 100000}, {champ, large, "EXT", 1200000}, {champ, atom, "ATOMIZER", 250000}, {champ, vial, "EXT", 60000},
	} {
		exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
		      VALUES($1,$2,$3,0,$4,$5,$6)`, v.pid, v.size, v.price, fmt.Sprintf("SMSKU%d", i), fmt.Sprintf("sm-%d", i), v.category)
	}
	exec(`INSERT INTO outlet_variant_price(outlet_id,product_id,variant_size,price) VALUES($1,$2,$3,90000)`, outlet, priced, size)
	exec(`INSERT INTO outlet_variant_price(outlet_id,product_id,variant_size,price) VALUES($1,$2,$3,25000)`, outlet, priced, small)
	exec(`INSERT INTO outlets(id,name) VALUES($1,'SM other outlet')`, other)
	exec(`INSERT INTO outlet_variant_price(outlet_id,product_id,variant_size,price) VALUES($1,$2,$3,45000)`, other, plain, size)
	exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock)
	      SELECT DISTINCT $1::uuid, product_id, size, 100 FROM product_variants`, outlet)
	exec(`INSERT INTO bundle_prices(line,size,price) VALUES('','120ml',795000),('EXTRAIT DE PARFUM','120ml',850000)`)
	exec(`DELETE FROM price_history`) // the prices of the fixture have always been valid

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
	router.Post("/orders/{id}/refund", h.RefundOrder)
	router.Get("/orders", h.Orders)
	router.Get("/reports/summary", h.ReportSummary)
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
	// markedLines reads every line of a sale as mark/list price of a marked gift, in sale order.
	markedLines := func(id string) string {
		return str(`SELECT string_agg(concat_ws('/', COALESCE(mark_reason,'-'), COALESCE(gift_list_price::text,'-')), ' ' ORDER BY line_no)
		              FROM order_items WHERE order_id=$1`, id)
	}
	wantLineMarks := func(t *testing.T, id, want string) {
		t.Helper()
		if got := markedLines(id); got != want {
			t.Errorf("line marks = %s, want %s", got, want)
		}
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
				{"price of another outlet", line(plain, size, 45000, 1), "list_price_differs|-|45000.00", "45000.00/1/45000.00/50000.00"},
				{"price of the other size", line(priced, size, 25000, 1), "list_price_differs|-|25000.00", "25000.00/1/25000.00/90000.00"},
				{"size not in the price list", line(plain, "9ml", 12345, 1), "not_in_price_list|-|12345.00", "12345.00/1/12345.00/-"},
				{"product not in the price list", line(newID(), size, 12345, 1), "not_in_price_list|-|12345.00", "12345.00/1/12345.00/-"},
			} {
				p := sale(c.line)
				before := stock(plain, size) + stock(priced, size)
				route.sell(t, p)
				missing := strings.HasPrefix(c.marks, "not_in_price_list")
				t.Log(c.name)
				want(t, p, c.marks, c.wantLines)
				moved := c.line["quantity"].(int)
				if missing {
					moved = 0
				}
				if got := before - stock(plain, size) - stock(priced, size); got != moved {
					t.Errorf("%s: stock moved %d, want %d", c.name, got, moved)
				}
				if got := str(`SELECT discount_warning::text FROM orders WHERE id=$1`, orderID(p)); got != "false" {
					t.Errorf("%s: discount_warning = %s", c.name, got)
				}
				// A line that is not in the price list keeps its stock exception as well.
				if got := str(`SELECT count(*)::text FROM sale_stock_exceptions WHERE order_id=$1 AND kind='unresolved_variant'`, orderID(p)); (got != "0") != missing {
					t.Errorf("%s: stock exceptions = %s", c.name, got)
				}
			}
			// Only the differing line carries the list price, and the sale is marked once.
			p := sale(line(plain, size, 50000, 1), line(plain, size, 45000, 1), line(priced, size, 95000, 1))
			route.sell(t, p)
			want(t, p, "list_price_differs|-|190000.00", "50000.00/1/50000.00/- 45000.00/1/45000.00/50000.00 95000.00/1/95000.00/90000.00")
			// Both marks are joined, each once, whatever the order of the lines.
			p = sale(line(plain, "9ml", 1000, 1), line(plain, "8ml", 1000, 1), line(plain, size, 45000, 1))
			route.sell(t, p)
			want(t, p, "list_price_differs,not_in_price_list|-|47000.00",
				"1000.00/1/1000.00/- 1000.00/1/1000.00/- 45000.00/1/45000.00/50000.00")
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
		// Such a line has no stock exception when its size is unknown: the mark is its only trace.
		l = line(plain, "9ml", 12345, 1)
		l["isBundle"] = true
		p = sale(l)
		synced(t, p)
		want(t, p, "not_in_price_list|-|12345.00", "12345.00/1/12345.00/-")
	})

	// A bundle field on a line outside a bundle: refused on the direct route; removed and marked as
	// an invalid bundle on the sync route, where the line is then compared with the price list.
	t.Run("stray_bundle_field", func(t *testing.T) {
		for field, value := range map[string]any{"bundleRole": "large", "bundlePrice": 850000.0, "bundleBasisPrice": 1200000.0} {
			l := line(plain, size, 45000, 1)
			l[field] = value
			if code, _, raw := call("/orders", "sm-"+newID(), sale(l)); code < 400 || code >= 500 {
				t.Errorf("%s direct: %d %s", field, code, raw)
			}
			p := sale(l)
			synced(t, p)
			want(t, p, "list_price_differs|-|45000.00", "45000.00/1/45000.00/50000.00")
			if got := str(`SELECT COALESCE(discount_warning_reason,'-') FROM orders WHERE id=$1`, orderID(p)); got != "bundle_invalid" {
				t.Errorf("%s: discount reason = %s", field, got)
			}
		}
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
			// A differing line after a gift keeps its own list price.
			p = sale(line(plain, size, 50000, 1), free, line(plain, size, 45000, 1))
			route.sell(t, p)
			want(t, p, "list_price_differs|-|95000.00", "50000.00/1/50000.00/- 0.00/1/0.00/- 45000.00/1/45000.00/50000.00")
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

	// Broken bundle fields are removed from a synced sale, so the line is compared like a normal one.
	t.Run("price_mark_on_a_stripped_bundle", func(t *testing.T) {
		l := piece(champ, large, "large", 400000, 1200000)
		l["quantity"], l["subtotal"] = 2, 800000.0
		p := sale(l)
		synced(t, p)
		want(t, p, "list_price_differs|-|800000.00", "400000.00/2/800000.00/1200000.00")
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

	// A replacement is judged by the sale it replaces: a line with the same product, size and price
	// takes over that line's list price, every other line is compared like in any sale.
	t.Run("price_mark_of_a_replacement", func(t *testing.T) {
		shift := openShift("open")
		setPrice := func(price int) {
			exec(`UPDATE product_variants SET price=$1 WHERE product_id=$2 AND size=$3`, price, plain, size)
		}
		defer setPrice(50000)
		inShift := func(lines ...map[string]any) map[string]any {
			p := sale(lines...)
			p["shiftId"] = shift
			return p
		}
		sold := func(t *testing.T, lines ...map[string]any) string {
			t.Helper()
			p := inShift(lines...)
			synced(t, p)
			return orderID(p)
		}
		// The three ways: "Batalkan & perbaiki" in the Backoffice; voided for later, then replaced by
		// the tablet; and the tablet sending the void together with the replacement.
		ways := []struct {
			name    string
			replace func(t *testing.T, original string, lines ...map[string]any) string
		}{
			{"backoffice", func(t *testing.T, original string, _ ...map[string]any) string {
				t.Helper()
				return voidSale(t, original, "replace")
			}},
			{"later", func(t *testing.T, original string, lines ...map[string]any) string {
				t.Helper()
				voidSale(t, original, "later")
				p := inShift(lines...)
				p["replacesOrderId"] = original
				synced(t, p)
				return orderID(p)
			}},
			{"with_the_void", func(t *testing.T, original string, lines ...map[string]any) string {
				t.Helper()
				p := inShift(lines...)
				item := batchItem(p)
				item["type"] = "void"
				item["payload"] = map[string]any{"orderId": original, "reasonCode": "salah_barang", "mode": "replace",
					"deviceId": device, "orderUuid": newID(), "replacement": p}
				send(t, item, "ok")
				return str(`SELECT (SELECT id::text FROM orders WHERE replaces_order_id=$1)`, original)
			}},
		}
		check := func(t *testing.T, name, repl, original, wantMarks, wantLines string) {
			t.Helper()
			if got := str(`SELECT replaces_order_id::text FROM orders WHERE id=$1`, repl); got != original {
				t.Errorf("%s: replaces_order_id = %s", name, got)
			}
			if got := marks(repl) + " " + lines(repl); got != wantMarks+" "+wantLines {
				t.Errorf("%s = %s, want %s %s", name, got, wantMarks, wantLines)
			}
		}
		for _, way := range ways {
			t.Run(way.name, func(t *testing.T) {
				// A marked sale stays marked, with the list price it was judged by.
				setPrice(50000)
				l := line(plain, size, 45000, 1)
				original := sold(t, l)
				setPrice(60000)
				repl := way.replace(t, original, l)
				check(t, "marked", repl, original, "list_price_differs|-|45000.00", "45000.00/1/45000.00/50000.00")
				wantLineMarks(t, repl, "list_price_differs/-")

				// An unmarked sale stays unmarked, though the price list changed since.
				setPrice(50000)
				l = line(plain, size, 50000, 1)
				original = sold(t, l)
				setPrice(60000)
				check(t, "unmarked", way.replace(t, original, l), original, "-|-|50000.00", "50000.00/1/50000.00/-")

				// A line that was not in the price list is still not in it.
				l = line(plain, "9ml", 12345, 1)
				original = sold(t, l)
				check(t, "not in the list", way.replace(t, original, l), original, "not_in_price_list|-|12345.00", "12345.00/1/12345.00/-")

				// A marked item that left the price list since keeps its mark and gets the other one.
				gone := newID()
				exec(`INSERT INTO products(id,name) VALUES($1,'SM gone')`, gone)
				exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
				      VALUES($1,$2,50000,0,$3,$3,'OTHER')`, gone, size, "sm-gone-"+way.name)
				l = line(gone, size, 45000, 1)
				original = sold(t, l)
				exec(`DELETE FROM product_variants WHERE product_id=$1`, gone)
				// A Backoffice correction copies the marks; a tablet's replacement is compared again.
				marked := "list_price_differs,not_in_price_list"
				if way.name == "backoffice" {
					marked = "list_price_differs"
				}
				repl = way.replace(t, original, l)
				check(t, "marked, then not in the list", repl, original, marked+"|-|45000.00", "45000.00/1/45000.00/50000.00")
				// A copied line keeps its own mark; one compared again gets both.
				wantLineMarks(t, repl, marked+"/-")
				if way.name != "backoffice" {
					return
				}
				check(t, "corrected again", voidSale(t, repl, "replace"), repl, marked+"|-|45000.00", "45000.00/1/45000.00/50000.00")

				// An honest sale whose size is deleted afterwards gets no mark.
				gone = newID()
				exec(`INSERT INTO products(id,name) VALUES($1,'SM gone later')`, gone)
				exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
				      VALUES($1,$2,50000,0,'sm-later','sm-later','OTHER')`, gone, size)
				original = sold(t, line(gone, size, 50000, 1))
				exec(`DELETE FROM product_variants WHERE product_id=$1`, gone)
				repl = voidSale(t, original, "replace")
				check(t, "deleted since", repl, original, "-|-|50000.00", "50000.00/1/50000.00/-")
				check(t, "deleted since, again", voidSale(t, repl, "replace"), repl, "-|-|50000.00", "50000.00/1/50000.00/-")

				// A size added to the price list since does not clear the mark.
				l = line(plain, "7ml", 12345, 1)
				original = sold(t, l)
				exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
				      VALUES($1,'7ml',50000,0,'sm-7ml','sm-7ml','OTHER')`, plain)
				defer exec(`DELETE FROM product_variants WHERE product_id=$1 AND size='7ml'`, plain)
				repl = voidSale(t, original, "replace")
				check(t, "added since", repl, original, "not_in_price_list|-|12345.00", "12345.00/1/12345.00/-")
				check(t, "added since, again", voidSale(t, repl, "replace"), repl, "not_in_price_list|-|12345.00", "12345.00/1/12345.00/-")
			})
		}
		setPrice(50000)

		// Another item at a made-up price that keeps the total is marked. The Backoffice copies the
		// lines, so only the tablet can do this.
		for _, way := range ways[1:] {
			original := sold(t, line(plain, size, 50000, 1))
			check(t, way.name+" other item", way.replace(t, original, line(priced, size, 50000, 1)), original,
				"list_price_differs|-|50000.00", "50000.00/1/50000.00/90000.00")
			// The same item at another price is compared again.
			original = sold(t, line(plain, size, 50000, 1))
			check(t, way.name+" other price", way.replace(t, original, line(plain, size, 25000, 2)), original,
				"list_price_differs|-|50000.00", "25000.00/2/50000.00/50000.00")
		}

		// A line that was not in the price list was never compared: once the size is added, a tablet's
		// replacement compares it, and only the price that was sold then leaves no mark.
		for i, way := range ways[1:] {
			for _, added := range []struct {
				size, mark, list string
				price            int
			}{
				{fmt.Sprintf("8ml-%d", i), "list_price_differs", "50000.00", 50000},
				// Without an own mark the replacement of a marked sale says what it replaces.
				{fmt.Sprintf("9ml-%d", i), "replaces_marked_sale", "-", 12345},
			} {
				l := line(plain, added.size, 12345, 1)
				original := sold(t, l)
				exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
				      VALUES($1,$2,$3,0,$4,$4,'OTHER')`, plain, added.size, added.price, "sm-"+added.size)
				check(t, way.name+" added at "+fmt.Sprint(added.price), way.replace(t, original, l), original,
					added.mark+"|-|12345.00", "12345.00/1/12345.00/"+added.list)
				exec(`DELETE FROM product_variants WHERE product_id=$1 AND size=$2`, plain, added.size)
			}
		}

		// A half-price gift that an older tablet sends back as a normal line at the same price.
		promo, err := wr.CreatePromotion(ctx, write.Promotion{Name: "SM half", Type: "buy_x_get_y", IsActive: true,
			BXGYConfig: &write.BXGYConfigInput{BuyQuantity: 1, GetQuantity: 1, BuyProductIDs: []string{plain},
				GetProductIDs: []string{gift}, GetDiscountKind: "percentage", GetDiscountValue: 50}})
		if err != nil {
			t.Fatal(err)
		}
		free := line(gift, size, 20000, 1)
		free["isReward"], free["rewardPromotionId"] = true, promo
		original := sold(t, line(plain, size, 50000, 1), free)
		check(t, "half-price gift", ways[1].replace(t, original, line(plain, size, 50000, 1), line(gift, size, 20000, 1)), original,
			"list_price_differs|-|70000.00", "50000.00/1/50000.00/- 20000.00/1/20000.00/40000.00")

		// Nor is it taken over from a correction that stores the gift without its promotion, because
		// that promotion was switched off since.
		for _, way := range ways[1:] {
			exec(`UPDATE promotions SET is_active=true WHERE id=$1`, promo)
			original = sold(t, line(plain, size, 50000, 1), free)
			exec(`UPDATE promotions SET is_active=false WHERE id=$1`, promo)
			repl := voidSale(t, original, "replace")
			check(t, way.name+" corrected half-price gift", way.replace(t, repl, line(plain, size, 50000, 1), line(gift, size, 20000, 1)), repl,
				"list_price_differs|-|70000.00", "50000.00/1/50000.00/- 20000.00/1/20000.00/40000.00")
		}

		// A price is taken over only for as many units as the replaced sale had at it. The filler
		// keeps the total of the replaced sale, which the replacement has to match.
		for _, way := range ways[1:] {
			sell := func(filler int) (string, map[string]any) {
				setPrice(50000)
				f := line(priced, small, 25000, filler)
				o := sold(t, line(plain, size, 50000, 1), f)
				setPrice(60000)
				return o, f
			}
			original, filler := sell(2)
			check(t, way.name+" same units", way.replace(t, original, line(plain, size, 50000, 1), filler), original,
				"-|-|100000.00", "50000.00/1/50000.00/- 25000.00/2/50000.00/-")
			original, _ = sell(4)
			check(t, way.name+" more units", way.replace(t, original, line(plain, size, 50000, 3)), original,
				"older_list_price|-|150000.00", "50000.00/3/150000.00/60000.00")
			original, _ = sell(2)
			check(t, way.name+" two lines against one unit", way.replace(t, original, line(plain, size, 50000, 1), line(plain, size, 50000, 1)), original,
				"older_list_price|-|100000.00", "50000.00/1/50000.00/- 50000.00/1/50000.00/60000.00")
		}

		// A marked gift takes nothing over: the normal line behind it still does.
		for _, way := range ways[1:] {
			setPrice(50000)
			original := sold(t, line(plain, size, 50000, 1), line(priced, small, 25000, 2))
			setPrice(60000)
			g := line(plain, size, 50000, 1)
			g["isReward"] = true
			repl := way.replace(t, original, g, line(plain, size, 50000, 1))
			check(t, way.name+" gift before the line", repl, original,
				"-|gift_no_reason|100000.00", "50000.00/1/50000.00/- 50000.00/1/50000.00/-")
			wantLineMarks(t, repl, "gift_no_reason/60000.00 -/-")
		}

		// Neither a price of Rp0 nor the share of a bundle piece is taken over.
		setPrice(50000)
		original = sold(t, line(plain, size, 0, 1))
		setPrice(60000)
		check(t, "rp0 line", ways[1].replace(t, original, line(plain, size, 0, 1)), original,
			"list_price_differs|-|0.00", "0.00/1/0.00/60000.00")
		setPrice(50000)
		bundle := inShift(piece(champ, large, "large", 675498, 1200000), piece(champ, atom, "atomizer", 140728, 250000),
			piece(champ, vial, "vial", 33774, 60000))
		bundle["amountPaid"] = 850000
		synced(t, bundle)
		original = orderID(bundle)
		check(t, "bundle shares without bundle fields", ways[1].replace(t, original,
			line(champ, large, 675498, 1), line(champ, atom, 140728, 1), line(champ, vial, 33774, 1)), original,
			"list_price_differs|-|850000.00",
			"675498.00/1/675498.00/1200000.00 140728.00/1/140728.00/250000.00 33774.00/1/33774.00/60000.00")

		// A Backoffice correction keeps the list price of each line it copies, also at Rp0.
		setPrice(50000)
		original = sold(t, line(plain, size, 0, 1))
		setPrice(60000)
		check(t, "rp0 line in the backoffice", voidSale(t, original, "replace"), original,
			"list_price_differs|-|0.00", "0.00/1/0.00/50000.00")

		// A line of a sale that was marked as a gift or as a broken bundle was never compared, so its
		// price is not taken over.
		setPrice(50000)
		for name, mark := range map[string]func(map[string]any){
			"only claims to be a gift": func(l map[string]any) { l["isReward"] = true },
			"stray bundle field":       func(l map[string]any) { l["bundleRole"] = "vial" },
		} {
			for _, way := range ways[1:] {
				l := line(plain, size, 12345, 1)
				mark(l)
				original = sold(t, l)
				check(t, way.name+" "+name, way.replace(t, original, line(plain, size, 12345, 1)), original,
					"list_price_differs|-|12345.00", "12345.00/1/12345.00/50000.00")
			}
		}

		// A sale from before the lines were compared: its removed bundle field is all that says so.
		setPrice(50000)
		for _, way := range ways[1:] {
			l := line(plain, size, 45000, 1)
			l["bundleRole"] = "vial"
			original = sold(t, l)
			exec(`UPDATE order_items SET list_price=NULL, mark_reason=NULL WHERE order_id=$1`, original)
			exec(`UPDATE orders SET price_warning_reason=NULL WHERE id=$1`, original)
			if got := str(`SELECT discount_warning_reason FROM orders WHERE id=$1`, original); got != "bundle_invalid" {
				t.Fatalf("%s older sale: discount reason = %s", way.name, got)
			}
			check(t, way.name+" older sale with a stray bundle field", way.replace(t, original, line(plain, size, 45000, 1)), original,
				"list_price_differs|-|45000.00", "45000.00/1/45000.00/50000.00")
		}

		// A marked line keeps the list price it was judged by, also next to a gift that marked its sale
		// and once that price is the sold one. Items of its own: the later cases count on plain's prices.
		for i, way := range ways[1:] {
			own, sku := newID(), fmt.Sprintf("sm-taken-%d", i)
			exec(`INSERT INTO products(id,name) VALUES($1,$2)`, own, "SM taken "+way.name)
			exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
			      VALUES($1,$2,50000,0,$3,$3,'OTHER')`, own, size, sku)
			exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,$3,100)`, outlet, own, size)
			price := func(p int) { exec(`UPDATE product_variants SET price=$2 WHERE product_id=$1`, own, p) }

			g := line(own, size, 0, 1)
			g["isReward"] = true
			original = sold(t, line(own, size, 45000, 1), g)
			price(60000)
			check(t, way.name+" marked line next to a gift", way.replace(t, original, line(own, size, 45000, 1)), original,
				"list_price_differs|-|45000.00", "45000.00/1/45000.00/50000.00")

			price(50000)
			original = sold(t, line(own, size, 45000, 1))
			price(45000)
			repl := way.replace(t, original, line(own, size, 45000, 1))
			check(t, way.name+" list price is the sold one now", repl, original,
				"list_price_differs|-|45000.00", "45000.00/1/45000.00/50000.00")
			wantLineMarks(t, repl, "list_price_differs/-")
		}

		// A loyalty gift that the Backoffice copies is not compared.
		loyal := line(gift, size, 0, 1)
		loyal["isReward"], loyal["rewardConditionId"] = true, newID()
		original = sold(t, line(plain, size, 50000, 1), loyal)
		repl := voidSale(t, original, "replace")
		if got := str(`SELECT COALESCE(price_warning_reason,'-') FROM orders WHERE id=$1`, repl); got != "-" {
			t.Errorf("loyalty gift in a replacement: price mark = %s", got)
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

	// The units of one sale are bounded: more is wrong data on both routes and leaves nothing.
	t.Run("more_units_than_a_sale_holds", func(t *testing.T) {
		promo, err := wr.CreatePromotion(ctx, write.Promotion{Name: "SM units", Type: "spin_wheel", IsActive: true,
			SpinWheelConfig: &write.SpinWheelConfigInput{BundlesPerSpin: 2, Prizes: []write.SpinWheelPrizeInput{{ProductID: gift, VariantSize: size}}}})
		if err != nil {
			t.Fatal(err)
		}
		prize := line(gift, size, 0, math.MaxInt32)
		prize["isReward"], prize["rewardPromotionId"] = true, promo
		counts := func() string {
			return fmt.Sprintf("%s %d", str(`SELECT (SELECT count(*) FROM orders)::text||'/'||(SELECT count(*) FROM promo_reward_grants)::text`), stock(gift, size))
		}
		before := counts()
		p := sale(line(plain, size, 50000, 1), prize)
		code, out, raw := call("/orders", "sm-"+newID(), p)
		if msg, _ := out["error"].(string); code < 400 || code >= 500 || !strings.HasPrefix(msg, "Data penjualan") {
			t.Errorf("direct: %d %s", code, raw)
		}
		code, out, raw = call("/sync/batch", "", map[string]any{"items": []any{batchItem(p)}})
		if code != http.StatusOK {
			t.Fatalf("batch %d %s", code, raw)
		}
		if res := out["data"].(map[string]any)["results"].([]any)[0].(map[string]any); res["code"] != "rejected" || res["retryable"] != false {
			t.Errorf("sync result = %v", res)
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

	// ── Gifts ────────────────────────────────────────────────
	// A gift line stays in the sale as captured; one the server cannot confirm is marked.
	giftLine := func(pid, size string, price float64, qty int, promo string) map[string]any {
		l := line(pid, size, price, qty)
		l["isReward"] = true
		if promo != "" {
			l["rewardPromotionId"] = promo
		}
		return l
	}
	newPromo := func(t *testing.T, p write.Promotion) string {
		t.Helper()
		p.IsActive = true
		if p.Name == "" {
			p.Name = "SM gift " + newID()
		}
		id, err := wr.CreatePromotion(ctx, p)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	bxgy := func(t *testing.T, percent float64) string {
		t.Helper()
		return newPromo(t, write.Promotion{Type: "buy_x_get_y", BXGYConfig: &write.BXGYConfigInput{BuyQuantity: 1, GetQuantity: 1,
			BuyProductIDs: []string{plain}, GetProductIDs: []string{gift}, GetDiscountKind: "percentage", GetDiscountValue: percent}})
	}
	bundlePromo := func(t *testing.T, pid string, quantity int, price float64) string {
		t.Helper()
		return newPromo(t, write.Promotion{Type: "bundle", BundleConfig: &write.BundleConfigInput{
			Slots: []write.BundleSlotInput{{ProductKeys: []string{pid}, Quantity: quantity}}, BundlePrice: price}})
	}
	spin := func(t *testing.T) string {
		t.Helper()
		return newPromo(t, write.Promotion{Type: "spin_wheel", SpinWheelConfig: &write.SpinWheelConfigInput{
			BundlesPerSpin: 2, Prizes: []write.SpinWheelPrizeInput{{ProductID: gift, VariantSize: size}}}})
	}
	twoBundles := func() []map[string]any {
		var out []map[string]any
		for group := 1; group <= 2; group++ {
			for _, l := range []map[string]any{piece(champ, large, "large", 675498, 1200000),
				piece(champ, atom, "atomizer", 140728, 250000), piece(champ, vial, "vial", 33774, 60000)} {
				l["bundleGroup"] = group
				out = append(out, l)
			}
		}
		return out
	}
	// grants is the sale's reward grants as count/reward price total.
	grants := func(id string) string {
		return str(`SELECT count(*)::text||'/'||COALESCE(sum(reward_price),0)::text FROM promo_reward_grants WHERE order_id=$1`, id)
	}
	stamps := func(id string) string {
		return str(`SELECT COALESCE(string_agg(reward_promotion_id::text, ',' ORDER BY line_no),'-') FROM order_items WHERE order_id=$1 AND reward_promotion_id IS NOT NULL`, id)
	}
	// gifted checks a stored gift sale: captured total and lines, which of them are gifts, the marks,
	// no discount warning.
	gifted := func(t *testing.T, p map[string]any, giftMark string) string {
		t.Helper()
		id := orderID(p)
		if got, want := marks(id), fmt.Sprintf("-|%s|%.2f", giftMark, p["amountPaid"].(float64)); got != want {
			t.Errorf("marks = %s, want %s", got, want)
		}
		var captured, asGift []string
		for _, l := range p["items"].([]map[string]any) {
			captured = append(captured, fmt.Sprintf("%.2f/%d/%.2f/-", l["price"], l["quantity"], l["subtotal"]))
			asGift = append(asGift, fmt.Sprint(l["isReward"] == true))
		}
		if got := lines(id); got != strings.Join(captured, " ") {
			t.Errorf("lines = %s, want %s", got, strings.Join(captured, " "))
		}
		if got := str(`SELECT string_agg(sold_as_gift::text, ' ' ORDER BY line_no) FROM order_items WHERE order_id=$1`, id); got != strings.Join(asGift, " ") {
			t.Errorf("sold as gift = %s, want %s", got, strings.Join(asGift, " "))
		}
		if got := str(`SELECT COALESCE(discount_warning_reason,'-') FROM orders WHERE id=$1`, id); got != "-" {
			t.Errorf("discount reason = %s", got)
		}
		return id
	}

	// grouped gives every line the refund group a tablet sends for one promotion.
	grouped := func(kind, promo string, items ...map[string]any) []map[string]any {
		for _, l := range items {
			l["refundGroup"] = kind + ":" + promo + ":1"
		}
		return items
	}
	t.Run("gift_kept_after_the_promo_changed", func(t *testing.T) {
		types := []struct {
			name, column, path, value string
			sale                      func(t *testing.T) (map[string]any, string)
		}{
			{"bxgy", "bxgy_config", "{getProductIds}", `["` + priced + `"]`, func(t *testing.T) (map[string]any, string) {
				promo := bxgy(t, 100)
				return sale(line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, promo)), promo
			}},
			{"bundle", "bundle_config", "{slots,0,productKeys}", `["` + priced + `"]`, func(t *testing.T) (map[string]any, string) {
				promo := bundlePromo(t, gift, 2, 40000)
				return sale(line(gift, size, 40000, 1), giftLine(gift, size, 0, 1, promo)), promo
			}},
			{"spin", "spin_wheel_config", "{prizes}", `[]`, func(t *testing.T) (map[string]any, string) {
				promo := spin(t)
				return sale(append(twoBundles(), giftLine(gift, size, 0, 1, promo))...), promo
			}},
		}
		for _, ty := range types {
			for _, change := range []struct {
				name, mark string
				apply      func(promo string)
			}{
				{"switched off", "gift_promo_inactive", func(promo string) { exec(`UPDATE promotions SET is_active=false WHERE id=$1`, promo) }},
				{"deleted", "gift_promo_inactive", func(promo string) { exec(`DELETE FROM promotions WHERE id=$1`, promo) }},
				{"changed", "gift_promo_mismatch", func(promo string) {
					exec(`UPDATE promotions SET `+ty.column+` = jsonb_set(`+ty.column+`, $2::text[], $3::jsonb) WHERE id=$1`, promo, ty.path, ty.value)
				}},
				{"gift product switched off", "gift_promo_mismatch", func(string) { exec(`UPDATE products SET is_active=false WHERE id=$1`, gift) }},
			} {
				for _, route := range routes {
					t.Run(ty.name+" "+change.name+" "+route.name, func(t *testing.T) {
						defer exec(`UPDATE products SET is_active=true WHERE id=$1`, gift)
						p, promo := ty.sale(t)
						change.apply(promo)
						before := stock(gift, size)
						units := 0
						for _, l := range p["items"].([]map[string]any) {
							if l["productId"] == gift {
								units += l["quantity"].(int)
							}
						}
						route.sell(t, p)
						id := gifted(t, p, change.mark)
						if got := before - stock(gift, size); got != units {
							t.Errorf("stock moved %d, want %d", got, units)
						}
						if got := stamps(id); got != promo {
							t.Errorf("reward_promotion_id = %s, want %s", got, promo)
						}
						// A spin prize keeps its grant as long as the promotion row exists.
						wantGrants := "0/0"
						if ty.name == "spin" && change.name != "deleted" {
							wantGrants = "1/0.00"
						}
						if got := grants(id); got != wantGrants {
							t.Errorf("grants = %s, want %s", got, wantGrants)
						}
					})
				}
			}
		}
	})

	// tabletCorrected sells the lines and corrects the sale both ways a tablet does.
	tabletCorrected := func(t *testing.T, items func() []map[string]any, wantMarksGrants string) {
		t.Helper()
		shift := openShift("open")
		inShift := func() map[string]any {
			p := sale(items()...)
			p["shiftId"] = shift
			return p
		}
		for _, withVoid := range []bool{false, true} {
			p := inShift()
			synced(t, p)
			original, repl := orderID(p), inShift()
			if withVoid {
				item := batchItem(repl)
				item["type"] = "void"
				item["payload"] = map[string]any{"orderId": original, "reasonCode": "salah_barang", "mode": "replace",
					"deviceId": device, "orderUuid": newID(), "replacement": repl}
				send(t, item, "ok")
			} else {
				voidSale(t, original, "later")
				repl["replacesOrderId"] = original
				synced(t, repl)
			}
			id := str(`SELECT (SELECT id::text FROM orders WHERE replaces_order_id=$1)`, original)
			if got := marks(id) + " " + grants(id); got != wantMarksGrants {
				t.Errorf("correction with the void %v = %s", withVoid, got)
			}
		}
	}
	t.Run("gift_at_another_price", func(t *testing.T) {
		for _, route := range routes {
			for name, change := range map[string]func(promo string){
				"percentage changed": func(promo string) {
					exec(`UPDATE promotions SET bxgy_config = jsonb_set(bxgy_config,'{getDiscountValue}','60') WHERE id=$1`, promo)
				},
				"price changed": func(string) { exec(`UPDATE product_variants SET price=44000 WHERE product_id=$1`, gift) },
			} {
				t.Run(name+" "+route.name, func(t *testing.T) {
					defer exec(`UPDATE product_variants SET price=40000 WHERE product_id=$1`, gift)
					promo := bxgy(t, 50)
					p := sale(line(plain, size, 50000, 1), giftLine(gift, size, 20000, 1, promo))
					change(promo)
					route.sell(t, p)
					id := gifted(t, p, "gift_price_differs")
					if got := grants(id) + " " + stamps(id); got != "1/20000.00 "+promo {
						t.Errorf("grants and stamp = %s", got)
					}
				})
			}
			t.Run("bundle price changed "+route.name, func(t *testing.T) {
				promo := bundlePromo(t, duo, 2, 150000)
				p := sale(line(duo, size, 100000, 1), giftLine(duo, size, 50000, 1, promo))
				exec(`UPDATE promotions SET bundle_config = jsonb_set(bundle_config,'{bundlePrice}','140000') WHERE id=$1`, promo)
				route.sell(t, p)
				if got := grants(gifted(t, p, "gift_price_differs")); got != "1/50000.00" {
					t.Errorf("grants = %s", got)
				}
			})
			// A paid bottle cheaper than the free one is no bundle any more.
			t.Run("bundle bottle price rose "+route.name, func(t *testing.T) {
				defer exec(`UPDATE product_variants SET price=100000 WHERE product_id=$1`, duo)
				promo := bundlePromo(t, duo, 2, 150000)
				p := sale(line(duo, size, 100000, 1), giftLine(duo, size, 50000, 1, promo))
				exec(`UPDATE product_variants SET price=110000 WHERE product_id=$1`, duo)
				route.sell(t, p)
				id := orderID(p)
				// The paid line is compared with the price list like any sale.
				if got := marks(id) + " " + grants(id); got != "older_list_price|gift_promo_mismatch|150000.00 0/0" {
					t.Errorf("marks and grants = %s", got)
				}
			})
			// The free units come back on two lines in another order than the server allocates them.
			t.Run("bundle lines in another order "+route.name, func(t *testing.T) {
				promo := bundlePromo(t, gift, 3, 70000)
				p := sale(line(gift, size, 40000, 1), giftLine(gift, size, 30000, 1, promo), giftLine(gift, size, 0, 1, promo))
				route.sell(t, p)
				if got := grants(gifted(t, p, "-")); got != "2/30000.00" {
					t.Errorf("grants = %s", got)
				}
			})
		}
		// The cashier chooses which other bottles complete the set, so a free bottle may come to any
		// share between the one next to the cheapest and the one next to the dearest of them.
		t.Run("bundle with a spare bottle", func(t *testing.T) {
			var ids []string
			for i, price := range []int{100000, 120000, 150000} {
				pid := newID()
				exec(`INSERT INTO products(id,name) VALUES($1,$2)`, pid, "SM spare "+pid)
				exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
				      VALUES($1,$2,$3,0,$4,$4,'OTHER')`, pid, size, price, fmt.Sprintf("sm-spare-%d", i))
				exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,$3,100)`, outlet, pid, size)
				ids = append(ids, pid)
			}
			promo := newPromo(t, write.Promotion{Type: "bundle", BundleConfig: &write.BundleConfigInput{BundlePrice: 200000,
				Slots: []write.BundleSlotInput{{ProductKeys: ids, Quantity: 2}}}})
			items := func(share float64) []map[string]any {
				return grouped("bundle", promo, line(ids[1], size, 120000, 1), line(ids[2], size, 150000, 1),
					giftLine(ids[0], size, share, 1, promo))
			}
			for _, c := range []struct {
				share float64
				mark  string
			}{{49999, "gift_price_differs"}, {50000, "-"}, {65000, "-"}, {80000, "-"}, {80001, "gift_price_differs"}} {
				for _, route := range routes {
					p := sale(items(c.share)...)
					route.sell(t, p)
					id := gifted(t, p, c.mark)
					if got, want := grants(id), fmt.Sprintf("1/%.2f", c.share); got != want {
						t.Errorf("%s %.0f: grants = %s, want %s", route.name, c.share, got, want)
					}
				}
			}
			// Neither way of a tablet's correction marks the honest sale.
			tabletCorrected(t, func() []map[string]any { return items(80000) }, "-|-|350000.00 1/80000.00")
		})
		// A replacement keeps the price the gift was sold at, without the price mark of a gift.
		shift := openShift("open")
		promo := bxgy(t, 50)
		defer exec(`UPDATE product_variants SET price=40000 WHERE product_id=$1`, gift)
		p := sale(line(plain, size, 50000, 1), giftLine(gift, size, 20000, 1, promo))
		p["shiftId"] = shift
		synced(t, p)
		exec(`UPDATE product_variants SET price=44000 WHERE product_id=$1`, gift)
		repl := voidSale(t, orderID(p), "replace")
		if got := marks(repl) + " " + grants(repl) + " " + stamps(repl); got != "-|-|70000.00 1/20000.00 "+promo {
			t.Errorf("replacement = %s", got)
		}
	})

	// A promotion the sale does not name is judged in the sale's own context.
	t.Run("gift_of_a_promo_that_does_not_apply", func(t *testing.T) {
		local := time.Now().In(time.FixedZone("WIB", 7*3600))
		for _, c := range []struct {
			name, set string
			arg       any
		}{
			{"ended", "end_date = current_date - $2::int", 3},
			{"not started", "start_date = current_date + $2::int", 3},
			{"wrong day", "active_days = $2::jsonb", fmt.Sprintf("[%d]", (int(local.Weekday())+3)%7)},
			{"outside hours", "active_from_hour = $2, active_to_hour = '" + local.Add(3*time.Hour).Format("15:04") + "'", local.Add(2 * time.Hour).Format("15:04")},
			{"other outlet", "outlet_ids = $2::jsonb", `["` + other + `"]`},
			{"below minimum", "min_purchase = $2::int", 10000000},
			{"code only without a code", "code_only = $2::boolean", true},
		} {
			for _, route := range routes {
				t.Run(c.name+" "+route.name, func(t *testing.T) {
					promo := bxgy(t, 100)
					exec(`UPDATE promotions SET `+c.set+` WHERE id=$1`, promo, c.arg)
					p := sale(line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, promo))
					route.sell(t, p)
					if got := grants(gifted(t, p, "gift_promo_mismatch")); got != "0/0" {
						t.Errorf("grants = %s", got)
					}
				})
			}
		}
		for i, route := range routes {
			t.Run("code only with its code "+route.name, func(t *testing.T) {
				for name, promo := range map[string]string{"bxgy": bxgy(t, 100), "spin": spin(t)} {
					exec(`UPDATE promotions SET code_only=true WHERE id=$1`, promo)
					code := fmt.Sprintf("SM-%s-%d", name, i)
					exec(`INSERT INTO discount_codes(code,promotion_id,type,value,combinable) VALUES($1,$2,'fixed',1,true)`, code, promo)
					items := []map[string]any{line(plain, size, 50000, 1)}
					if name == "spin" {
						items = twoBundles()
					}
					p := sale(append(items, giftLine(gift, size, 0, 1, promo))...)
					p["discountCodes"] = []string{code}
					route.sell(t, p)
					if got := grants(gifted(t, p, "-")); got != "1/0.00" {
						t.Errorf("%s: grants = %s", name, got)
					}
				}
			})
		}
	})

	t.Run("gift_without_a_matching_reason", func(t *testing.T) {
		pct := newPromo(t, write.Promotion{Type: "percentage", Value: 10})
		for _, route := range routes {
			for _, c := range []struct{ name, promo, mark, stamp string }{
				{"percentage promo", pct, "gift_promo_mismatch", pct},
				{"no id", "", "gift_no_reason", "-"},
				{"unknown promo", "00000000-0000-4000-9900-0000000000ff", "gift_promo_inactive", "00000000-0000-4000-9900-0000000000ff"},
				{"id that is no uuid", "bukan-id", "gift_promo_inactive", "-"},
			} {
				// A made-up price on such a line is marked too: it never ends without a mark.
				for _, price := range []float64{0, 12345} {
					p := sale(line(plain, size, 50000, 1), giftLine(gift, size, price, 1, c.promo))
					before := stock(gift, size)
					route.sell(t, p)
					t.Log(c.name, route.name, price)
					id := gifted(t, p, c.mark)
					if got := stamps(id) + " " + grants(id); got != c.stamp+" 0/0" {
						t.Errorf("%s: stamp and grants = %s", c.name, got)
					}
					if got := before - stock(gift, size); got != 1 {
						t.Errorf("%s: stock moved %d", c.name, got)
					}
				}
			}
			// The id of an honoured promotion may come in capital letters.
			promo := bxgy(t, 100)
			p := sale(line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, strings.ToUpper(promo)))
			route.sell(t, p)
			id := gifted(t, p, "-")
			if got := stamps(id) + " " + grants(id); got != promo+" 1/0.00" {
				t.Errorf("capital id: %s", got)
			}
		}
		// One reason per kind, each once, in line order.
		p := sale(line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, ""), giftLine(gift, size, 0, 1, "bukan-id"), giftLine(gift, size, 0, 1, ""))
		synced(t, p)
		gifted(t, p, "gift_no_reason,gift_promo_inactive")
	})

	// stored is everything a correction has to keep: marks and total, lines, grants per product,
	// stamps, refund groups, which lines are gifts and how many units were free, and the discount reason.
	stored := func(id string) string {
		return strings.Join([]string{marks(id), lines(id), markedLines(id),
			str(`SELECT COALESCE(string_agg(product_id::text||' '||variant_size||' '||reward_price::text, ',' ORDER BY product_id, variant_size, reward_price),'-') FROM promo_reward_grants WHERE order_id=$1`, id),
			str(`SELECT string_agg(COALESCE(reward_promotion_id::text,'-')||' '||COALESCE(refund_group,'-')||' '||COALESCE(sold_as_gift::text,'-')||' '||COALESCE(free_quantity::text,'-'), ',' ORDER BY line_no) FROM order_items WHERE order_id=$1`, id),
			str(`SELECT COALESCE(discount_warning_reason,'-') FROM orders WHERE id=$1`, id)}, " | ")
	}
	// soldInShift sends a sale into a fresh open shift, so that the Backoffice can correct it.
	soldInShift := func(t *testing.T, sell func(*testing.T, map[string]any), items ...map[string]any) string {
		t.Helper()
		p := sale(items...)
		p["shiftId"] = openShift("open")
		sell(t, p)
		return orderID(p)
	}
	// corrected runs "Batalkan & perbaiki" twice: the second time on the replacement. Neither may
	// change what is stored, or the stock.
	corrected := func(t *testing.T, id string) {
		t.Helper()
		all := func() string {
			return str(`SELECT string_agg(stock::text, ',' ORDER BY product_id, variant_size) FROM outlet_variant_stock WHERE outlet_id=$1`, outlet)
		}
		before, stockBefore := stored(id), all()
		for n, orig := 1, id; n <= 2; n++ {
			orig = voidSale(t, orig, "replace")
			if got := stored(orig); got != before {
				t.Errorf("correction %d:\n got %s\nwant %s", n, got, before)
			}
			if got := all(); got != stockBefore {
				t.Errorf("correction %d: stock = %s, was %s", n, got, stockBefore)
			}
		}
	}

	t.Run("loyalty_gift", func(t *testing.T) {
		defer exec(`UPDATE loyalty_settings SET enabled=false, points_per_thousand=0, redemption_rate=0 WHERE id=1`)
		defer exec(`UPDATE loyalty_conditions SET is_active=false`)
		on := func() {
			exec(`UPDATE loyalty_settings SET enabled=true, points_per_thousand=1, redemption_rate=100 WHERE id=1`)
		}
		cond := str(`INSERT INTO loyalty_conditions(name,type,trigger,reward_type,reward_product_ids,minimum_spend)
			VALUES('SM reward','always_on','spending_threshold','product_reward',jsonb_build_array($1::text),1) RETURNING id::text`, gift)
		customer := func() string {
			id := newID()
			exec(`INSERT INTO customers(id,name,phone) VALUES($1,'SM buyer',$2)`, id, "+62"+id[len(id)-11:])
			return id
		}
		loyal := func(pid string, qty int, condition string) map[string]any {
			l := giftLine(pid, size, 0, qty, "")
			l["rewardConditionId"] = condition
			return l
		}
		applications := func(id string) string {
			return str(`SELECT count(*)::text FROM loyalty_condition_applications WHERE order_id=$1 AND reward_type='product_reward'`, id)
		}
		for _, route := range routes {
			for _, c := range []struct {
				name, mark, applied string
				off, noCustomer     bool
				gifts               []map[string]any
			}{
				{name: "earned", mark: "-", applied: "1", gifts: []map[string]any{loyal(gift, 1, cond)}},
				{name: "unknown condition", mark: "gift_loyalty_unproven", applied: "0", gifts: []map[string]any{loyal(gift, 1, newID())}},
				{name: "condition that is no uuid", mark: "gift_loyalty_unproven", applied: "0", gifts: []map[string]any{loyal(gift, 1, "x")}},
				{name: "wrong product", mark: "gift_loyalty_unproven", applied: "0", gifts: []map[string]any{loyal(twice, 1, cond)}},
				{name: "quantity two", mark: "gift_loyalty_unproven", applied: "0", gifts: []map[string]any{loyal(gift, 2, cond)}},
				{name: "same condition twice", mark: "gift_loyalty_unproven", applied: "1", gifts: []map[string]any{loyal(gift, 1, cond), loyal(gift, 1, cond)}},
				{name: "loyalty off", mark: "gift_loyalty_unproven", applied: "0", off: true, gifts: []map[string]any{loyal(gift, 1, cond)}},
				{name: "no customer", mark: "gift_loyalty_unproven", applied: "0", noCustomer: true, gifts: []map[string]any{loyal(gift, 1, cond)}},
			} {
				t.Run(c.name+" "+route.name, func(t *testing.T) {
					on()
					if c.off {
						exec(`UPDATE loyalty_settings SET enabled=false WHERE id=1`)
					}
					p := sale(append([]map[string]any{line(plain, size, 50000, 1)}, c.gifts...)...)
					if !c.noCustomer {
						p["customerId"] = customer()
					}
					route.sell(t, p)
					if got := applications(gifted(t, p, c.mark)); got != c.applied {
						t.Errorf("audit rows = %s, want %s", got, c.applied)
					}
				})
			}
			t.Run("earned but sold at a price "+route.name, func(t *testing.T) {
				on()
				paid := loyal(gift, 1, cond)
				paid["price"], paid["subtotal"] = 5000.0, 5000.0
				p := sale(line(plain, size, 50000, 1), paid)
				p["customerId"], p["shiftId"] = customer(), openShift("open")
				route.sell(t, p)
				id := gifted(t, p, "gift_price_differs")
				if got := applications(id); got != "1" {
					t.Errorf("audit rows = %s", got)
				}
				corrected(t, id)
			})
			// The loyalty bottle is the same as the bundle's, and stays out of its refund group.
			t.Run("earned next to a bundle of the same bottle "+route.name, func(t *testing.T) {
				on()
				duoCond := str(`INSERT INTO loyalty_conditions(name,type,trigger,reward_type,reward_product_ids,minimum_spend)
					VALUES('SM duo reward','always_on','spending_threshold','product_reward',jsonb_build_array($1::text),1) RETURNING id::text`, duo)
				defer exec(`UPDATE loyalty_conditions SET is_active=false WHERE id=$1`, duoCond)
				bundle := bundlePromo(t, duo, 2, 150000)
				items := append(grouped("bundle", bundle, line(duo, size, 100000, 1), giftLine(duo, size, 50000, 1, bundle)),
					loyal(duo, 1, duoCond))
				p := sale(items...)
				p["customerId"], p["shiftId"] = customer(), openShift("open")
				route.sell(t, p)
				id := gifted(t, p, "-")
				if got := grants(id); got != "1/50000.00" {
					t.Errorf("grants = %s", got)
				}
				corrected(t, id)
			})
			// A gift that a correction copies is no bought product for a loyalty rule either, whatever
			// it names and whatever happened to its promotion since.
			t.Run("correction earns no points for a copied gift "+route.name, func(t *testing.T) {
				on()
				fivefold := str(`INSERT INTO loyalty_conditions(name,type,trigger,reward_type,reward_value,applicable_product_ids)
					VALUES('SM fivefold','always_on','product_purchase','multiply_points',5,jsonb_build_array($1::text)) RETURNING id::text`, gift)
				defer exec(`UPDATE loyalty_conditions SET is_active=false WHERE id=$1`, fivefold)
				promo, older := bxgy(t, 100), bxgy(t, 100)
				offFirst, stays := bxgy(t, 100), bxgy(t, 100)
				exec(`UPDATE promotions SET combinable=true WHERE id IN ($1,$2)`, offFirst, stays)
				points := func(id string) string { return str(`SELECT points_earned::text FROM orders WHERE id=$1`, id) }
				for _, c := range []struct {
					name  string
					gift  map[string]any
					since func(id string)
					more  []map[string]any
				}{
					{"earned", loyal(gift, 1, cond), nil, nil},
					{"without a reason", loyal(gift, 1, ""), nil, nil},
					{"with an id that is no uuid", giftLine(gift, size, 0, 1, "bukan-id"), nil, nil},
					{"of a promotion switched off since", giftLine(gift, size, 0, 1, promo),
						func(string) { exec(`UPDATE promotions SET is_active=false WHERE id=$1`, promo) }, nil},
					{"of a sale from before the marks", loyal(gift, 1, ""), func(id string) {
						exec(`UPDATE orders SET gift_warning_reason=NULL WHERE id=$1`, id)
						exec(`UPDATE order_items SET sold_as_gift=NULL WHERE order_id=$1`, id)
					}, nil},
					{"of an older sale with a grant whose promotion changed since", giftLine(gift, size, 0, 1, older), func(id string) {
						exec(`UPDATE order_items SET reward_promotion_id=NULL, sold_as_gift=NULL WHERE order_id=$1`, id)
						exec(`UPDATE promotions SET bxgy_config = jsonb_set(bxgy_config,'{buyQuantity}','2') WHERE id=$1`, older)
					}, nil},
					{"next to a gift of another promotion, its own switched off since", giftLine(gift, size, 0, 1, offFirst),
						func(string) { exec(`UPDATE promotions SET is_active=false WHERE id=$1`, offFirst) },
						[]map[string]any{giftLine(gift, size, 0, 1, stays)}},
				} {
					p := sale(append([]map[string]any{line(plain, size, 50000, 1), c.gift}, c.more...)...)
					p["customerId"], p["shiftId"] = customer(), openShift("open")
					route.sell(t, p)
					id := orderID(p)
					if got := points(id); got != "50" {
						t.Fatalf("%s: points = %s", c.name, got)
					}
					if c.since != nil {
						c.since(id)
					}
					for n := 1; n <= 2; n++ {
						id = voidSale(t, id, "replace")
						if got := points(id); got != "50" {
							t.Errorf("%s: correction %d: points = %s", c.name, n, got)
						}
					}
				}
			})
			t.Run("customer deleted "+route.name, func(t *testing.T) {
				on()
				gone := customer()
				exec(`UPDATE customers SET deleted_at=now() WHERE id=$1`, gone)
				p := sale(line(plain, size, 50000, 1), loyal(gift, 1, cond))
				p["customerId"] = gone
				route.sell(t, p)
				id := gifted(t, p, "gift_customer_gone")
				if got := str(`SELECT COALESCE(customer_id::text,'-') FROM orders WHERE id=$1`, id) + " " + applications(id); got != "- 0" {
					t.Errorf("customer and audit rows = %s", got)
				}
			})
		}
	})

	// The tablet keeps the sets it applied when more bottles go into the cart, so fewer sets than the
	// bottles would fill are no reason for a mark.
	t.Run("bundle_with_bottles_added_later", func(t *testing.T) {
		var ids []string
		for i, price := range []int{100000, 120000, 150000, 160000, 90000, 95000} {
			pid := newID()
			exec(`INSERT INTO products(id,name) VALUES($1,$2)`, pid, "SM added "+pid)
			exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
			      VALUES($1,$2,$3,0,$4,$4,'OTHER')`, pid, size, price, fmt.Sprintf("sm-added-%d", i))
			exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,$3,100)`, outlet, pid, size)
			ids = append(ids, pid)
		}
		promo := newPromo(t, write.Promotion{Type: "bundle", BundleConfig: &write.BundleConfigInput{BundlePrice: 200000,
			Slots: []write.BundleSlotInput{{ProductKeys: ids, Quantity: 2}}}})
		// The set of 100 and 120, then 150 and 160.
		dearer := func(share float64) []map[string]any {
			return append(grouped("bundle", promo, line(ids[1], size, 120000, 1), giftLine(ids[0], size, share, 1, promo)),
				line(ids[2], size, 150000, 1), line(ids[3], size, 160000, 1))
		}
		// The set of 120 and 150, then 90 and 95.
		cheaper := func() []map[string]any {
			return append(grouped("bundle", promo, line(ids[2], size, 150000, 1), giftLine(ids[1], size, 50000, 1, promo)),
				line(ids[4], size, 90000, 1), line(ids[5], size, 95000, 1))
		}
		for _, c := range []struct {
			name, total, grant string
			items              func() []map[string]any
		}{
			{"dearer bottles", "510000.00", "1/80000.00", func() []map[string]any { return dearer(80000) }},
			{"cheaper bottles", "385000.00", "1/50000.00", cheaper},
		} {
			for _, route := range routes {
				t.Run(c.name+" "+route.name, func(t *testing.T) {
					p := sale(c.items()...)
					p["shiftId"] = openShift("open")
					route.sell(t, p)
					id := gifted(t, p, "-")
					if got := grants(id); got != c.grant {
						t.Errorf("grants = %s, want %s", got, c.grant)
					}
					corrected(t, id)
				})
			}
			t.Run(c.name+" corrected by a tablet", func(t *testing.T) {
				tabletCorrected(t, c.items, "-|-|"+c.total+" "+c.grant)
			})
		}
		// A price that no number of sets gives is still marked.
		for _, share := range []float64{39999, 80001} {
			for _, route := range routes {
				p := sale(dearer(share)...)
				route.sell(t, p)
				if got, want := grants(gifted(t, p, "gift_price_differs")), fmt.Sprintf("1/%.2f", share); got != want {
					t.Errorf("%s %.0f: grants = %s, want %s", route.name, share, got, want)
				}
			}
		}
	})

	// A correction keeps every gift a gift, also next to a gift the server did confirm.
	t.Run("correction_one_gift_too_many", func(t *testing.T) {
		promo := newPromo(t, write.Promotion{Type: "buy_x_get_y", BXGYConfig: &write.BXGYConfigInput{BuyQuantity: 1, GetQuantity: 2,
			BuyProductIDs: []string{plain}, GetProductIDs: []string{gift, priced}, GetDiscountKind: "percentage", GetDiscountValue: 100}})
		items := grouped("bxgy", promo, line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, promo), giftLine(priced, small, 0, 1, promo))
		exec(`UPDATE promotions SET bxgy_config = jsonb_set(bxgy_config,'{getQuantity}','1') WHERE id=$1`, promo)
		id := soldInShift(t, synced, items...)
		if got := marks(id) + " " + grants(id); got != "-|gift_promo_mismatch|50000.00 1/0.00" {
			t.Fatalf("original = %s", got)
		}
		corrected(t, id)
	})

	// The line that had the grant is judged first: another cannot take its place in the quota.
	t.Run("correction_keeps_the_grant_on_its_line", func(t *testing.T) {
		promo := newPromo(t, write.Promotion{Type: "buy_x_get_y", BXGYConfig: &write.BXGYConfigInput{BuyQuantity: 1, GetQuantity: 1,
			BuyProductIDs: []string{plain}, GetProductIDs: []string{gift, duo}, GetDiscountKind: "percentage", GetDiscountValue: 100}})
		items := grouped("bxgy", promo, line(plain, size, 50000, 1), giftLine(duo, size, 0, 1, promo), giftLine(gift, size, 0, 1, promo))
		exec(`UPDATE products SET is_active=false WHERE id=$1`, duo)
		id := soldInShift(t, synced, items...)
		exec(`UPDATE products SET is_active=true WHERE id=$1`, duo)
		if got := marks(id) + " " + grants(id); got != "-|gift_promo_mismatch|50000.00 1/0.00" {
			t.Fatalf("original = %s", got)
		}
		corrected(t, id)
	})

	// One promotion can give gifts at two prices: each grant goes back to the line that had it.
	t.Run("correction_of_gifts_at_two_prices", func(t *testing.T) {
		for _, c := range []struct {
			name, want      string
			bottles, gifted int
		}{
			{"two confirmed and one too many", "-|gift_promo_mismatch|140000.00 2/40000.00", 2, 2},
			{"one confirmed and one too many", "-|gift_promo_mismatch|70000.00 1/20000.00", 1, 1},
		} {
			t.Run(c.name, func(t *testing.T) {
				half := bxgy(t, 50)
				id := soldInShift(t, synced, grouped("bxgy", half, line(plain, size, 50000, c.bottles),
					giftLine(gift, size, 20000, c.gifted, half), giftLine(gift, size, 0, 1, half))...)
				if got := marks(id) + " " + grants(id); got != c.want {
					t.Fatalf("original = %s", got)
				}
				corrected(t, id)
			})
		}
	})

	// A copied gift that names no promotion is no paid bottle: it earns nothing again.
	t.Run("correction_next_to_a_gift_without_a_reason", func(t *testing.T) {
		promo := bxgy(t, 100)
		id := soldInShift(t, synced, line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, promo),
			giftLine(gift, size, 0, 1, promo), giftLine(plain, size, 0, 1, ""))
		if got := marks(id) + " " + grants(id); got != "-|gift_promo_mismatch,gift_no_reason|50000.00 1/0.00" {
			t.Fatalf("original = %s", got)
		}
		corrected(t, id)

		// The promotion asks for two bottles since: the one paid bottle no longer reaches it, and the
		// correction says that it could not repeat the promotion.
		again := soldInShift(t, synced, line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, promo),
			giftLine(plain, size, 0, 1, ""))
		exec(`UPDATE promotions SET bxgy_config = jsonb_set(bxgy_config,'{buyQuantity}','2') WHERE id=$1`, promo)
		repl := voidSale(t, again, "replace")
		if got := str(`SELECT discount_warning_reason FROM orders WHERE id=$1`, repl); got != "promo_not_reproduced" {
			t.Errorf("discount reason = %s", got)
		}
	})

	// Nor does it fill a slot of a bundle: a correction confirms no gift the sale did not.
	t.Run("correction_of_a_bundle_next_to_a_gift_without_a_reason", func(t *testing.T) {
		promo := newPromo(t, write.Promotion{Type: "bundle", BundleConfig: &write.BundleConfigInput{BundlePrice: 50000,
			Slots: []write.BundleSlotInput{{ProductKeys: []string{plain}, Quantity: 1}, {ProductKeys: []string{gift}, Quantity: 1}}}})
		id := soldInShift(t, synced, giftLine(gift, size, 0, 1, promo), giftLine(plain, size, 0, 1, ""))
		if got := marks(id) + " " + grants(id); got != "-|gift_promo_mismatch,gift_no_reason|0.00 0/0" {
			t.Fatalf("original = %s", got)
		}
		corrected(t, id)
	})

	// A normal line at Rp0 was a paid bottle in the sale, and stays one in a correction.
	t.Run("correction_of_a_gift_earned_by_a_line_at_rp0", func(t *testing.T) {
		id := soldInShift(t, synced, line(plain, size, 0, 1), giftLine(gift, size, 0, 1, bxgy(t, 100)))
		if got := marks(id) + " " + grants(id); got != "list_price_differs|-|0.00 1/0.00" {
			t.Fatalf("original = %s", got)
		}
		corrected(t, id)
	})

	// A line honestly sold at a list price of Rp0 is still a paid bottle after the price rose: it
	// earns the gift again in every correction, also next to a gift without a reason.
	t.Run("correction_after_a_list_price_of_rp0_rose", func(t *testing.T) {
		defer exec(`UPDATE product_variants SET price=50000 WHERE product_id=$1`, plain)
		promo := bxgy(t, 100)
		for _, c := range []struct {
			want string
			more []map[string]any
		}{
			{"-|-|0.00 1/0.00", nil},
			{"-|gift_no_reason|0.00 1/0.00", []map[string]any{giftLine(duo, size, 0, 1, "")}},
		} {
			exec(`UPDATE product_variants SET price=0 WHERE product_id=$1`, plain)
			id := soldInShift(t, synced, append(grouped("bxgy", promo, line(plain, size, 0, 1), giftLine(gift, size, 0, 1, promo)), c.more...)...)
			if got := marks(id) + " " + grants(id); got != c.want {
				t.Fatalf("original = %s", got)
			}
			exec(`UPDATE product_variants SET price=50000 WHERE product_id=$1`, plain)
			corrected(t, id)
		}
	})

	// A promotion that became a bundle since: the gift with the grant keeps it, and the other one
	// does not count against it.
	t.Run("correction_after_a_promotion_became_a_bundle", func(t *testing.T) {
		promo := bxgy(t, 100)
		id := soldInShift(t, synced, grouped("bxgy", promo, line(plain, size, 50000, 1),
			giftLine(gift, size, 0, 1, promo), giftLine(gift, size, 0, 1, promo))...)
		bundle := newPromo(t, write.Promotion{Type: "bundle", BundleConfig: &write.BundleConfigInput{BundlePrice: 50000,
			Slots: []write.BundleSlotInput{{ProductKeys: []string{plain}, Quantity: 1}, {ProductKeys: []string{gift}, Quantity: 1}}}})
		exec(`UPDATE promotions p SET type=b.type, bundle_config=b.bundle_config, bxgy_config=NULL
		        FROM promotions b WHERE p.id=$1 AND b.id=$2`, promo, bundle)
		want := "-|gift_promo_mismatch|50000.00 1/0.00"
		if got := marks(id) + " " + grants(id); got != want {
			t.Fatalf("original = %s", got)
		}
		for n := 1; n <= 2; n++ {
			id = voidSale(t, id, "replace")
			if got := marks(id) + " " + grants(id); got != want {
				t.Errorf("correction %d = %s, want %s", n, got, want)
			}
		}
	})

	// A gift that could not be confirmed is no paid unit of another promotion of the sale.
	t.Run("correction_of_a_bundle_next_to_an_unproven_gift", func(t *testing.T) {
		bundle := bundlePromo(t, duo, 2, 150000)
		off := newPromo(t, write.Promotion{Type: "buy_x_get_y", BXGYConfig: &write.BXGYConfigInput{BuyQuantity: 1, GetQuantity: 1,
			BuyProductIDs: []string{plain}, GetProductIDs: []string{duo}, GetDiscountKind: "percentage", GetDiscountValue: 100}})
		items := append(grouped("bundle", bundle, line(duo, size, 100000, 1), giftLine(duo, size, 50000, 1, bundle)),
			grouped("bxgy", off, line(plain, size, 50000, 2), giftLine(duo, size, 0, 2, off))...)
		exec(`UPDATE promotions SET is_active=false WHERE id=$1`, off)
		id := soldInShift(t, synced, items...)
		if got := marks(id) + " " + grants(id); got != "-|gift_promo_inactive|250000.00 1/50000.00" {
			t.Fatalf("original = %s", got)
		}
		corrected(t, id)
	})

	// Promotions that share a paid line are stored under one refund group; a correction still finds
	// the gift of each.
	t.Run("correction_of_two_promotions_on_one_bottle", func(t *testing.T) {
		for _, secondOff := range []bool{false, true} {
			t.Run(fmt.Sprintf("second switched off %v", secondOff), func(t *testing.T) {
				gives := func(pid string) string {
					return newPromo(t, write.Promotion{Type: "buy_x_get_y", BXGYConfig: &write.BXGYConfigInput{BuyQuantity: 1, GetQuantity: 1,
						BuyProductIDs: []string{plain}, GetProductIDs: []string{pid}, GetDiscountKind: "percentage", GetDiscountValue: 100}})
				}
				first, second := gives(gift), gives(duo)
				exec(`UPDATE promotions SET combinable=true WHERE id IN ($1,$2)`, first, second)
				items := []map[string]any{line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, first), giftLine(duo, size, 0, 1, second)}
				wantStart := "-|-|50000.00 2/0.00"
				if secondOff {
					// The tablet sent everything under the second promotion's key.
					exec(`UPDATE promotions SET is_active=false WHERE id=$1`, second)
					items = grouped("bxgy", second, items...)
					wantStart = "-|gift_promo_inactive|50000.00 1/0.00"
				}
				id := soldInShift(t, synced, items...)
				if got := marks(id) + " " + grants(id); got != wantStart {
					t.Fatalf("original = %s", got)
				}
				corrected(t, id)
			})
		}
	})

	// A spin prize without its bundles stays a prize.
	t.Run("correction_of_an_unearned_spin_prize", func(t *testing.T) {
		promo := spin(t)
		for _, route := range routes {
			t.Run(route.name, func(t *testing.T) {
				id := soldInShift(t, route.sell, grouped("spin", promo, line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, promo))...)
				if got := marks(id) + " " + grants(id) + " " + stamps(id); got != "-|gift_promo_mismatch|50000.00 1/0.00 "+promo {
					t.Fatalf("original = %s", got)
				}
				corrected(t, id)
			})
		}
	})

	// A spin wheel discounts nothing, so its prize line alone names it: a correction after the wheel
	// was switched off adds no discount reason.
	t.Run("correction_of_a_prize_of_a_wheel_switched_off", func(t *testing.T) {
		promo := spin(t)
		exec(`UPDATE promotions SET is_active=false WHERE id=$1`, promo)
		id := soldInShift(t, synced, line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, promo))
		if got := marks(id) + " " + grants(id); got != "-|gift_promo_inactive|50000.00 1/0.00" {
			t.Fatalf("original = %s", got)
		}
		corrected(t, id)
	})

	// Nothing on a copied line says that it was a loyalty gift or a gift without a reason, so a
	// correction carries those marks over.
	t.Run("correction_keeps_the_marks_of_copied_lines", func(t *testing.T) {
		loyal := giftLine(gift, size, 0, 1, "")
		loyal["rewardConditionId"] = newID()
		gone := newID()
		exec(`INSERT INTO customers(id,name,phone,deleted_at) VALUES($1,'SM gone buyer',$2,now())`, gone, "+62"+gone[len(gone)-11:])
		for _, c := range []struct {
			name, customer, mark string
			gift                 map[string]any
		}{
			{"loyalty", "", "gift_loyalty_unproven", loyal},
			{"no reason", "", "gift_no_reason", giftLine(gift, size, 12345, 1, "")},
			{"customer gone", gone, "gift_customer_gone", loyal},
		} {
			t.Run(c.name, func(t *testing.T) {
				p := sale(line(plain, size, 50000, 1), c.gift)
				if c.customer != "" {
					p["customerId"] = c.customer
				}
				p["shiftId"] = openShift("open")
				synced(t, p)
				corrected(t, gifted(t, p, c.mark))
			})
		}
	})

	// Each line carries its own mark, and a marked gift the list price it had.
	t.Run("mark_of_each_line", func(t *testing.T) {
		for _, route := range routes {
			p := sale(line(plain, size, 50000, 1), line(plain, size, 45000, 1), line(plain, size, 50000, 1))
			route.sell(t, p)
			wantLineMarks(t, orderID(p), "-/- list_price_differs/- -/-")
			p = sale(line(plain, "9ml", 1000, 1), line(plain, size, 50000, 1))
			route.sell(t, p)
			wantLineMarks(t, orderID(p), "not_in_price_list/- -/-")
		}

		// Two gifts, one proven: only the other is marked. Another customer rewrites what was said
		// about the old one, on the line too.
		promo := bxgy(t, 100)
		gone, buyer := newID(), newID()
		exec(`INSERT INTO customers(id,name,phone,deleted_at) VALUES($1,'SM gone line',$2,now())`, gone, "+62"+gone[len(gone)-11:])
		exec(`INSERT INTO customers(id,name,phone) VALUES($1,'SM next buyer',$2)`, buyer, "+62"+buyer[len(buyer)-11:])
		for _, c := range []struct{ name, customer, mark, after string }{
			{"no reason", "", "gift_no_reason", "gift_no_reason"},
			{"customer gone", gone, "gift_customer_gone", "gift_loyalty_unproven"},
		} {
			t.Run(c.name, func(t *testing.T) {
				other := giftLine(gift, size, 0, 1, "")
				if c.customer != "" {
					other["rewardConditionId"] = newID()
				}
				p := sale(line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, promo), other)
				if c.customer != "" {
					p["customerId"] = c.customer
				}
				p["shiftId"] = openShift("open")
				synced(t, p)
				id := gifted(t, p, c.mark)
				wantLineMarks(t, id, "-/- -/- "+c.mark+"/40000.00")
				corrected(t, id)
				last := str(`SELECT (WITH RECURSIVE r AS (SELECT id FROM orders WHERE id=$1
					UNION ALL SELECT o.id FROM orders o JOIN r ON o.replaces_order_id=r.id)
					SELECT id::text FROM orders WHERE id IN (SELECT id FROM r) AND status='completed')`, id)
				if code, _, raw := call("/orders/"+last+"/void", "", map[string]any{"reasonCode": "salah_barang", "mode": "replace",
					"clientVoidUuid": newID(), "replacement": map[string]any{"customerId": buyer}}); code != http.StatusOK {
					t.Fatalf("void with a customer: %d %s", code, raw)
				}
				repl := str(`SELECT (SELECT id::text FROM orders WHERE replaces_order_id=$1)`, last)
				wantLineMarks(t, repl, "-/- -/- "+c.after+"/40000.00")
			})
		}

		// A gift that is not in the price list has no value, and gets no price mark.
		p := sale(line(plain, size, 50000, 1), giftLine(plain, "9ml", 0, 1, ""))
		synced(t, p)
		id := gifted(t, p, "gift_no_reason")
		wantLineMarks(t, id, "-/- gift_no_reason/-")
		if got := marks(id); got != "-|gift_no_reason|50000.00" {
			t.Errorf("unlisted gift: marks = %s", got)
		}
	})

	// A copied gift is not judged again: its mark comes with the line, and a value that was not
	// recorded is read in the correction.
	t.Run("value_of_a_copied_gift", func(t *testing.T) {
		loyal := giftLine(gift, size, 0, 1, "")
		loyal["rewardConditionId"] = newID()
		for _, c := range []struct {
			name, mark, since, want string
			gift                    map[string]any
		}{
			{"loyalty", "gift_loyalty_unproven", `UPDATE order_items SET gift_list_price=NULL WHERE order_id=$1`,
				"-/- gift_loyalty_unproven/40000.00", loyal},
			{"no reason", "gift_no_reason", `UPDATE order_items SET gift_list_price=NULL WHERE order_id=$1`,
				"-/- gift_no_reason/40000.00", giftLine(gift, size, 0, 1, "")},
			// A sale from before the line marks does not say which line was marked.
			{"sale without line marks", "gift_no_reason", `UPDATE order_items SET mark_reason=NULL, gift_list_price=NULL WHERE order_id=$1`,
				"-/- -/-", giftLine(gift, size, 0, 1, "")},
		} {
			t.Run(c.name, func(t *testing.T) {
				p := sale(line(plain, size, 50000, 1), c.gift)
				p["shiftId"] = openShift("open")
				synced(t, p)
				id := gifted(t, p, c.mark)
				exec(c.since, id)
				repl := voidSale(t, id, "replace")
				wantLineMarks(t, repl, c.want)
				if got := marks(repl); got != "-|"+c.mark+"|50000.00" {
					t.Errorf("marks = %s", got)
				}
			})
		}
	})

	// A correction keeps what its lines recorded when they were sold, and its price mark, also when
	// it reads the value of a gift.
	t.Run("correction_keeps_what_a_line_recorded", func(t *testing.T) {
		setGiftPrice := func(price int) {
			exec(`UPDATE product_variants SET price=$1 WHERE product_id=$2 AND size=$3`, price, gift, size)
		}
		for _, c := range []struct {
			name  string
			since func(original string)
		}{
			{"value not recorded", func(original string) {
				exec(`UPDATE order_items SET gift_list_price=NULL WHERE order_id=$1`, original)
			}},
			{"gift price rose", func(string) { setGiftPrice(70000) }},
		} {
			t.Run(c.name, func(t *testing.T) {
				defer setGiftPrice(40000)
				p := sale(line(plain, size, 45000, 1), giftLine(gift, size, 0, 1, ""))
				p["shiftId"] = openShift("open")
				synced(t, p)
				id := orderID(p)
				exec(`UPDATE order_items SET old_price_until='2026-01-02T03:04:05Z' WHERE order_id=$1 AND list_price IS NOT NULL`, id)
				c.since(id)
				repl := voidSale(t, id, "replace")
				if got, want := marks(repl), "list_price_differs|gift_no_reason|45000.00"; got != want {
					t.Errorf("marks = %s, want %s", got, want)
				}
				if got, want := lines(repl), "45000.00/1/45000.00/50000.00 0.00/1/0.00/-"; got != want {
					t.Errorf("lines = %s, want %s", got, want)
				}
				wantLineMarks(t, repl, "list_price_differs/- gift_no_reason/40000.00")
				if got := str(`SELECT string_agg(COALESCE((old_price_until = '2026-01-02T03:04:05Z')::text,'-'), ' ' ORDER BY line_no)
				                 FROM order_items WHERE order_id=$1`, repl); got != "true -" {
					t.Errorf("old price until = %s, want it kept on the first line", got)
				}
			})
		}
	})

	// A correction copies the lines, so what the sale's discount and customer were marked for is still true.
	t.Run("correction_keeps_the_discount_and_customer_marks", func(t *testing.T) {
		reasons := func(id string) string {
			return str(`SELECT concat_ws('|', discount_warning::text, COALESCE(discount_warning_reason,'-'), COALESCE(customer_warning_reason,'-')) FROM orders WHERE id=$1`, id)
		}
		twiceKeeps := func(t *testing.T, id, want string) {
			t.Helper()
			for n := 1; n <= 2; n++ {
				id = voidSale(t, id, "replace")
				if got := reasons(id); got != want {
					t.Errorf("correction %d = %s, want %s", n, got, want)
				}
			}
		}
		sold := func(t *testing.T, change func(map[string]any)) string {
			t.Helper()
			p := sale(line(plain, size, 50000, 1))
			p["shiftId"] = openShift("open")
			change(p)
			synced(t, p)
			return orderID(p)
		}

		// A promotion that was off when the sale arrived is on again at the correction.
		promo := newPromo(t, write.Promotion{Type: "percentage", Value: 10})
		exec(`UPDATE promotions SET is_active=false WHERE id=$1`, promo)
		id := sold(t, func(p map[string]any) { p["promotionIds"] = []string{promo} })
		if got := reasons(id); got != "true|not_found|-" {
			t.Fatalf("original = %s", got)
		}
		exec(`UPDATE promotions SET is_active=true WHERE id=$1`, promo)
		twiceKeeps(t, id, "true|not_found|-")

		// The note on points belongs to one correction: it is left behind, whole.
		id = sold(t, func(map[string]any) {})
		exec(`UPDATE orders SET discount_warning=true,
		      discount_warning_reason='clock_skew,points_shortfall (diminta 50, dipakai 0),promo_not_reproduced' WHERE id=$1`, id)
		twiceKeeps(t, id, "true|clock_skew,promo_not_reproduced|-")

		// A sale without marks stays without them.
		twiceKeeps(t, sold(t, func(map[string]any) {}), "false|-|-")

		gone := newID()
		exec(`INSERT INTO customers(id,name,phone,deleted_at) VALUES($1,'SM gone too',$2,now())`, gone, "+62"+gone[len(gone)-11:])
		deleted := func(p map[string]any) { p["customerId"] = gone }
		id = sold(t, deleted)
		if got := reasons(id); got != "false|-|customer_deleted" {
			t.Fatalf("original = %s", got)
		}
		twiceKeeps(t, id, "false|-|customer_deleted")

		// Another customer on the correction: today's check decides what is said about the customer.
		buyer := newID()
		exec(`INSERT INTO customers(id,name,phone) VALUES($1,'SM buyer',$2)`, buyer, "+62"+buyer[len(buyer)-11:])
		id = sold(t, deleted)
		exec(`UPDATE orders SET discount_warning=true,
		      discount_warning_reason='requires_customer,wrong_customer,per_customer_cap_reached,expired',
		      gift_warning_reason='gift_no_reason', price_warning_reason='not_in_price_list' WHERE id=$1`, id)
		// The marks about the lines do not depend on the customer.
		lineMarks := func(id string) {
			t.Helper()
			if got := marks(id); got != "not_in_price_list|gift_no_reason|50000.00" {
				t.Errorf("changed customer: price and gift marks = %s", got)
			}
		}
		if code, _, raw := call("/orders/"+id+"/void", "", map[string]any{"reasonCode": "salah_barang", "mode": "replace",
			"clientVoidUuid": newID(), "replacement": map[string]any{"customerId": buyer}}); code != http.StatusOK {
			t.Fatalf("void with a customer: %d %s", code, raw)
		}
		repl := str(`SELECT (SELECT id::text FROM orders WHERE replaces_order_id=$1)`, id)
		if got := reasons(repl); got != "true|expired|-" {
			t.Errorf("changed customer = %s", got)
		}
		lineMarks(repl)
		twiceKeeps(t, repl, "true|expired|-")
		lineMarks(str(`SELECT (WITH RECURSIVE c AS (SELECT id FROM orders WHERE id=$1
			UNION ALL SELECT o.id FROM orders o JOIN c ON o.replaces_order_id=c.id)
			SELECT id::text FROM orders WHERE id IN (SELECT id FROM c) AND status='completed')`, repl))
	})

	// A correction keeps the price of a gift the replaced sale had, without a new price mark. Every
	// other gift of a replacement is judged like in any sale.
	t.Run("gift_price_of_a_replacement", func(t *testing.T) {
		defer exec(`UPDATE product_variants SET price=40000 WHERE product_id=$1`, gift)
		setPrice := func(price int) { exec(`UPDATE product_variants SET price=$1 WHERE product_id=$2`, price, gift) }
		// later voids a sale for later and sends the replacement the way a tablet does.
		later := func(t *testing.T, original, shift string, items ...map[string]any) string {
			t.Helper()
			voidSale(t, original, "later")
			p := sale(items...)
			p["shiftId"], p["replacesOrderId"] = shift, original
			synced(t, p)
			return orderID(p)
		}
		sold := func(t *testing.T, items ...map[string]any) (string, string) {
			t.Helper()
			p := sale(items...)
			p["shiftId"] = openShift("open")
			synced(t, p)
			return orderID(p), p["shiftId"].(string)
		}
		giftMarks := func(id string) string {
			return str(`SELECT COALESCE(gift_warning_reason,'-') FROM orders WHERE id=$1`, id)
		}
		want := func(t *testing.T, name, id, mark string) {
			t.Helper()
			if got := giftMarks(id); got != mark {
				t.Errorf("%s: gift marks = %s, want %s", name, got, mark)
			}
		}

		// Sold cleanly, then the price list changed: the same gift is not marked.
		promo := bxgy(t, 50)
		items := []map[string]any{line(plain, size, 50000, 1), giftLine(gift, size, 20000, 1, promo)}
		setPrice(40000)
		original, shift := sold(t, items...)
		setPrice(44000)
		want(t, "same gift", later(t, original, shift, items...), "-")

		// Only as many units as the replaced sale had: the second one is judged.
		setPrice(40000)
		two := newPromo(t, write.Promotion{Type: "buy_x_get_y", BXGYConfig: &write.BXGYConfigInput{BuyQuantity: 1, GetQuantity: 1,
			BuyProductIDs: []string{plain}, GetProductIDs: []string{gift}, GetDiscountKind: "percentage", GetDiscountValue: 50}})
		one := giftLine(gift, size, 20000, 1, two)
		original, shift = sold(t, line(plain, size, 50000, 2), one, line(priced, small, 20000, 1))
		setPrice(44000)
		want(t, "one unit more", later(t, original, shift, line(plain, size, 50000, 2), one, one), "gift_price_differs")

		// A gift the replaced sale did not have, at a price the promotion does not give.
		setPrice(40000)
		original, shift = sold(t, line(plain, size, 50000, 1), line(priced, small, 25000, 1))
		want(t, "new gift", later(t, original, shift, line(plain, size, 50000, 1), giftLine(gift, size, 25000, 1, bxgy(t, 50))), "gift_price_differs")

		// A marked sale stays marked, corrected either way.
		original, shift = sold(t, line(plain, size, 50000, 1), giftLine(gift, size, 100, 1, promo))
		want(t, "marked, sold", original, "gift_price_differs")
		repl := voidSale(t, original, "replace")
		want(t, "marked, backoffice", repl, "gift_price_differs")
		want(t, "marked, later", later(t, repl, shift, line(plain, size, 50000, 1), giftLine(gift, size, 100, 1, promo)), "gift_price_differs")

		// The same for a bundle promotion, whose freed lines are compared as a sum.
		bundle := bundlePromo(t, duo, 2, 150000)
		original, _ = sold(t, line(duo, size, 100000, 1), giftLine(duo, size, 50000, 1, bundle))
		exec(`UPDATE promotions SET bundle_config = jsonb_set(bundle_config,'{bundlePrice}','140000') WHERE id=$1`, bundle)
		repl = voidSale(t, original, "replace")
		want(t, "bundle", repl, "-")
		if got := grants(repl); got != "1/50000.00" {
			t.Errorf("bundle grants = %s", got)
		}

		// A spin prize at a price the replaced sale did not have it at.
		wheel := spin(t)
		filler := line(priced, small, 25000, 1)
		original, shift = sold(t, append(twoBundles(), filler, giftLine(gift, size, 0, 1, wheel))...)
		want(t, "spin, sold", original, "-")
		want(t, "spin, priced prize", later(t, original, shift, append(twoBundles(), giftLine(gift, size, 25000, 1, wheel))...), "gift_price_differs")
		// A priced prize the replaced sale could not confirm, and so did not judge by its price, is
		// judged by it once a tablet's replacement can confirm it.
		exec(`UPDATE products SET is_active=false WHERE id=$1`, gift)
		prize := append(twoBundles(), giftLine(gift, size, 25000, 1, wheel))
		original, shift = sold(t, prize...)
		exec(`UPDATE products SET is_active=true WHERE id=$1`, gift)
		want(t, "spin, unconfirmed", original, "gift_promo_mismatch")
		want(t, "spin, same priced prize", later(t, original, shift, prize...), "gift_price_differs")

		// The same for a gift of a promotion that was off, at a made-up price.
		setPrice(40000)
		off := bxgy(t, 100)
		exec(`UPDATE promotions SET is_active=false WHERE id=$1`, off)
		made := []map[string]any{line(plain, size, 50000, 1), giftLine(gift, size, 12345, 1, off)}
		original, shift = sold(t, made...)
		exec(`UPDATE promotions SET is_active=true WHERE id=$1`, off)
		want(t, "switched off, sold", original, "gift_promo_inactive")
		repl = later(t, original, shift, made...)
		want(t, "switched off, sent by the tablet", repl, "gift_price_differs")
		if got := grants(repl); got != "1/12345.00" {
			t.Errorf("switched off: grants = %s", got)
		}

		// A Backoffice correction adds no price mark: a confirmed gift next to a marked one, then the
		// price list changed.
		half := bxgy(t, 50)
		original, _ = sold(t, line(plain, size, 50000, 1), giftLine(gift, size, 20000, 1, half), giftLine(gift, size, 20000, 1, ""))
		setPrice(44000)
		want(t, "next to a marked gift, sold", original, "gift_no_reason")
		repl = voidSale(t, original, "replace")
		want(t, "next to a marked gift", repl, "gift_no_reason")
		want(t, "next to a marked gift, again", voidSale(t, repl, "replace"), "gift_no_reason")
	})

	// The marks about a promotion gift stay through a correction, whatever the promotion says by then.
	t.Run("correction_keeps_the_marks_of_promotion_gifts", func(t *testing.T) {
		both := func(id string) string { return marks(id) + " " + lines(id) }
		twiceKeeps := func(t *testing.T, id string) {
			t.Helper()
			before := both(id)
			for n := 1; n <= 2; n++ {
				id = voidSale(t, id, "replace")
				if got := both(id); got != before {
					t.Errorf("correction %d = %s, want %s", n, got, before)
				}
			}
		}
		for name, price := range map[string]float64{"switched off, then on": 0, "made-up price, then on": 12345} {
			t.Run(name, func(t *testing.T) {
				promo := bxgy(t, 100)
				exec(`UPDATE promotions SET is_active=false WHERE id=$1`, promo)
				id := soldInShift(t, synced, line(plain, size, 50000, 1), giftLine(gift, size, price, 1, promo))
				exec(`UPDATE promotions SET is_active=true WHERE id=$1`, promo)
				twiceKeeps(t, id)
			})
		}
		t.Run("edited to give what was sold", func(t *testing.T) {
			promo := bxgy(t, 100)
			id := soldInShift(t, synced, line(plain, size, 50000, 1), giftLine(gift, size, 0, 2, promo))
			exec(`UPDATE promotions SET bxgy_config = jsonb_set(bxgy_config,'{getQuantity}','2') WHERE id=$1`, promo)
			twiceKeeps(t, id)
		})
		t.Run("one too many, then switched off", func(t *testing.T) {
			promo := bxgy(t, 100)
			id := soldInShift(t, synced, line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, promo), giftLine(gift, size, 0, 1, promo))
			exec(`UPDATE promotions SET is_active=false WHERE id=$1`, promo)
			twiceKeeps(t, id)
		})
	})

	// The quota counts units: one line with more than the promotion gives is not confirmed.
	t.Run("gift_line_with_more_units_than_due", func(t *testing.T) {
		for _, route := range routes {
			promo := bxgy(t, 100)
			p := sale(line(plain, size, 50000, 1), giftLine(gift, size, 0, 2, promo))
			route.sell(t, p)
			if got := grants(gifted(t, p, "gift_promo_mismatch")); got != "0/0" {
				t.Errorf("%s: grants = %s", route.name, got)
			}
		}
	})

	// One promotion id in two spellings is one promotion, with one quota.
	t.Run("gift_promo_id_in_capital_letters", func(t *testing.T) {
		promo := bxgy(t, 100)
		p := sale(line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, promo), giftLine(gift, size, 0, 1, strings.ToUpper(promo)))
		synced(t, p)
		if got := grants(gifted(t, p, "gift_promo_mismatch")); got != "1/0.00" {
			t.Errorf("bxgy: grants = %s", got)
		}
		wheel := spin(t)
		p = sale(append(twoBundles(), giftLine(gift, size, 0, 1, strings.ToUpper(wheel)))...)
		synced(t, p)
		id := gifted(t, p, "-")
		if got := grants(id) + " " + stamps(id); got != "1/0.00 "+wheel {
			t.Errorf("spin: %s", got)
		}
	})

	// A grant carries the captured price; its value is never below zero.
	t.Run("gift_grant_values", func(t *testing.T) {
		values := func(id string) string {
			return str(`SELECT COALESCE(string_agg(reward_price::text||'/'||reward_value::text, ' ' ORDER BY reward_price),'-') FROM promo_reward_grants WHERE order_id=$1`, id)
		}
		for _, c := range []struct {
			name, mark, want string
			items            []map[string]any
		}{
			{"bxgy above the list price", "gift_price_differs", "45000.00/0.00",
				[]map[string]any{line(plain, size, 50000, 1), giftLine(gift, size, 45000, 1, bxgy(t, 100))}},
			{"bundle above the list price", "gift_price_differs", "110000.00/0.00",
				[]map[string]any{line(duo, size, 100000, 1), giftLine(duo, size, 110000, 1, bundlePromo(t, duo, 2, 150000))}},
			{"unconfirmed spin prize", "gift_promo_mismatch", "5000.00/35000.00",
				[]map[string]any{line(plain, size, 50000, 1), giftLine(gift, size, 5000, 1, spin(t))}},
		} {
			p := sale(c.items...)
			synced(t, p)
			if got := values(gifted(t, p, c.mark)); got != c.want {
				t.Errorf("%s: grant price/value = %s, want %s", c.name, got, c.want)
			}
		}
	})

	// The lines a tablet grouped with an unconfirmed gift can only be returned together.
	t.Run("refund_of_an_unproven_gift", func(t *testing.T) {
		promo := bxgy(t, 100)
		exec(`UPDATE promotions SET is_active=false WHERE id=$1`, promo)
		sold := func(t *testing.T, grouped bool) string {
			t.Helper()
			paid, free := line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, promo)
			if grouped {
				paid["refundGroup"], free["refundGroup"] = "bxgy:"+promo+":1", "bxgy:"+promo+":1"
			}
			p := sale(paid, line(twice, size, 70000, 1), free)
			synced(t, p)
			return orderID(p)
		}
		refund := func(id string, lineNos ...int) (int, string) {
			var items []map[string]int
			for _, n := range lineNos {
				items = append(items, map[string]int{"lineNo": n, "quantity": 1})
			}
			code, _, raw := call("/orders/"+id+"/refund", "", map[string]any{"reason": "rusak", "items": items})
			return code, raw
		}
		ok := func(t *testing.T, id string, lineNos ...int) {
			t.Helper()
			if code, raw := refund(id, lineNos...); code != http.StatusCreated {
				t.Errorf("refund of lines %v: %d %s", lineNos, code, raw)
			}
		}
		id := sold(t, true)
		if code, raw := refund(id, 0); code < 400 || code >= 500 {
			t.Errorf("paid line alone: %d %s", code, raw)
		}
		ok(t, id, 1)
		ok(t, id, 0, 2)
		ok(t, sold(t, false), 0)
	})

	// The list, its export and the summary filter by mark, and agree on which sales they cover.
	t.Run("filter_by_mark", func(t *testing.T) {
		admin, err := auth.IssueAccess(key, time.Hour, cashier, "admin", "", nil)
		if err != nil {
			t.Fatal(err)
		}
		get := func(token, path string) (int, []byte) {
			r := httptest.NewRequest(http.MethodGet, path, nil)
			r.Header.Set("Authorization", "Bearer "+token)
			w := httptest.NewRecorder()
			router.ServeHTTP(w, r)
			return w.Code, w.Body.Bytes()
		}
		ids := func(where string, args ...any) []string {
			t.Helper()
			var out []string
			if err := pool.QueryRow(ctx, `SELECT COALESCE(array_agg(id::text ORDER BY id), '{}') FROM orders WHERE `+where, args...).Scan(&out); err != nil {
				t.Fatal(err)
			}
			return out
		}
		marked := map[string]string{
			"discount": "discount_warning",
			"price":    "price_warning_reason IS NOT NULL",
			"gift":     "gift_warning_reason IS NOT NULL",
		}
		// One sale of each mark belongs to another outlet, which the cashier's scope never reaches.
		for _, cond := range marked {
			exec(`UPDATE orders SET outlet_id=$1 WHERE id=(SELECT id FROM orders WHERE outlet_id=$2 AND `+cond+` ORDER BY created_at LIMIT 1)`, other, outlet)
		}
		type answer struct {
			Data []struct {
				ID, OrderNumber                       string
				DiscountWarning                       bool
				PriceWarningReason, GiftWarningReason *string
				Items                                 []struct{ ListPrice *float64 }
			}
			Meta struct{ Total int }
		}
		list := func(t *testing.T, token, query string) (answer, []string) {
			t.Helper()
			code, raw := get(token, "/orders?"+query)
			var a answer
			if err := json.Unmarshal(raw, &a); code != http.StatusOK || err != nil {
				t.Fatalf("%s: %d %v %s", query, code, err, raw)
			}
			got := []string{}
			for _, o := range a.Data {
				got = append(got, o.ID)
			}
			slices.Sort(got)
			return a, got
		}
		summary := func(t *testing.T, token, query string) int {
			t.Helper()
			code, raw := get(token, "/reports/summary?"+query)
			var a struct {
				Data struct{ TotalOrders, GrossOrders int }
			}
			if err := json.Unmarshal(raw, &a); code != http.StatusOK || err != nil {
				t.Fatalf("%s: %d %v %s", query, code, err, raw)
			}
			return a.Data.GrossOrders
		}
		for mark, cond := range marked {
			t.Run(mark, func(t *testing.T) {
				number := str(`SELECT order_number FROM orders WHERE outlet_id=$1 AND `+cond+` ORDER BY created_at DESC LIMIT 1`, outlet)
				for _, c := range []struct {
					name, token, query, where string
					args                      []any
				}{
					{"outlet", tok, "", "outlet_id=$1", []any{outlet}},
					{"cashier asks for every outlet", tok, "&outletId=all", "outlet_id=$1", []any{outlet}},
					{"every outlet", admin, "&outletId=all", "true", nil},
					{"with q on the cashier", tok, "&q=SM+cashier", "outlet_id=$1", []any{outlet}},
					{"with q on one sale", tok, "&q=" + url.QueryEscape(number), "outlet_id=$1 AND order_number ILIKE '%'||$2||'%'", []any{outlet, number}},
				} {
					want := ids(c.where+" AND "+cond, c.args...)
					if len(want) == 0 {
						t.Fatalf("%s: no marked sale to find", c.name)
					}
					a, _ := list(t, c.token, "mark="+mark+"&limit=200"+c.query)
					if a.Meta.Total != len(want) {
						t.Errorf("%s: list total = %d, want %d", c.name, a.Meta.Total, len(want))
					}
					export, got := list(t, c.token, "mark="+mark+"&paging=keyset&limit=1000"+c.query)
					if export.Meta.Total != len(want) || !slices.Equal(got, want) {
						t.Errorf("%s: export = %d rows (total %d), want %d", c.name, len(got), export.Meta.Total, len(want))
					}
					wantSummary := len(ids(c.where+" AND status <> 'cancelled' AND "+cond, c.args...))
					if n := summary(t, c.token, "mark="+mark+c.query); n != wantSummary {
						t.Errorf("%s: summary orders = %d, want %d", c.name, n, wantSummary)
					}
				}
			})
		}
		// The reasons and the list price are read back; a sale without a mark carries none of them.
		a, _ := list(t, tok, "paging=keyset&limit=1000")
		for _, o := range a.Data {
			stored := str(`SELECT concat_ws('|', COALESCE(price_warning_reason,'-'), COALESCE(gift_warning_reason,'-'),
			       (SELECT count(list_price) FROM order_items WHERE order_id=orders.id)::text) FROM orders WHERE id=$1`, o.ID)
			listed := 0
			for _, it := range o.Items {
				if it.ListPrice != nil {
					listed++
				}
			}
			or := func(p *string) string {
				if p == nil {
					return "-"
				}
				return *p
			}
			if got := fmt.Sprintf("%s|%s|%d", or(o.PriceWarningReason), or(o.GiftWarningReason), listed); got != stored {
				t.Errorf("sale %s reads %s, stored %s", o.OrderNumber, got, stored)
			}
		}
		for _, path := range []string{"/orders?mark=stock", "/orders?mark=stock&paging=keyset", "/reports/summary?mark=stock"} {
			if code, raw := get(tok, path); code != http.StatusBadRequest {
				t.Errorf("%s: %d %s, want 400", path, code, raw)
			}
		}
	})

	setReasons := func(id string) string {
		return str(`SELECT COALESCE(discount_warning_reason,'-') FROM orders WHERE id=$1`, id)
	}
	// setShares reads the bundle pieces of a sale as price total/list price total/marked pieces.
	setShares := func(id string) string {
		return str(`SELECT sum(price)::text||'/'||COALESCE(sum(list_price)::text,'-')||'/'||
			count(*) FILTER (WHERE mark_reason='bundle_price_differs')::text FROM order_items WHERE order_id=$1 AND bundle_group IS NOT NULL`, id)
	}
	// soldSet is a bundle sold at the given bundle price, with pieces that sum to what it costs.
	soldSet := func(price float64, shares [3]float64) []map[string]any {
		out := []map[string]any{piece(champ, large, "large", shares[0], 1200000),
			piece(champ, atom, "atomizer", shares[1], 250000), piece(champ, vial, "vial", shares[2], 60000)}
		for _, l := range out {
			l["bundlePrice"] = price
		}
		return out
	}
	todaySet := [3]float64{675498, 140728, 33774} // 850000
	olderSet := [3]float64{667551, 139072, 33377} // 840000

	// The pieces of a group that is kept unpriced are compared with the price list.
	t.Run("price_mark_on_a_kept_bundle_group", func(t *testing.T) {
		p := sale(piece(champ, large, "large", 400000, 1200000))
		synced(t, p)
		want(t, p, "list_price_differs|-|400000.00", "400000.00/1/400000.00/1200000.00")
		wantLineMarks(t, orderID(p), "list_price_differs/-")
		if got := setReasons(orderID(p)); got != "bundle_invalid" {
			t.Errorf("discount reason = %s", got)
		}
	})

	t.Run("price_mark_on_another_bundle_price", func(t *testing.T) {
		items := soldSet(1000, [3]float64{998, 1, 1})
		for i, basis := range []float64{998, 1, 1} {
			items[i]["bundleBasisPrice"] = basis
		}
		p := sale(items...)
		synced(t, p)
		id := orderID(p)
		if got := marks(id) + " " + setShares(id) + " " + setReasons(id); got != "bundle_price_differs|-|1000.00 1000.00/850000.00/3 bundle_price_changed" {
			t.Errorf("sale = %s", got)
		}
		// Next to a line of its own, the marks are joined.
		p = sale(append(soldSet(840000, olderSet), line(plain, size, 45000, 1))...)
		synced(t, p)
		if got := marks(orderID(p)); got != "list_price_differs,bundle_price_differs|-|885000.00" {
			t.Errorf("with a normal line: marks = %s", got)
		}
	})

	// The set price is taken with the same Diskon Bundle, so the difference is that of the price alone.
	t.Run("price_mark_on_a_discounted_bundle", func(t *testing.T) {
		promo, err := wr.CreatePromotion(ctx, write.Promotion{Name: "SM diskon bundle", Type: "bundle_discount", IsActive: true,
			Value: 50000, BundleDiscountConfig: &write.BundleDiscountConfigInput{Kind: "fixed"}})
		if err != nil {
			t.Fatal(err)
		}
		defer exec(`UPDATE promotions SET is_active=false WHERE id=$1`, promo)
		p := sale(soldSet(840000, [3]float64{627813, 130793, 31394})...) // 790000
		p["promotionIds"] = []string{promo}
		synced(t, p)
		id := orderID(p)
		if got := marks(id) + " " + setShares(id); got != "bundle_price_differs|-|790000.00 790000.00/800000.00/3" {
			t.Errorf("sale = %s", got)
		}
	})

	// A tablet's correction of a bundle sale is judged like any sale: nothing is taken over.
	t.Run("bundle_price_of_a_replacement", func(t *testing.T) {
		tabletCorrected(t, func() []map[string]any { return soldSet(850000, todaySet) }, "-|-|850000.00 0/0")
		tabletCorrected(t, func() []map[string]any { return soldSet(840000, olderSet) }, "bundle_price_differs|-|840000.00 0/0")
	})

	// inShiftSale is a sale into the given shift; replaced corrects the original the way a tablet does:
	// with the void in one item, or voided for later and then replaced.
	inShiftSale := func(shift string, lines ...map[string]any) map[string]any {
		p := sale(lines...)
		p["shiftId"] = shift
		return p
	}
	replaced := func(t *testing.T, withVoid bool, original string, repl map[string]any) string {
		t.Helper()
		if withVoid {
			item := batchItem(repl)
			item["type"] = "void"
			item["payload"] = map[string]any{"orderId": original, "reasonCode": "salah_barang", "mode": "replace",
				"deviceId": device, "orderUuid": newID(), "replacement": repl}
			send(t, item, "ok")
		} else {
			voidSale(t, original, "later")
			repl["replacesOrderId"] = original
			synced(t, repl)
		}
		return str(`SELECT (SELECT id::text FROM orders WHERE replaces_order_id=$1)`, original)
	}

	// A replacement of a marked sale that has a correction amount, or no mark of its own, says so.
	t.Run("replacement_of_a_marked_sale", func(t *testing.T) {
		replacedAs := func(t *testing.T, id, wantMarks, wantCorrection, wantLines string) {
			t.Helper()
			if got := marks(id) + " " + str(`SELECT correction_amount::text FROM orders WHERE id=$1`, id) + " " + lines(id); got != wantMarks+" "+wantCorrection+" "+wantLines {
				t.Errorf("replacement = %s, want %s %s %s", got, wantMarks, wantCorrection, wantLines)
			}
		}
		for name, withVoid := range map[string]bool{"later": false, "with_the_void": true} {
			// correct sends the lines as the replacement, paid with the total of the original.
			correct := func(t *testing.T, shift, original string, total float64, items ...map[string]any) string {
				t.Helper()
				repl := inShiftSale(shift, items...)
				repl["amountPaid"] = total
				if withVoid {
					repl["correctionTarget"] = "original_total"
				}
				return replaced(t, withVoid, original, repl)
			}
			t.Run("at the list price with the original total "+name, func(t *testing.T) {
				shift := openShift("open")
				p := inShiftSale(shift, line(duo, size, 1000, 1))
				synced(t, p)
				id := correct(t, shift, orderID(p), 1000, line(duo, size, 100000, 1))
				replacedAs(t, id, "replaces_marked_sale|-|1000.00", "-99000", "100000.00/1/100000.00/-")
				wantLineMarks(t, id, "-/-")
			})
			// An own mark and a correction amount: both.
			t.Run("another price with a correction amount "+name, func(t *testing.T) {
				shift := openShift("open")
				p := inShiftSale(shift, line(duo, size, 1000, 1))
				synced(t, p)
				replacedAs(t, correct(t, shift, orderID(p), 1000, line(duo, size, 90000, 1)),
					"list_price_differs,replaces_marked_sale|-|1000.00", "-89000", "90000.00/1/90000.00/100000.00")
			})
			t.Run("without its unproven gift, again and again "+name, func(t *testing.T) {
				shift := openShift("open")
				gone := line(gift, size, 0, 1)
				gone["isReward"], gone["rewardConditionId"] = true, newID()
				p := inShiftSale(shift, line(plain, size, 50000, 1), gone)
				synced(t, p)
				const marked, kept = "replaces_marked_sale|-|50000.00", "50000.00/1/50000.00/-"
				id := correct(t, shift, orderID(p), 50000, line(plain, size, 50000, 1))
				replacedAs(t, id, marked, "0", kept)
				id = correct(t, shift, id, 50000, line(plain, size, 50000, 1))
				replacedAs(t, id, marked, "0", kept)
				replacedAs(t, voidSale(t, id, "replace"), marked, "0", kept)
			})
			t.Run("unmarked sale with a correction amount "+name, func(t *testing.T) {
				shift := openShift("open")
				p := inShiftSale(shift, line(duo, size, 100000, 1))
				synced(t, p)
				replacedAs(t, correct(t, shift, orderID(p), 100000, line(plain, size, 50000, 1)),
					"-|-|100000.00", "50000", "50000.00/1/50000.00/-")
			})
			// A mark of its own and no correction amount: no word about the replaced sale.
			t.Run("own gift mark only "+name, func(t *testing.T) {
				shift := openShift("open")
				sold := func() []map[string]any {
					return []map[string]any{line(plain, size, 50000, 1), giftLine(gift, size, 0, 1, "")}
				}
				p := inShiftSale(shift, sold()...)
				synced(t, p)
				replacedAs(t, correct(t, shift, orderID(p), 50000, sold()...),
					"-|gift_no_reason|50000.00", "0", "50000.00/1/50000.00/- 0.00/1/0.00/-")
			})
		}
		// A Backoffice correction keeps the price reason as copied, also with a correction amount: here
		// for another customer, who cannot use the points of the first one again.
		t.Run("backoffice with a correction amount", func(t *testing.T) {
			defer exec(`UPDATE loyalty_settings SET enabled=false, redemption_rate=0 WHERE id=1`)
			exec(`UPDATE loyalty_settings SET enabled=true, redemption_rate=100 WHERE id=1`)
			customer := func() string {
				id := newID()
				exec(`INSERT INTO customers(id,name,phone,points) VALUES($1,'SM buyer',$2,100)`, id, "+62"+id[len(id)-11:])
				return id
			}
			p := inShiftSale(openShift("open"), line(duo, size, 90000, 1))
			p["customerId"], p["pointsRedeemed"], p["amountPaid"] = customer(), 10, 89000
			synced(t, p)
			if got := marks(orderID(p)); got != "list_price_differs|-|89000.00" {
				t.Fatalf("original = %s", got)
			}
			if code, _, raw := call("/orders/"+orderID(p)+"/void", "", map[string]any{"reasonCode": "salah_barang", "mode": "replace",
				"clientVoidUuid": newID(), "replacement": map[string]any{"customerId": customer()}}); code != http.StatusOK {
				t.Fatalf("void with a customer: %d %s", code, raw)
			}
			replacedAs(t, str(`SELECT (SELECT id::text FROM orders WHERE replaces_order_id=$1)`, orderID(p)),
				"list_price_differs|-|89000.00", "-1000", "90000.00/1/90000.00/100000.00")
		})
	})
}
