package handlers

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/mandalika/pos-backend/internal/service"
	"github.com/mandalika/pos-backend/internal/write"
)

// lyWorld is what the point cases of gate LY take from the fixture of TestLoyaltyReadyPostgres.
type lyWorld struct {
	ctx                   context.Context
	pool                  *pgxpool.Pool
	wr                    *write.Repo
	svc                   *service.OrderService
	h                     *Handlers
	outlet, east, cashier string
	paid, size            string
	exec                  func(string, ...any)
	str                   func(string, ...any) string
	call                  func(path, idem string, body any) (int, map[string]any, string)
	newID                 func() string
	sale                  func(cust, cond string) map[string]any
	batchItem             func(map[string]any) map[string]any
	send                  func(*testing.T, map[string]any)
	synced                func(*testing.T, map[string]any) string
	online                func(*testing.T, map[string]any) string
	voidSale              func(t *testing.T, id, mode string, replacement map[string]any) string
	listed                func(query string) []string
}

// Points are rupiah per point (Rp100 here), one bottle is Rp50.000. A sale from a tablet keeps its
// points and its total; a customer can newly spend only the balance minus the points debt.
func loyaltyReadyPoints(t *testing.T, w lyWorld) {
	// settings switches loyalty on with this many points per Rp1.000.
	settings := func(perThousand int) {
		t.Helper()
		w.exec(`UPDATE loyalty_settings SET enabled=true, points_per_thousand=$1, redemption_rate=100 WHERE id=1`, perThousand)
	}
	w.exec(`UPDATE loyalty_conditions SET is_active=false`)
	defer settings(0)
	customer := func(points, debt int) string {
		t.Helper()
		id := w.newID()
		w.exec(`INSERT INTO customers(id,name,phone,points,points_debt) VALUES($1,'LY points',$2,$3,$4)`, id, "+62"+id[len(id)-11:], points, debt)
		return id
	}
	// spend is a sale of so many bottles that pays part of them with points.
	spend := func(cust string, bottles, points int) map[string]any {
		p := w.sale(cust, "")
		line := p["items"].([]map[string]any)[0]
		line["quantity"], line["subtotal"] = bottles, bottles*50000
		p["pointsRedeemed"], p["amountPaid"] = points, max(bottles*50000-points*100, 0)
		return p
	}
	holdBody := func(uuid, cust string, points int) map[string]any {
		return map[string]any{"orderUuid": uuid, "customerId": cust, "points": points, "redemptionRate": 100}
	}
	// hold asks for a hold and answers "held|reason|available".
	hold := func(t *testing.T, body map[string]any) string {
		t.Helper()
		code, out, raw := w.call("/sync/point-holds", "", body)
		if code != http.StatusOK {
			t.Fatalf("hold: %d %s", code, raw)
		}
		d := out["data"].(map[string]any)
		return fmt.Sprintf("%v|%v|%v", d["held"], d["reason"], d["available"])
	}
	const held = "true||0"
	mustHold := func(t *testing.T, p map[string]any) {
		t.Helper()
		if got := hold(t, holdBody(p["orderUuid"].(string), p["customerId"].(string), p["pointsRedeemed"].(int))); got != held {
			t.Fatalf("hold = %s", got)
		}
	}
	notEnough := func(available int) string { return fmt.Sprintf("false|not_enough|%d", available) }
	balance := func(cust string) string {
		t.Helper()
		return w.str(`SELECT points::text||'/'||points_debt FROM customers WHERE id=$1`, cust)
	}
	// stored is a sale as marks, total, points used and the correction amount.
	stored := func(id string) string {
		t.Helper()
		return w.str(`SELECT concat_ws('|', COALESCE(discount_warning_reason,'-'), total::float8::text,
		                points_redeemed::text, correction_amount::text) FROM orders WHERE id=$1`, id)
	}
	// ledger is the point rows of a sale as type/points/debt/balance after.
	ledger := func(id string) string {
		t.Helper()
		return w.str(`SELECT COALESCE(string_agg(concat_ws('/', type, points::text, debt_delta::text, balance_after::text), ' ' ORDER BY type), '-')
		              FROM point_transactions WHERE order_id=$1`, id)
	}
	used := func(p map[string]any) string {
		t.Helper()
		return w.str(`SELECT COALESCE((SELECT CASE WHEN used_at IS NULL THEN 'open' ELSE 'used' END
		              FROM loyalty_point_holds WHERE order_uuid=$1), 'none')`, p["orderUuid"].(string))
	}
	merge := func(t *testing.T, dup, keeper string) {
		t.Helper()
		candidate := w.str(`INSERT INTO customer_dup_candidates(new_customer_id,existing_customer_id,phone) VALUES($1,$2,'x') RETURNING id::text`, dup, keeper)
		if err := w.wr.MergeCustomers(w.ctx, candidate, keeper, nil, w.cashier, "LY"); err != nil {
			t.Fatal(err)
		}
	}
	eq := func(t *testing.T, name, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("%s = %s, want %s", name, got, want)
		}
	}
	refund := func(t *testing.T, id string, items []map[string]int) {
		t.Helper()
		body := map[string]any{"reason": "rusak"}
		if items != nil {
			body["items"] = items
		}
		if code, _, raw := w.call("/orders/"+id+"/refund", "", body); code != http.StatusCreated {
			t.Fatalf("refund: %d %s", code, raw)
		}
	}
	replacementOf := func(id string) string {
		t.Helper()
		return w.str(`SELECT (SELECT id::text FROM orders WHERE replaces_order_id=$1)`, id)
	}

	// A sale with a customer while loyalty is off writes what it always wrote.
	t.Run("loyalty_off", func(t *testing.T) {
		cust := customer(300, 40)
		p := spend(cust, 1, 200)
		settings(0)
		w.exec(`UPDATE loyalty_settings SET enabled=false WHERE id=1`)
		defer settings(0)
		eq(t, "hold", hold(t, holdBody(p["orderUuid"].(string), cust, 200)), "false|loyalty_off|0")
		id := w.synced(t, p)
		eq(t, "sale", stored(id), "-|50000|0|0")
		eq(t, "customer", balance(cust), "300/40")
		eq(t, "ledger", ledger(id), "-")
		eq(t, "earned and settled", w.str(`SELECT points_earned::text||'/'||points_debt_settled FROM orders WHERE id=$1`, id), "0/0")
	})

	// Switched off after the hold: the sale is stored without points, and the hold is left as it is.
	t.Run("loyalty_off_after_the_hold", func(t *testing.T) {
		settings(0)
		cust := customer(300, 40)
		p := spend(cust, 1, 200)
		mustHold(t, p)
		w.exec(`UPDATE loyalty_settings SET enabled=false WHERE id=1`)
		defer settings(0)
		id := w.synced(t, p)
		eq(t, "sale", stored(id), "-|50000|0|0")
		eq(t, "customer", balance(cust), "300/40")
		eq(t, "ledger", ledger(id), "-")
		eq(t, "hold", used(p), "open")
	})

	t.Run("confirmed_sale", func(t *testing.T) {
		settings(0)
		cust := customer(300, 0)
		p := spend(cust, 1, 200)
		mustHold(t, p)
		eq(t, "hold before the sale", used(p), "open")
		id := w.synced(t, p)
		eq(t, "sale", stored(id), "-|30000|200|0")
		eq(t, "customer", balance(cust), "100/0")
		eq(t, "hold after the sale", used(p), "used")
		code, out, raw := w.call("/sync/batch", "", map[string]any{"items": []any{w.batchItem(p)}})
		if code != http.StatusOK || out["data"].(map[string]any)["results"].([]any)[0].(map[string]any)["status"] != "duplicate" {
			t.Fatalf("second send: %d %s", code, raw)
		}
		eq(t, "customer after the second send", balance(cust), "100/0")
		if got := hold(t, holdBody(w.newID(), cust, 101)); got != notEnough(100) {
			t.Errorf("hold after the sale = %s", got)
		}
		code, _, raw = w.call("/sync/point-holds", "", holdBody(p["orderUuid"].(string), cust, 50))
		if code != http.StatusConflict && code != http.StatusBadRequest && code != http.StatusUnprocessableEntity {
			t.Errorf("hold for a saved sale: %d %s", code, raw)
		}
	})

	t.Run("unconfirmed_sale", func(t *testing.T) {
		settings(0)
		cust := customer(300, 0)
		id := w.synced(t, spend(cust, 1, 200))
		eq(t, "sale", stored(id), "points_unconfirmed|30000|200|0")
		eq(t, "customer", balance(cust), "100/0")
		eq(t, "marked as a warning", w.str(`SELECT discount_warning::text FROM orders WHERE id=$1`, id), "true")

		// A hold of fewer points does not confirm the sale.
		more := spend(customer(300, 0), 1, 200)
		if got := hold(t, holdBody(more["orderUuid"].(string), more["customerId"].(string), 100)); got != held {
			t.Fatal(got)
		}
		eq(t, "sale with more than held", stored(w.synced(t, more)), "points_unconfirmed|30000|200|0")
	})

	t.Run("missing_points_become_debt", func(t *testing.T) {
		settings(0)
		cust := customer(300, 0)
		p := spend(cust, 1, 300)
		mustHold(t, p)
		w.exec(`UPDATE customers SET points=100 WHERE id=$1`, cust)
		id := w.synced(t, p)
		eq(t, "confirmed sale", stored(id), "points_debt|20000|300|0")
		eq(t, "customer", balance(cust), "0/200")
		eq(t, "ledger", ledger(id), "redeem/-100/200/0")

		empty := customer(0, 0)
		id = w.synced(t, spend(empty, 1, 200))
		eq(t, "unconfirmed sale without points", stored(id), "points_unconfirmed,points_debt|30000|200|0")
		eq(t, "customer without points", balance(empty), "0/200")
		eq(t, "ledger without points", ledger(id), "redeem/0/200/0")
	})

	// The filter "Tanda" of the office list finds a sale with either point mark.
	t.Run("office_list_finds_point_marks", func(t *testing.T) {
		settings(0)
		unconfirmed := w.synced(t, spend(customer(300, 0), 1, 200))
		owed := customer(300, 0)
		p := spend(owed, 1, 300)
		mustHold(t, p)
		w.exec(`UPDATE customers SET points=100 WHERE id=$1`, owed)
		debt := w.synced(t, p)
		eq(t, "unconfirmed mark", stored(unconfirmed), "points_unconfirmed|30000|200|0")
		eq(t, "debt mark", stored(debt), "points_debt|20000|300|0")
		clean := spend(customer(300, 0), 1, 200)
		mustHold(t, clean)
		confirmed := w.synced(t, clean)
		found := w.listed("mark=discount&limit=200")
		for name, id := range map[string]string{"unconfirmed": unconfirmed, "debt": debt} {
			if !slices.Contains(found, id) {
				t.Errorf("the %s sale is not under the filter", name)
			}
		}
		if slices.Contains(found, confirmed) {
			t.Error("a confirmed sale is under the filter")
		}
	})

	t.Run("void_and_refund_of_a_sale_with_debt", func(t *testing.T) {
		settings(0)
		sold := func() (string, string) {
			cust := customer(300, 0)
			id := w.synced(t, spend(cust, 2, 500))
			eq(t, "after the sale", balance(cust), "0/200")
			return cust, id
		}
		cust, id := sold()
		w.voidSale(t, id, "none", nil)
		eq(t, "after a void", balance(cust), "500/200")
		eq(t, "hold after the void", hold(t, holdBody(w.newID(), cust, 301)), notEnough(300))

		cust, id = sold()
		refund(t, id, nil)
		eq(t, "after a full refund", balance(cust), "500/200")

		cust, id = sold()
		refund(t, id, []map[string]int{{"lineNo": 0, "quantity": 1}})
		eq(t, "after the first half", balance(cust), "250/200")
		refund(t, id, []map[string]int{{"lineNo": 0, "quantity": 1}})
		eq(t, "after the second half", balance(cust), "500/200")
	})

	t.Run("hold_outlives_its_time", func(t *testing.T) {
		settings(0)
		defer settings(0)
		expired := spend(customer(300, 0), 1, 200)
		mustHold(t, expired)
		w.exec(`UPDATE loyalty_point_holds SET expires_at=now() - interval '1 day' WHERE order_uuid=$1`, expired["orderUuid"])
		eq(t, "expired hold", stored(w.synced(t, expired)), "-|30000|200|0")

		released := spend(customer(300, 0), 1, 200)
		mustHold(t, released)
		eq(t, "release", hold(t, map[string]any{"orderUuid": released["orderUuid"], "points": 0}), "false||0")
		eq(t, "another sale after the release", hold(t, holdBody(w.newID(), released["customerId"].(string), 300)), held)
		eq(t, "released hold", stored(w.synced(t, released)), "-|30000|200|0")

		// The point value of the hold holds for its sale, also once points are worth nothing.
		for _, rate := range []int{200, 0} {
			settings(0)
			p := spend(customer(300, 0), 1, 200)
			mustHold(t, p)
			w.exec(`UPDATE loyalty_settings SET redemption_rate=$1 WHERE id=1`, rate)
			eq(t, fmt.Sprintf("value changed to %d", rate), stored(w.synced(t, p)), "-|30000|200|0")
		}
		w.exec(`UPDATE loyalty_settings SET redemption_rate=200 WHERE id=1`)
		eq(t, "tablet with an old value", hold(t, holdBody(w.newID(), customer(300, 0), 200)), "false|rate_changed|0")
	})

	t.Run("one_balance_two_holds", func(t *testing.T) {
		settings(0)
		cust := customer(300, 0)
		lock, err := w.pool.Begin(w.ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer lock.Rollback(w.ctx)
		if _, err := lock.Exec(w.ctx, `SELECT 1 FROM customers WHERE id=$1 FOR UPDATE`, cust); err != nil {
			t.Fatal(err)
		}
		bodies := []map[string]any{holdBody(w.newID(), cust, 200), holdBody(w.newID(), cust, 200)}
		got := make([]string, len(bodies))
		var wg sync.WaitGroup
		for i := range bodies {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, out, raw := w.call("/sync/point-holds", "", bodies[i])
				if d, ok := out["data"].(map[string]any); ok {
					got[i] = fmt.Sprintf("%v|%v|%v", d["held"], d["reason"], d["available"])
				} else {
					got[i] = raw
				}
			}()
		}
		for deadline := time.Now().Add(10 * time.Second); w.str(`SELECT count(*)::text FROM pg_stat_activity
			WHERE datname=current_database() AND wait_event_type='Lock'`) != "2"; {
			if time.Now().After(deadline) {
				t.Error("the two holds did not both wait for the customer")
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		if err := lock.Commit(w.ctx); err != nil {
			t.Fatal(err)
		}
		wg.Wait()
		if !(got[0] == held && got[1] == notEnough(100)) && !(got[1] == held && got[0] == notEnough(100)) {
			t.Errorf("two holds = %v", got)
		}
	})

	t.Run("new_sale_uuid_releases_the_old_one", func(t *testing.T) {
		settings(0)
		cust := customer(300, 0)
		old, next := w.newID(), w.newID()
		eq(t, "first", hold(t, holdBody(old, cust, 300)), held)
		eq(t, "new uuid alone", hold(t, holdBody(next, cust, 300)), notEnough(0))
		body := holdBody(next, cust, 300)
		body["releaseOrderUuid"] = old
		eq(t, "new uuid with release", hold(t, body), held)
		// Asking again for the same sale does not count its own hold.
		eq(t, "same uuid again", hold(t, holdBody(next, cust, 300)), held)
		eq(t, "never more than asked", hold(t, holdBody(w.newID(), customer(900, 0), 901)), notEnough(900))
		eq(t, "who asked", w.str(`SELECT created_by::text FROM loyalty_point_holds WHERE order_uuid=$1`, next), w.cashier)
		// Too few points releases the sale's own earlier hold.
		eq(t, "too few", hold(t, holdBody(next, cust, 301)), notEnough(300))
		eq(t, "free again", hold(t, holdBody(w.newID(), cust, 300)), held)
	})

	t.Run("hold_guards", func(t *testing.T) {
		settings(0)
		cust := customer(300, 0)
		uuid := w.newID()
		eq(t, "held", hold(t, holdBody(uuid, cust, 100)), held)
		if _, err := w.svc.HoldPoints(w.ctx, service.PointHoldInput{OrderUUID: uuid, CustomerID: cust, OutletID: w.east,
			UserID: w.cashier, Points: 300, RedemptionRate: 100}); err == nil {
			t.Error("another outlet overwrote the hold")
		}
		if _, err := w.svc.HoldPoints(w.ctx, service.PointHoldInput{OrderUUID: uuid, OutletID: w.east}); err != nil {
			t.Fatal(err)
		}
		eq(t, "hold after another outlet tried", w.str(`SELECT concat_ws('|', points::text, (expires_at > now() + interval '20 minutes')::text,
			(expires_at <= now() + interval '30 minutes')::text) FROM loyalty_point_holds WHERE order_uuid=$1`, uuid), "100|true|true")

		for name, body := range map[string]map[string]any{
			"sale uuid":    holdBody("x", cust, 1),
			"customer":     holdBody(w.newID(), "x", 1),
			"release uuid": {"orderUuid": w.newID(), "customerId": cust, "points": 1, "redemptionRate": 100, "releaseOrderUuid": "x"},
			"negative":     holdBody(w.newID(), cust, -1),
		} {
			if code, _, raw := w.call("/sync/point-holds", "", body); code != http.StatusBadRequest {
				t.Errorf("bad %s: %d %s", name, code, raw)
			}
		}
		gone := customer(300, 0)
		w.exec(`UPDATE customers SET deleted_at=now() WHERE id=$1`, gone)
		eq(t, "deleted customer", hold(t, holdBody(w.newID(), gone, 1)), "false|customer_unavailable|0")
		eq(t, "unknown customer", hold(t, holdBody(w.newID(), w.newID(), 1)), "false|customer_unavailable|0")
	})

	// Both refunds of a sale that earned the points and a sale that spent them leave nothing to spend,
	// in either order. Returned points stay beside the debt.
	t.Run("debt_first", func(t *testing.T) {
		defer settings(0)
		for _, order := range []string{"earner first", "spender first"} {
			cust := customer(0, 0)
			settings(4)
			a := w.synced(t, spend(cust, 1, 0))
			settings(0)
			b := spend(cust, 1, 200)
			mustHold(t, b)
			second := w.synced(t, b)
			if order == "earner first" {
				refund(t, a, nil)
				refund(t, second, nil)
				eq(t, order, balance(cust), "200/200")
			} else {
				refund(t, second, nil)
				refund(t, a, nil)
				eq(t, order, balance(cust), "0/0")
			}
			eq(t, order+": hold", hold(t, holdBody(w.newID(), cust, 200)), notEnough(0))
		}

		// An old tablet spends the returned points without asking: accepted as sent, the debt stays.
		cust := customer(200, 200)
		eq(t, "old tablet", stored(w.synced(t, spend(cust, 1, 200))), "points_unconfirmed|30000|200|0")
		eq(t, "old tablet: customer", balance(cust), "0/200")

		older := customer(500, 200)
		eq(t, "301 of 300", hold(t, holdBody(w.newID(), older, 301)), notEnough(300))
		eq(t, "300 of 300", hold(t, holdBody(w.newID(), older, 300)), held)

		// The direct route clamps to the same number.
		direct := customer(300, 100)
		p := spend(direct, 1, 300)
		p["amountPaid"] = 50000 // the direct route refuses cash below the total it arrives at
		eq(t, "direct route", stored(w.online(t, p)), "-|30000|200|0")
		eq(t, "direct route: customer", balance(direct), "100/100")

		byHand := customer(0, 200)
		if _, err := w.wr.AdjustPoints(w.ctx, byHand, 150, "koreksi", w.cashier, "LY"); err != nil {
			t.Fatal(err)
		}
		eq(t, "points by hand with a debt", hold(t, holdBody(w.newID(), byHand, 1)), notEnough(0))

		clears := customer(200, 200)
		settings(4)
		w.synced(t, spend(clears, 1, 0))
		eq(t, "the next sale clears the debt", balance(clears), "200/0")
		eq(t, "history text", w.str(`SELECT (reason LIKE 'Pelunasan utang poin dari transaksi %')::text FROM point_transactions
			WHERE customer_id=$1 AND type='refund'`, clears), "true")
	})

	// Only a hold that covers the sale gives it its point value; otherwise today's value counts.
	t.Run("hold_too_small_after_a_new_value", func(t *testing.T) {
		settings(0)
		defer settings(0)
		p := spend(customer(300, 0), 1, 200)
		eq(t, "hold", hold(t, holdBody(p["orderUuid"].(string), p["customerId"].(string), 100)), held)
		w.exec(`UPDATE loyalty_settings SET redemption_rate=200 WHERE id=1`)
		p["amountPaid"] = 10000
		eq(t, "sale", stored(w.synced(t, p)), "points_unconfirmed|10000|200|0")
	})

	t.Run("hold_of_another_customer_or_outlet", func(t *testing.T) {
		settings(0)
		p := spend(customer(300, 0), 1, 200)
		mustHold(t, p)
		p["customerId"] = customer(300, 0)
		eq(t, "another customer", stored(w.synced(t, p)), "points_unconfirmed|30000|200|0")
		eq(t, "another customer: hold", used(p), "open")

		p = spend(customer(300, 0), 1, 200)
		mustHold(t, p)
		w.exec(`UPDATE loyalty_point_holds SET outlet_id=$2 WHERE order_uuid=$1`, p["orderUuid"], w.east)
		eq(t, "another outlet", stored(w.synced(t, p)), "points_unconfirmed|30000|200|0")
		eq(t, "another outlet: hold", used(p), "open")
	})

	t.Run("same_sale_asks_again", func(t *testing.T) {
		settings(0)
		defer settings(0)
		uuid, first, second := w.newID(), customer(300, 0), customer(300, 0)
		eq(t, "first", hold(t, holdBody(uuid, first, 100)), held)
		w.exec(`UPDATE loyalty_point_holds SET expires_at=now() - interval '1 minute' WHERE order_uuid=$1`, uuid)
		w.exec(`UPDATE loyalty_settings SET redemption_rate=200 WHERE id=1`)
		body := holdBody(uuid, second, 150)
		body["redemptionRate"] = 200
		eq(t, "again", hold(t, body), held)
		eq(t, "the hold", w.str(`SELECT concat_ws('|', (customer_id::text=$2)::text, points::text, redemption_rate::float8::text,
			(expires_at > now() + interval '20 minutes')::text) FROM loyalty_point_holds WHERE order_uuid=$1`, uuid, second), "true|150|200|true")
	})

	t.Run("value_with_decimals", func(t *testing.T) {
		defer settings(0)
		for _, rate := range []float64{5000.1, 12345.67} {
			w.exec(`UPDATE loyalty_settings SET enabled=true, redemption_rate=$1 WHERE id=1`, rate)
			body := holdBody(w.newID(), customer(300, 0), 2)
			body["redemptionRate"] = rate
			eq(t, fmt.Sprintf("value %v", rate), hold(t, body), held)
		}
	})

	// The direct route leaves the points other sales hold to them.
	t.Run("direct_sale_beside_a_hold", func(t *testing.T) {
		settings(0)
		cust := customer(300, 0)
		waiting := spend(cust, 1, 200)
		mustHold(t, waiting)
		p := spend(cust, 1, 300)
		p["amountPaid"] = 50000 // the direct route refuses cash below the total it arrives at
		eq(t, "direct sale", stored(w.online(t, p)), "-|40000|100|0")
		eq(t, "the held sale", stored(w.synced(t, waiting)), "-|30000|200|0")
		eq(t, "customer", balance(cust), "0/0")

		own := spend(customer(300, 0), 1, 300)
		mustHold(t, own)
		eq(t, "a direct sale with its own hold", stored(w.online(t, own)), "-|20000|300|0")
	})

	t.Run("debt_beyond_the_range", func(t *testing.T) {
		settings(0)
		cust, uuid := customer(0, math.MaxInt32-100), w.newID()
		_, _, _, err := w.svc.CreateOrder(w.ctx, service.CreateOrderInput{
			IdempotencyKey: uuid, OrderUUID: uuid, OutletID: w.outlet, CashierID: w.cashier, CashierName: "LY",
			CustomerID: cust, PointsRedeemed: 200, Offline: true, PaymentMethod: "cash", AmountPaid: 30000,
			Items: []service.OrderItem{{ProductID: w.paid, ProductName: "LY", VariantSize: w.size, Price: 50000, Quantity: 1, Subtotal: 50000}},
		})
		if !errors.Is(err, service.ErrSaleInput) || !strings.Contains(err.Error(), "pointsDebt") {
			t.Errorf("err = %v", err)
		}
	})

	t.Run("hold_without_an_active_outlet", func(t *testing.T) {
		rec := httptest.NewRecorder()
		body := fmt.Sprintf(`{"orderUuid":%q,"points":0}`, w.newID())
		w.h.HoldPoints(rec, httptest.NewRequest(http.MethodPost, "/sync/point-holds", strings.NewReader(body)))
		if rec.Code != http.StatusForbidden {
			t.Errorf("hold: %d %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("merged_customers", func(t *testing.T) {
		settings(0)
		keeper, dup := customer(0, 0), customer(300, 0)
		sales := []map[string]any{spend(dup, 1, 100), spend(dup, 1, 100)}
		for _, p := range sales {
			mustHold(t, p)
		}
		merge(t, dup, keeper)
		eq(t, "hold moved", w.str(`SELECT count(*)::text FROM loyalty_point_holds WHERE customer_id=$1 AND used_at IS NULL`, keeper), "2")
		eq(t, "hold after the merge", hold(t, holdBody(w.newID(), dup, 101)), notEnough(100))
		eq(t, "sale naming the duplicate", stored(w.synced(t, sales[0])), "-|40000|100|0")
		sales[1]["customerId"] = keeper
		eq(t, "sale naming the keeper", stored(w.synced(t, sales[1])), "-|40000|100|0")

		debtor, rich := customer(0, 200), customer(150, 0)
		merge(t, debtor, rich)
		eq(t, "a debt merged in", hold(t, holdBody(w.newID(), rich, 1)), notEnough(0))
	})

	// A correction of a sale uses its points again and leaves balance, debt and total as they were,
	// on the three ways there are to correct one.
	shift := w.newID()
	w.exec(`INSERT INTO shifts(id,outlet_id,cashier_id,cashier_name,status,opened_at) VALUES($1,$2,$3,'LY','open',now() - interval '1 hour')`,
		shift, w.outlet, w.cashier)
	defer w.exec(`UPDATE shifts SET status='closed', closed_at=now() WHERE id=$1`, shift)
	corrections := map[string]func(t *testing.T, id string, original map[string]any) string{
		"backoffice": func(t *testing.T, id string, _ map[string]any) string { return w.voidSale(t, id, "replace", nil) },
		"tablet": func(t *testing.T, id string, original map[string]any) string {
			repl := map[string]any{}
			for k, v := range original {
				repl[k] = v
			}
			repl["orderUuid"] = w.newID()
			item := w.batchItem(repl)
			item["type"] = "void"
			item["payload"] = map[string]any{"orderId": id, "reasonCode": "salah_barang", "mode": "replace",
				"deviceId": repl["deviceId"], "orderUuid": w.newID(), "replacement": repl}
			w.send(t, item)
			return replacementOf(id)
		},
		"later": func(t *testing.T, id string, original map[string]any) string {
			w.voidSale(t, id, "later", nil) // no replacement yet
			repl := map[string]any{}
			for k, v := range original {
				repl[k] = v
			}
			repl["orderUuid"], repl["replacesOrderId"] = w.newID(), id
			w.send(t, w.batchItem(repl))
			return replacementOf(id)
		},
	}
	for way, correct := range corrections {
		t.Run("correction_"+way, func(t *testing.T) {
			defer settings(0)
			sell := func(p map[string]any) string {
				p["shiftId"] = shift
				return w.synced(t, p)
			}

			// history checks the point rows: the replacement's last one (earn, then settle, then redeem)
			// ends at the balance, none is negative, and their debt changes add up to the debt.
			history := func(cust, repl string, debtBefore int) {
				t.Helper()
				eq(t, "history", w.str(`SELECT concat_ws('|',
					(SELECT balance_after FROM point_transactions WHERE order_id=$2 ORDER BY array_position(ARRAY['redeem','refund','earn'], type) LIMIT 1) = c.points,
					(SELECT bool_and(balance_after >= 0) FROM point_transactions WHERE customer_id=$1),
					(SELECT COALESCE(sum(debt_delta),0) FROM point_transactions WHERE customer_id=$1) = c.points_debt - $3::int)
					FROM customers c WHERE c.id=$1`, cust, repl, debtBefore), "t|t|t")
			}

			// 500 points spent from a balance of 300 and an earn of 100: 100 became debt.
			settings(1)
			cust := customer(300, 0)
			p := spend(cust, 2, 500)
			id := sell(p)
			eq(t, "sale with debt", balance(cust), "0/100")
			repl := correct(t, id, p)
			eq(t, "corrected sale with debt", balance(cust), "0/100")
			marks := "points_debt"
			if way == "backoffice" {
				marks = "points_debt,points_unconfirmed" // the copied mark follows the found one
			}
			eq(t, "corrected sale with debt: stored", stored(repl), marks+"|50000|500|0")
			history(cust, repl, 0)

			// The points of B were paid from those of A, and A is returned afterwards.
			cust = customer(0, 0)
			settings(4)
			a := sell(spend(cust, 1, 0))
			settings(1)
			p = spend(cust, 1, 200)
			mustHold(t, p)
			id = sell(p)
			refund(t, a, nil)
			eq(t, "before the correction", balance(cust), "0/150")
			repl = correct(t, id, p)
			eq(t, "after the correction", balance(cust), "0/150")
			eq(t, "after the correction: stored", stored(repl), "-|30000|200|0")
			history(cust, repl, 0)

			// A balance beside a debt: the correction pays no more of it than the sale did.
			cust = customer(300, 100)
			p = spend(cust, 1, 200)
			mustHold(t, p)
			id = sell(p)
			eq(t, "balance beside debt", balance(cust), "100/50")
			repl = correct(t, id, p)
			eq(t, "balance beside debt, corrected", balance(cust), "100/50")
			history(cust, repl, 100)
		})
	}

	// The tablet's correction of a sale of the own open shift may change the amounts, and is paid when it
	// arrives: a points debt does not lower its points.
	t.Run("correction_with_editable_amounts", func(t *testing.T) {
		settings(0)
		defer settings(0)
		correct := func(t *testing.T, cust string, bottles, points int) string {
			t.Helper()
			p := spend(cust, 1, 0)
			p["shiftId"] = shift
			id := w.synced(t, p)
			repl := spend(cust, bottles, points)
			item := w.batchItem(repl)
			item["type"] = "void"
			item["envelope"].(map[string]any)["shiftId"] = shift
			item["payload"] = map[string]any{"orderId": id, "reasonCode": "salah_barang", "mode": "replace",
				"deviceId": repl["deviceId"], "orderUuid": w.newID(), "replacement": repl}
			w.send(t, item)
			return replacementOf(id)
		}
		tender := func(id string) string {
			t.Helper()
			return w.str(`SELECT COALESCE(tender_warning_reason,'-') FROM orders WHERE id=$1`, id)
		}

		cust := customer(500, 200)
		repl := correct(t, cust, 2, 500)
		eq(t, "with a debt", stored(repl), "-|50000|500|0")
		eq(t, "with a debt: tender", tender(repl), "-")
		eq(t, "with a debt: customer", balance(cust), "0/200")

		// More than the balance is lowered to it.
		cust = customer(300, 0)
		repl = correct(t, cust, 2, 500)
		eq(t, "beyond the balance", stored(repl), "points_shortfall (diminta 500, dipakai 300)|70000|300|0")
		eq(t, "beyond the balance: customer", balance(cust), "0/0")

		// It is paid at today's point value, not at the value of the sale it replaces.
		p := spend(customer(300, 0), 1, 200)
		p["shiftId"] = shift
		id := w.synced(t, p)
		w.exec(`UPDATE loyalty_settings SET redemption_rate=200 WHERE id=1`)
		repl2 := map[string]any{}
		for k, v := range p {
			repl2[k] = v
		}
		repl2["orderUuid"], repl2["amountPaid"] = w.newID(), 10000
		item := w.batchItem(repl2)
		item["type"] = "void"
		item["envelope"].(map[string]any)["shiftId"] = shift
		item["payload"] = map[string]any{"orderId": id, "reasonCode": "salah_barang", "mode": "replace",
			"deviceId": repl2["deviceId"], "orderUuid": w.newID(), "replacement": repl2}
		w.send(t, item)
		eq(t, "today's value", stored(replacementOf(id)), "-|10000|200|0")
	})

	// A replacement that no longer needs the debt is not marked for it.
	t.Run("debt_mark_of_a_correction", func(t *testing.T) {
		settings(0)
		cust := customer(300, 0)
		p := spend(cust, 2, 500)
		p["shiftId"] = shift
		id := w.synced(t, p)
		eq(t, "history", w.str(`SELECT (reason LIKE '%(kurang 200 poin, menjadi utang poin)')::text FROM point_transactions
			WHERE order_id=$1 AND type='redeem'`, id), "true")
		repl := spend(cust, 2, 100)
		item := w.batchItem(repl)
		item["type"] = "void"
		item["envelope"].(map[string]any)["shiftId"] = shift
		item["payload"] = map[string]any{"orderId": id, "reasonCode": "salah_barang", "mode": "replace",
			"deviceId": repl["deviceId"], "orderUuid": w.newID(), "replacement": repl}
		w.send(t, item)
		eq(t, "marks", w.str(`SELECT (COALESCE(discount_warning_reason,'') LIKE '%points_debt%')::text FROM orders WHERE id=$1`,
			replacementOf(id)), "false")
		eq(t, "customer", balance(cust), "400/200")
	})

	// A correction with locked amounts uses the points at the value the replaced sale gave them.
	t.Run("correction_after_a_new_value", func(t *testing.T) {
		defer settings(0)
		for _, rate := range []int{200, 400} {
			settings(0)
			cust := customer(300, 0)
			p := spend(cust, 1, 300)
			mustHold(t, p)
			id := w.synced(t, p)
			w.exec(`UPDATE loyalty_settings SET redemption_rate=$1 WHERE id=1`, rate)
			repl := w.voidSale(t, id, "replace", nil)
			eq(t, fmt.Sprintf("value %d", rate), stored(repl), "-|20000|300|0")
			eq(t, fmt.Sprintf("value %d: customer", rate), balance(cust), "0/0")
			// And again, from a replacement, which has no hold.
			eq(t, fmt.Sprintf("value %d, twice", rate), stored(w.voidSale(t, repl, "replace", nil)), "-|20000|300|0")
		}
	})

	t.Run("correction_to_another_customer", func(t *testing.T) {
		settings(0)
		// In the Backoffice the points do not move to the other customer, and neither do the marks.
		cust, other := customer(300, 0), customer(500, 200)
		repl := w.voidSale(t, w.synced(t, spend(cust, 2, 500)), "replace", map[string]any{"customerId": other})
		eq(t, "backoffice", stored(repl), "-|50000|0|-50000")
		eq(t, "backoffice: first customer", balance(cust), "500/200")
		eq(t, "backoffice: other customer", balance(other), "500/200")

		// A tablet's correction may name another customer and spend what that one can use.
		cust, other = customer(300, 0), customer(500, 200)
		p := spend(cust, 2, 500)
		p["shiftId"] = shift
		id := w.synced(t, p)
		p["customerId"] = other
		repl = corrections["tablet"](t, id, p)
		eq(t, "tablet", stored(repl), "points_shortfall (diminta 500, dipakai 300)|50000|300|-20000") // at the money taken
		eq(t, "tablet: first customer", balance(cust), "500/200")
		eq(t, "tablet: other customer", balance(other), "200/200")
	})

	t.Run("marks_in_a_correction", func(t *testing.T) {
		settings(0)
		cust := customer(900, 0)
		first := w.synced(t, spend(cust, 1, 200))
		repl := w.voidSale(t, first, "replace", nil)
		eq(t, "replacement", stored(repl), "points_unconfirmed|30000|200|0")
	})
}
