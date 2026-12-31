package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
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

// The yearly gift: a birthday or anniversary product gift is given once per customer and calendar
// year of the sale at the outlet. A sale that carries it again is accepted as sent and marked
// (opt-in fresh synthetic cluster, port 26516, prefix LY).
func TestLoyaltyReadyPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "LY", 26516)
	const (
		outlet  = "00000000-0000-4000-9a00-000000000001"
		east    = "00000000-0000-4000-9a00-000000000002" // UTC+9
		cashier = "00000000-0000-4000-9a00-000000000011"
		device  = "00000000-0000-4000-9a00-0000000000d1"
		paid    = "00000000-0000-4000-9a00-000000000021"
		gift    = "00000000-0000-4000-9a00-000000000022"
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
		var s *string
		if err := pool.QueryRow(ctx, q, args...).Scan(&s); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		if s == nil {
			return "<null>"
		}
		return *s
	}
	exec(`INSERT INTO outlets(id,name) VALUES($1,'LY outlet')`, outlet)
	exec(`INSERT INTO outlets(id,name,timezone) VALUES($1,'LY east outlet','Asia/Jayapura')`, east)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id)
	      VALUES($1,'ly@example.invalid','x','LY cashier','cashier',$2)`, cashier, outlet)
	exec(`INSERT INTO products(id,name) VALUES($1,'LY paid'),($2,'LY gift')`, paid, gift)
	exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
	      VALUES($1,$3,50000,0,'LY1','ly-1','OTHER'),($2,$3,40000,0,'LY2','ly-2','OTHER')`, paid, gift, size)
	exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock)
	      SELECT o.id, v.product_id, v.size, 500 FROM outlets o, product_variants v`)
	exec(`UPDATE loyalty_settings SET enabled=true, points_per_thousand=0, redemption_rate=100 WHERE id=1`)

	rd, wr, svc := read.New(pool), write.New(pool), service.NewOrderService(pool)
	key := []byte("LY-INTEGRATION-SYNTHETIC-KEY")
	eng := syncpkg.New(pool, rd, svc, wr)
	eng.ContactKey = syncpkg.DeriveContactKey(key)
	h := New(rd, nil, auth.NewStore(pool), wr, svc, eng, nil)
	tok, err := auth.IssueAccess(key, time.Hour, cashier, "cashier", outlet, []string{"create_order", "void_any", "void_own_shift"})
	if err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	router.Use(mw.RequireAuth(&config.Config{AccessSecret: key}))
	router.Post("/sync/batch", h.SyncBatch)
	router.Post("/sync/loyalty-preview", h.LoyaltyPreview)
	router.Post("/sync/point-holds", h.HoldPoints)
	router.Post("/orders", h.CreateOrder)
	router.Get("/orders", h.Orders)
	router.Post("/orders/{id}/void", h.VoidOrder)
	router.Post("/orders/{id}/refund", h.RefundOrder)
	// call is safe to use from more than one goroutine.
	call := func(path, idem string, body any) (int, map[string]any, string) {
		raw, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err.Error()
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

	// listed is the sales the office list finds under a filter.
	listed := func(query string) []string {
		t.Helper()
		r := httptest.NewRequest(http.MethodGet, "/orders?"+query, nil)
		r.Header.Set("Authorization", "Bearer "+tok)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		var out struct {
			Data []struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); w.Code != http.StatusOK || err != nil {
			t.Fatalf("list %s: %d %s", query, w.Code, w.Body.String())
		}
		ids := make([]string, len(out.Data))
		for i, o := range out.Data {
			ids[i] = o.ID
		}
		return ids
	}

	var seq atomic.Int64
	newID := func() string { return fmt.Sprintf("00000000-0000-4000-9a00-a%011d", seq.Add(1)) }
	// today is the day of the sales sent over HTTP, on the outlet's clock.
	today := time.Now().In(time.FixedZone("WIB", 7*3600))
	bornToday := time.Date(1992, today.Month(), today.Day(), 0, 0, 0, 0, time.UTC).Format(time.DateOnly)
	customer := func(birthday, anniversary string) string {
		t.Helper()
		id := newID()
		exec(`INSERT INTO customers(id,name,phone,birthday,anniversary)
		      VALUES($1,'LY buyer',$2,NULLIF($3,'')::date,NULLIF($4,'')::date)`, id, "+62"+id[len(id)-11:], birthday, anniversary)
		return id
	}
	// condition switches on one loyalty condition and switches off every other.
	condition := func(trigger, reward string, value float64) string {
		t.Helper()
		exec(`UPDATE loyalty_conditions SET is_active=false`)
		return str(`INSERT INTO loyalty_conditions(name,type,trigger,reward_type,reward_value,reward_product_ids,minimum_spend)
			VALUES('LY '||$1,'always_on',$1,$2,$3,jsonb_build_array($4::text),1) RETURNING id::text`, trigger, reward, value, gift)
	}
	giftLine := func(cond string) map[string]any {
		return map[string]any{"productId": gift, "productName": "LY", "variantSize": size,
			"price": 0, "quantity": 1, "subtotal": 0, "isReward": true, "rewardConditionId": cond}
	}
	// sale is one paid bottle and, with a condition, its free gift.
	sale := func(cust, cond string) map[string]any {
		lines := []map[string]any{{"productId": paid, "productName": "LY", "variantSize": size,
			"price": 50000, "quantity": 1, "subtotal": 50000}}
		if cond != "" {
			lines = append(lines, giftLine(cond))
		}
		return map[string]any{"orderUuid": newID(), "deviceId": device, "customerId": cust, "paymentMethod": "cash",
			"amountPaid": 50000, "items": lines}
	}
	batchItem := func(p map[string]any) map[string]any {
		env := map[string]any{"v": 1, "outletId": outlet, "userId": cashier, "deviceId": device,
			"capturedAt": time.Now().UTC().Format(time.RFC3339Nano), "offlineMs": time.Hour.Milliseconds()}
		return map[string]any{"type": "order", "idempotencyKey": device + ":" + p["orderUuid"].(string), "payload": p, "envelope": env}
	}
	send := func(t *testing.T, item map[string]any) {
		t.Helper()
		code, out, raw := call("/sync/batch", "", map[string]any{"items": []any{item}})
		if code != http.StatusOK {
			t.Fatalf("batch %d %s", code, raw)
		}
		if res := out["data"].(map[string]any)["results"].([]any)[0].(map[string]any); res["status"] != "ok" {
			t.Fatalf("result = %v", res)
		}
	}
	orderID := func(p map[string]any) string {
		t.Helper()
		return str(`SELECT id::text FROM orders WHERE order_uuid=$1`, p["orderUuid"].(string))
	}
	online := func(t *testing.T, p map[string]any) string {
		t.Helper()
		if code, _, raw := call("/orders", "ly-"+newID(), p); code != http.StatusCreated {
			t.Fatalf("direct sale: %d %s", code, raw)
		}
		return orderID(p)
	}
	synced := func(t *testing.T, p map[string]any) string {
		t.Helper()
		send(t, batchItem(p))
		return orderID(p)
	}
	// result reads a sale as gift mark, total and the years of its gift rows.
	result := func(id string) string {
		t.Helper()
		return str(`SELECT concat_ws('|', COALESCE(o.gift_warning_reason,'-'), o.total::text,
		              COALESCE((SELECT string_agg(COALESCE(a.reward_year::text,'null'), ',') FROM loyalty_condition_applications a
		                         WHERE a.order_id=o.id AND a.reward_type='product_reward'), '-'))
		              FROM orders o WHERE o.id=$1`, id)
	}
	given := func(year int) string { return fmt.Sprintf("-|50000.00|%d", year) }
	const taken = "gift_yearly_taken|50000.00|-"
	check := func(t *testing.T, name, id, want string) {
		t.Helper()
		if got := result(id); got != want {
			t.Errorf("%s = %s, want %s", name, got, want)
		}
	}
	stock := func() string {
		t.Helper()
		return str(`SELECT stock::text FROM outlet_variant_stock WHERE outlet_id=$1 AND product_id=$2`, outlet, gift)
	}
	voidSale := func(t *testing.T, id, mode string, replacement map[string]any) string {
		t.Helper()
		body := map[string]any{"reasonCode": "salah_barang", "mode": mode, "clientVoidUuid": newID()}
		if replacement != nil {
			body["replacement"] = replacement
		}
		if code, _, raw := call("/orders/"+id+"/void", "", body); code != http.StatusOK {
			t.Fatalf("void %s: %d %s", mode, code, raw)
		}
		return str(`SELECT (SELECT id::text FROM orders WHERE replaces_order_id=$1)`, id)
	}
	// soldAt records a sale of the yearly gift at a given time, on the path both routes end in.
	soldAt := func(t *testing.T, outletID, cust, cond, at string) string {
		t.Helper()
		when, err := time.Parse(time.RFC3339, at)
		if err != nil {
			t.Fatal(err)
		}
		id := newID()
		oid, _, _, err := svc.CreateOrder(ctx, service.CreateOrderInput{
			IdempotencyKey: id, OrderUUID: id, OutletID: outletID, CashierID: cashier, CashierName: "LY", CustomerID: cust,
			Items: []service.OrderItem{
				{ProductID: paid, ProductName: "LY", VariantSize: size, Price: 50000, Quantity: 1, Subtotal: 50000},
				{ProductID: gift, ProductName: "LY", VariantSize: size, Quantity: 1, IsReward: true, RewardConditionID: cond},
			},
			PaymentMethod: "cash", AmountPaid: 50000, ClientCreated: &when,
		})
		if err != nil {
			t.Fatal(err)
		}
		return oid
	}

	t.Run("points", func(t *testing.T) {
		loyaltyReadyPoints(t, lyWorld{ctx: ctx, pool: pool, wr: wr, svc: svc, outlet: outlet, east: east, cashier: cashier,
			paid: paid, size: size, exec: exec, str: str, call: call, newID: newID, sale: sale, batchItem: batchItem, send: send,
			synced: synced, online: online, voidSale: voidSale, h: h, listed: listed})
	})

	for _, route := range []struct {
		name string
		sell func(*testing.T, map[string]any) string
	}{{"direct", online}, {"sync", synced}} {
		t.Run("once_a_year_"+route.name, func(t *testing.T) {
			cond := condition("birthday", "product_reward", 0)
			cust := customer(bornToday, "")
			check(t, "first", route.sell(t, sale(cust, cond)), given(today.Year()))
			before := stock()
			second := sale(cust, cond)
			id := route.sell(t, second)
			check(t, "second", id, taken)
			if got := str(`SELECT string_agg(concat_ws('/', product_id::text, price::text, quantity::text), ' ' ORDER BY line_no) FROM order_items WHERE order_id=$1`, id); got != paid+"/50000.00/1 "+gift+"/0.00/1" {
				t.Errorf("lines of the second sale = %s", got)
			}
			if got := stock(); got == before {
				t.Errorf("the gift of the second sale did not leave stock: %s", got)
			}
		})
	}

	t.Run("calendar_year_and_29_february", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust := customer("1996-02-29", "")
		check(t, "1 March in a year without 29 February", soldAt(t, outlet, cust, cond, "2023-03-01T05:00:00Z"), given(2023))
		check(t, "29 February a year later", soldAt(t, outlet, cust, cond, "2024-02-29T05:00:00Z"), given(2024))
		check(t, "29 February again", soldAt(t, outlet, cust, cond, "2024-02-29T06:00:00Z"), taken)
	})

	// The year is the sale's, at the outlet: not the year the sale reached the server, and not the
	// year in Jakarta.
	t.Run("year_of_the_sale_at_the_outlet", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust := customer("1990-12-31", "")
		check(t, "31 December", soldAt(t, outlet, cust, cond, "2023-12-31T05:00:00Z"), given(2023))
		check(t, "31 December again", soldAt(t, outlet, cust, cond, "2023-12-31T06:00:00Z"), taken)
		check(t, "31 December a year later", soldAt(t, outlet, cust, cond, "2024-12-31T05:00:00Z"), given(2024))

		newYear := customer("1990-01-01", "")
		// 16:00 UTC on 31 December is 1 January 01:00 at the eastern outlet.
		check(t, "new year in the east", soldAt(t, east, newYear, cond, "2023-12-31T16:00:00Z"), given(2024))
		check(t, "1 January later that year", soldAt(t, east, newYear, cond, "2024-01-01T05:00:00Z"), taken)
	})

	t.Run("older_row_without_a_year", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust := customer(bornToday, "")
		first := online(t, sale(cust, cond))
		exec(`UPDATE loyalty_condition_applications SET reward_year=NULL WHERE order_id=$1`, first)
		check(t, "after a row without a year", online(t, sale(cust, cond)), taken)
	})

	t.Run("per_trigger_not_per_condition", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust := customer(bornToday, bornToday)
		check(t, "birthday", online(t, sale(cust, cond)), given(today.Year()))
		exec(`DELETE FROM loyalty_conditions WHERE id=$1`, cond)
		check(t, "condition made again", online(t, sale(cust, condition("birthday", "product_reward", 0))), taken)
		check(t, "anniversary", online(t, sale(cust, condition("anniversary", "product_reward", 0))), given(today.Year()))
	})

	t.Run("points_are_not_limited", func(t *testing.T) {
		cust := customer(bornToday, "")
		condition("birthday", "set_points", 70)
		for range 2 {
			online(t, sale(cust, ""))
		}
		if got := str(`SELECT points::text FROM customers WHERE id=$1`, cust); got != "140" {
			t.Errorf("birthday points after two sales = %s", got)
		}
	})

	t.Run("void_and_refund", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust := customer(bornToday, "")
		first := online(t, sale(cust, cond))
		voidSale(t, first, "none", nil)
		second := online(t, sale(cust, cond))
		check(t, "after a void", second, given(today.Year()))
		refund := func(id string, items []map[string]int) {
			t.Helper()
			body := map[string]any{"reason": "rusak"}
			if items != nil {
				body["items"] = items
			}
			if code, _, raw := call("/orders/"+id+"/refund", "", body); code != http.StatusCreated {
				t.Fatalf("refund: %d %s", code, raw)
			}
		}
		refund(second, nil)
		third := online(t, sale(cust, cond))
		check(t, "after a full refund", third, given(today.Year()))
		refund(third, []map[string]int{{"lineNo": 0, "quantity": 1}})
		check(t, "after a partial refund", online(t, sale(cust, cond)), taken)
	})

	// "Batalkan & perbaiki" in the Backoffice copies the gift line, and its history row with it.
	t.Run("backoffice_correction", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust := customer(bornToday, "")
		first := online(t, sale(cust, cond))
		repl := voidSale(t, first, "replace", nil)
		check(t, "replacement", repl, given(today.Year()))
		check(t, "gift again", online(t, sale(cust, cond)), taken)

		// The row is copied, not judged again: it stays when the condition was switched off since.
		exec(`UPDATE loyalty_conditions SET is_active=false`)
		again := voidSale(t, repl, "replace", nil)
		check(t, "replacement, condition off", again, given(today.Year()))

		grants, err := rd.RewardGrants(ctx, cust)
		if err != nil {
			t.Fatal(err)
		}
		if len(grants) != 1 {
			t.Errorf("gifts listed for the customer = %d, want 1", len(grants))
		}
		conds, _, err := rd.LoyaltyConditions(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range conds {
			if n, _ := c.AppliedCount.Get(); c.Id.String() == cond && n != 1 {
				t.Errorf("appliedCount = %d, want 1", n)
			}
		}
	})

	t.Run("backoffice_correction_to_another_customer", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust, other := customer(bornToday, ""), customer(bornToday, "")
		repl := voidSale(t, online(t, sale(cust, cond)), "replace", map[string]any{"customerId": other})
		check(t, "replacement for another customer", repl, "-|50000.00|-")
		check(t, "the first customer again", online(t, sale(cust, cond)), given(today.Year()))
	})

	// A sale moved to another customer says nothing about that customer's yearly gift.
	t.Run("marked_sale_to_another_customer", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust, other, duplicate := customer(bornToday, ""), customer(bornToday, ""), customer("", "")
		exec(`UPDATE customers SET merged_into=$1, merged_at=now() WHERE id=$2`, cust, duplicate)
		online(t, sale(cust, cond))
		marked := func() string {
			t.Helper()
			id := online(t, sale(cust, cond))
			check(t, "the second gift", id, taken)
			return id
		}
		const unproven = "gift_loyalty_unproven|50000.00|-"
		check(t, "another customer", voidSale(t, marked(), "replace", map[string]any{"customerId": other}), unproven)
		check(t, "no customer", voidSale(t, marked(), "replace", map[string]any{"customerId": ""}), unproven)
		check(t, "a merged duplicate of the same customer", voidSale(t, marked(), "replace", map[string]any{"customerId": duplicate}), taken)

		gone := customer(bornToday, "")
		exec(`UPDATE customers SET deleted_at=now() WHERE id=$1`, gone)
		id := synced(t, sale(gone, cond))
		check(t, "deleted customer", id, "gift_customer_gone|50000.00|-")
		check(t, "given to a customer", voidSale(t, id, "replace", map[string]any{"customerId": other}), unproven)
	})

	t.Run("backoffice_correction_there_and_back", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust, other := customer(bornToday, ""), customer(bornToday, "")
		moved := voidSale(t, online(t, sale(cust, cond)), "replace", map[string]any{"customerId": other})
		check(t, "on the other customer", moved, "-|50000.00|-")
		back := voidSale(t, moved, "replace", map[string]any{"customerId": cust})
		check(t, "back on the first", back, given(today.Year()))
		check(t, "gift again", online(t, sale(cust, cond)), taken)
	})

	// A tablet's correction picks the gifts itself: a later Backoffice correction does not bring back
	// the history of a gift it left out.
	t.Run("tablet_correction_without_the_gift", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		shift := newID()
		exec(`INSERT INTO shifts(id,outlet_id,cashier_id,cashier_name,status,opened_at) VALUES($1,$2,$3,'LY','open',now() - interval '1 hour')`,
			shift, outlet, cashier)
		defer exec(`UPDATE shifts SET status='closed', closed_at=now() WHERE id=$1`, shift)
		correct := func(cust, to string) (string, string) {
			t.Helper()
			p := sale(cust, cond)
			p["shiftId"] = shift
			original := synced(t, p)
			repl := sale(to, "")
			repl["shiftId"] = shift
			item := batchItem(repl)
			item["type"] = "void"
			item["payload"] = map[string]any{"orderId": original, "reasonCode": "salah_barang", "mode": "replace",
				"deviceId": device, "orderUuid": newID(), "replacement": repl}
			send(t, item)
			return original, str(`SELECT (SELECT id::text FROM orders WHERE replaces_order_id=$1)`, original)
		}
		cust := customer(bornToday, "")
		_, repl := correct(cust, cust)
		check(t, "tablet replacement", repl, "-|50000.00|-")
		check(t, "corrected again in the Backoffice", voidSale(t, repl, "replace", nil), "-|50000.00|-")
		check(t, "the gift is free", online(t, sale(cust, cond)), given(today.Year()))

		first, other := customer(bornToday, ""), customer(bornToday, "")
		_, repl = correct(first, other)
		check(t, "back from a tablet's correction", voidSale(t, repl, "replace", map[string]any{"customerId": first}), "-|50000.00|-")
		check(t, "the gift of the first is free", online(t, sale(first, cond)), given(today.Year()))
	})

	// The replacement is judged by the condition as it is now, and may write its own row for it.
	t.Run("correction_after_the_condition_gives_points", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust := customer(bornToday, "")
		first := online(t, sale(cust, cond))
		exec(`UPDATE loyalty_conditions SET reward_type='set_points', reward_value=10 WHERE id=$1`, cond)
		repl := voidSale(t, first, "replace", nil)
		if got := str(`SELECT count(*)::text FROM loyalty_condition_applications WHERE order_id=$1 AND reward_type='set_points'`, repl); got != "1" {
			t.Errorf("points rows of the replacement = %s", got)
		}
		check(t, "replacement", repl, given(today.Year()))
		check(t, "gift again", online(t, sale(cust, condition("birthday", "product_reward", 0))), taken)
	})

	t.Run("bonus_points_do_not_use_up_the_gift", func(t *testing.T) {
		cust := customer(bornToday, "")
		condition("birthday", "set_points", 70)
		online(t, sale(cust, ""))
		check(t, "gift after points", online(t, sale(cust, condition("birthday", "product_reward", 0))), given(today.Year()))
	})

	t.Run("older_row_keeps_its_time_when_corrected", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		first := online(t, sale(customer(bornToday, ""), cond))
		exec(`UPDATE loyalty_condition_applications SET reward_year=NULL, created_at='2023-06-01T05:00:00Z' WHERE order_id=$1`, first)
		repl := voidSale(t, first, "replace", nil)
		if got := str(`SELECT concat_ws('|', COALESCE(reward_year::text,'null'), extract(year FROM created_at)::int::text)
		                 FROM loyalty_condition_applications WHERE order_id=$1`, repl); got != "null|2023" {
			t.Errorf("copied row = %s", got)
		}
	})

	// A row without reward_year counts in the year it was written in Jakarta.
	t.Run("older_row_written_at_new_year", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust := customer("1990-01-01", "")
		first := soldAt(t, outlet, cust, cond, "2023-01-01T05:00:00Z")
		// 00:30 on 1 January 2024 in Jakarta.
		exec(`UPDATE loyalty_condition_applications SET reward_year=NULL, created_at='2023-12-31T17:30:00Z' WHERE order_id=$1`, first)
		check(t, "1 January", soldAt(t, outlet, cust, cond, "2024-01-01T05:00:00Z"), taken)
	})

	t.Run("preview_year_at_the_outlet", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust := customer("1990-01-01", "")
		soldAt(t, east, cust, cond, "2024-01-01T05:00:00Z")
		// 01:00 on 1 January 2024 at the eastern outlet.
		at := time.Date(2023, 12, 31, 16, 0, 0, 0, time.UTC)
		rewards, err := svc.PreviewRewards(ctx, cust, nil, 0, &at, east, "")
		if err != nil {
			t.Fatal(err)
		}
		if len(rewards) != 0 {
			t.Errorf("rewards after this year's gift = %d, want 0", len(rewards))
		}
	})

	// The tablet's replacement picks the gift again, after the original is cancelled.
	t.Run("tablet_correction", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust := customer(bornToday, "")
		shift := newID()
		exec(`INSERT INTO shifts(id,outlet_id,cashier_id,cashier_name,status,opened_at) VALUES($1,$2,$3,'LY','open',now() - interval '1 hour')`,
			shift, outlet, cashier)
		defer exec(`UPDATE shifts SET status='closed', closed_at=now() WHERE id=$1`, shift)
		p := sale(cust, cond)
		p["shiftId"] = shift
		original := synced(t, p)
		repl := sale(cust, cond)
		repl["shiftId"] = shift
		item := batchItem(repl)
		item["type"] = "void"
		item["payload"] = map[string]any{"orderId": original, "reasonCode": "salah_barang", "mode": "replace",
			"deviceId": device, "orderUuid": newID(), "replacement": repl}
		send(t, item)
		check(t, "replacement", str(`SELECT (SELECT id::text FROM orders WHERE replaces_order_id=$1)`, original), given(today.Year()))
	})

	// Two sales of one customer at the same time: the second is judged after the first is stored.
	t.Run("two_sales_at_once", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust := customer(bornToday, "")
		hold, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer hold.Rollback(ctx)
		if _, err := hold.Exec(ctx, `SELECT 1 FROM customers WHERE id=$1 FOR UPDATE`, cust); err != nil {
			t.Fatal(err)
		}
		sales := []map[string]any{sale(cust, cond), sale(cust, cond)}
		keys := []string{"ly-" + newID(), "ly-" + newID()}
		codes := make([]int, len(sales))
		var wg sync.WaitGroup
		for i := range sales {
			wg.Add(1)
			go func() {
				defer wg.Done()
				codes[i], _, _ = call("/orders", keys[i], sales[i])
			}()
		}
		// Both sales wait for the customer before either of them is judged.
		for deadline := time.Now().Add(10 * time.Second); str(`SELECT count(*)::text FROM pg_stat_activity
			WHERE datname=current_database() AND wait_event_type='Lock'`) != "2"; {
			if time.Now().After(deadline) {
				t.Error("the two sales did not both wait for the customer")
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		if err := hold.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		wg.Wait()
		if codes[0] != http.StatusCreated || codes[1] != http.StatusCreated {
			t.Fatalf("sales: %v", codes)
		}
		got := []string{result(orderID(sales[0])), result(orderID(sales[1]))}
		want := given(today.Year())
		if !(got[0] == want && got[1] == taken) && !(got[0] == taken && got[1] == want) {
			t.Errorf("two sales = %v, want one gift and one mark", got)
		}
	})

	t.Run("preview", func(t *testing.T) {
		cond := condition("birthday", "product_reward", 0)
		cust := customer(bornToday, "")
		offered := func(t *testing.T, name, custID, replaces string, want bool) {
			t.Helper()
			rewards, err := svc.PreviewRewards(ctx, custID, nil, 0, nil, outlet, replaces)
			if err != nil {
				t.Fatal(err)
			}
			if (len(rewards) > 0) != want {
				t.Errorf("%s: %d rewards, want offered=%v", name, len(rewards), want)
			}
		}
		offered(t, "before the gift", cust, "", true)
		p := sale(cust, cond)
		id := synced(t, p)
		offered(t, "after the gift", cust, "", false)
		offered(t, "correcting that sale, by id", cust, id, true)
		offered(t, "correcting that sale, by sale uuid", cust, p["orderUuid"].(string), true)
		offered(t, "correcting a sale that is not known", cust, newID(), false)
		offered(t, "an id that is no uuid", cust, "x", false)
		duplicate := customer(bornToday, "")
		exec(`UPDATE customers SET merged_into=$1, merged_at=now() WHERE id=$2`, cust, duplicate)
		offered(t, "the id of a merged duplicate", duplicate, "", false)

		for replaces, want := range map[string]int{"": 0, id: 1} {
			code, out, raw := call("/sync/loyalty-preview", "", map[string]any{"customerId": cust, "items": []any{}, "total": 50000,
				"replacesOrderId": replaces})
			if code != http.StatusOK {
				t.Fatalf("preview: %d %s", code, raw)
			}
			if got := len(out["data"].([]any)); got != want {
				t.Errorf("preview replacing %q: %d rewards, want %d", replaces, got, want)
			}
		}

		// A correction of a customer's only sale is that customer's first purchase again.
		first := condition("first_registration", "product_reward", 0)
		newcomer, stranger := customer("", ""), customer("", "")
		offered(t, "newcomer", newcomer, "", true)
		only := synced(t, sale(newcomer, first))
		other := synced(t, sale(stranger, first))
		offered(t, "newcomer after the first sale", newcomer, "", false)
		offered(t, "correcting the first sale", newcomer, only, true)
		offered(t, "correcting another customer's sale", newcomer, other, false)
		// A cancelled sale has already left the visit count.
		voidSale(t, only, "none", nil)
		synced(t, sale(newcomer, ""))
		offered(t, "replacing a cancelled sale", newcomer, only, false)
	})
}
