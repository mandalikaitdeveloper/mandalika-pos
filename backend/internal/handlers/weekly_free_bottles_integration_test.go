package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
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

// Free bottles in Pencapaian Mingguan, from the sale to the report: the number a sale stores per line
// and what the report counts after it and after returns (opt-in fresh synthetic cluster, port 26512,
// prefix WFB). Every case sells at an outlet of its own.
func TestWeeklyFreeBottlesPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "WFB", 26512)
	const (
		size    = "110ml EXTRAIT DE PARFUM" // a bottle size
		scentA  = "00000000-0000-4000-9a00-000000000021"
		scentB  = "00000000-0000-4000-9a00-000000000022"
		giftPID = "00000000-0000-4000-9a00-000000000023"
		device  = "00000000-0000-4000-9a00-0000000000d1"
		price   = 100000.0
	)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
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
	seq := 0
	newID := func() string { seq++; return fmt.Sprintf("00000000-0000-4000-9a00-a%011d", seq) }
	exec(`INSERT INTO products(id,name) VALUES($1,'WFB A'),($2,'WFB B'),($3,'WFB gift')`, scentA, scentB, giftPID)
	for i, pid := range []string{scentA, scentB, giftPID} {
		exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category) VALUES($1,$2,$3,0,$4,$4,'OTHER')`,
			pid, size, price, fmt.Sprintf("wfb-%d", i))
	}

	rd, wr, svc := read.New(pool), write.New(pool), service.NewOrderService(pool)
	key := []byte("WFB-INTEGRATION-SYNTHETIC-KEY")
	eng := syncpkg.New(pool, rd, svc, wr)
	eng.ContactKey = syncpkg.DeriveContactKey(key)
	h := New(rd, nil, auth.NewStore(pool), wr, svc, eng, nil)
	router := chi.NewRouter()
	router.Use(mw.RequireAuth(&config.Config{AccessSecret: key}))
	router.Post("/sync/batch", h.SyncBatch)

	type shop struct{ outlet, cashier string }
	newShop := func() shop {
		s := shop{newID(), newID()}
		exec(`INSERT INTO outlets(id,name) VALUES($1,$2)`, s.outlet, "WFB "+s.outlet[len(s.outlet)-4:])
		exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id) VALUES($1,$2,'x','WFB cashier','cashier',$3)`,
			s.cashier, s.cashier+"@example.invalid", s.outlet)
		return s
	}
	line := func(pid string, qty int, unit float64) service.OrderItem {
		return service.OrderItem{ProductID: pid, ProductName: "WFB", VariantSize: size, Price: unit, Quantity: qty, Subtotal: unit * float64(qty)}
	}
	gift := func(pid string, unit float64, promo string) service.OrderItem {
		l := line(pid, 1, unit)
		l.IsReward, l.RewardPromotionID = true, promo
		return l
	}
	// sell is a direct sale with whatever promotion fields mod sets.
	sell := func(t *testing.T, s shop, mod func(*service.CreateOrderInput), items ...service.OrderItem) string {
		t.Helper()
		in := service.CreateOrderInput{IdempotencyKey: "wfb-" + newID(), OrderUUID: newID(), OutletID: s.outlet,
			CashierID: s.cashier, CashierName: "WFB", Items: items, PaymentMethod: "cash", AmountPaid: 1_000_000}
		if mod != nil {
			mod(&in)
		}
		id, dup, _, err := svc.CreateOrder(ctx, in)
		if err != nil || dup {
			t.Fatalf("sale: dup=%v err=%v", dup, err)
		}
		return id
	}
	// synced sends the sale as a tablet does.
	synced := func(t *testing.T, s shop, fields map[string]any, total float64, items ...service.OrderItem) string {
		t.Helper()
		orderUUID := newID()
		p := map[string]any{"orderUuid": orderUUID, "deviceId": device, "paymentMethod": "cash", "amountPaid": total, "items": items}
		for k, v := range fields {
			p[k] = v
		}
		env := map[string]any{"v": 1, "outletId": s.outlet, "userId": s.cashier, "deviceId": device,
			"capturedAt": time.Now().UTC().Format(time.RFC3339Nano), "offlineMs": time.Hour.Milliseconds()}
		raw, err := json.Marshal(map[string]any{"items": []any{map[string]any{"type": "order",
			"idempotencyKey": device + ":" + orderUUID, "payload": p, "envelope": env}}})
		if err != nil {
			t.Fatal(err)
		}
		tok, err := auth.IssueAccess(key, time.Hour, s.cashier, "cashier", s.outlet, []string{"create_order"})
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(http.MethodPost, "/sync/batch", bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+tok)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		var out struct {
			Data struct{ Results []struct{ Status string } }
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != http.StatusOK ||
			len(out.Data.Results) != 1 || out.Data.Results[0].Status != "ok" {
			t.Fatalf("sync: %d %s", w.Code, w.Body)
		}
		return str(`SELECT id::text FROM orders WHERE order_uuid=$1`, orderUUID)
	}
	// giveBack returns one unit of the line at this position of the sale.
	giveBack := func(t *testing.T, s shop, id string, lineNo int) {
		t.Helper()
		if err := svc.Refund(ctx, service.RefundInput{OutletID: s.outlet, OrderID: id, Reason: "wfb", UserID: s.cashier, UserName: "WFB",
			Items: []service.RefundItemInput{{LineNo: lineNo, Quantity: 1}}}); err != nil {
			t.Fatalf("return: %v", err)
		}
	}
	// bottles adds up last month, this one and the next, so that a run over midnight counts the same.
	bottles := func(t *testing.T, s shop) int {
		t.Helper()
		now := time.Now().UTC()
		month := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
		n := 0
		for _, m := range []time.Time{month.AddDate(0, -1, 0), month, month.AddDate(0, 1, 0)} {
			v, err := rd.WeeklyAchievement(ctx, false, []string{s.outlet}, m)
			if err != nil {
				t.Fatal(err)
			}
			for _, o := range v.Outlets {
				for _, b := range o.Bottles {
					n += b
				}
			}
		}
		return n
	}
	// check reads the stored number of each line, in sale order, and the report figure of the shop.
	check := func(t *testing.T, s shop, id, wantStored string, wantBottles int) {
		t.Helper()
		if got := str(`SELECT string_agg(COALESCE(free_quantity::text,'-'), ',' ORDER BY line_no) FROM order_items WHERE order_id=$1`, id); got != wantStored {
			t.Errorf("free_quantity = %s, want %s", got, wantStored)
		}
		if got := bottles(t, s); got != wantBottles {
			t.Errorf("bottles = %d, want %d", got, wantBottles)
		}
	}
	// marks reads the total and the gift mark, to show that a case is the one it says.
	marks := func(t *testing.T, id, want string) {
		t.Helper()
		if got := str(`SELECT total::bigint||'/'||COALESCE(gift_warning_reason,'-') FROM orders WHERE id=$1`, id); got != want {
			t.Errorf("total/gift mark = %s, want %s", got, want)
		}
	}
	promo := func(t *testing.T, p write.Promotion) string {
		t.Helper()
		p.Name, p.IsActive = "WFB "+newID(), true
		id, err := wr.CreatePromotion(ctx, p)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	bxgy := func(t *testing.T, buy, get int, gifts []string, percent float64) string {
		t.Helper()
		return promo(t, write.Promotion{Type: "buy_x_get_y", BXGYConfig: &write.BXGYConfigInput{BuyQuantity: buy, GetQuantity: get,
			BuyProductIDs: []string{scentA}, GetProductIDs: gifts, GetDiscountKind: "percentage", GetDiscountValue: percent}})
	}
	bogo := func(t *testing.T) string {
		t.Helper()
		return promo(t, write.Promotion{Type: "bogo"})
	}
	with := func(id string) func(*service.CreateOrderInput) {
		return func(in *service.CreateOrderInput) { in.PromotionIDs = []string{id} }
	}

	t.Run("buy_two_get_one_of_one_product", func(t *testing.T) {
		id := bxgy(t, 2, 1, nil, 100)
		for _, route := range []struct {
			name string
			sell func(*testing.T, shop) string
		}{
			{"direct", func(t *testing.T, s shop) string { return sell(t, s, with(id), line(scentA, 3, price)) }},
			{"sync", func(t *testing.T, s shop) string {
				return synced(t, s, map[string]any{"promotionIds": []string{id}}, 2*price, line(scentA, 3, price))
			}},
		} {
			t.Run(route.name, func(t *testing.T) {
				s := newShop()
				order := route.sell(t, s)
				marks(t, order, "200000/-")
				check(t, s, order, "1", 2)
				for _, left := range []int{1, 0, 0} {
					giveBack(t, s, order, 0)
					check(t, s, order, "1", left)
				}
			})
		}
	})

	t.Run("buy_one_get_one", func(t *testing.T) {
		s := newShop()
		check(t, s, sell(t, s, with(bogo(t)), line(scentA, 2, price)), "1", 1)

		// Two scents: the first line is the free one, and returning it takes the paid bottle off.
		s = newShop()
		order := sell(t, s, with(bogo(t)), line(scentA, 1, price), line(scentB, 1, price))
		check(t, s, order, "1,0", 1)
		giveBack(t, s, order, 0)
		check(t, s, order, "1,0", 0)
	})

	t.Run("gift_from_a_list", func(t *testing.T) {
		for _, c := range []struct {
			percent, giftPrice float64
			stored             string
			bottles            int
		}{{100, 0, "0,1", 1}, {50, 50000, "0,0", 2}} {
			s := newShop()
			id := bxgy(t, 1, 1, []string{giftPID}, c.percent)
			order := sell(t, s, with(id), line(scentA, 1, price), gift(giftPID, c.giftPrice, id))
			marks(t, order, fmt.Sprintf("%d/-", int(price+c.giftPrice)))
			check(t, s, order, c.stored, c.bottles)
		}
	})

	t.Run("bundle_promotion_lines", func(t *testing.T) {
		s := newShop()
		id := promo(t, write.Promotion{Type: "bundle", BundleConfig: &write.BundleConfigInput{
			Slots: []write.BundleSlotInput{{ProductKeys: []string{scentA}, Quantity: 2}}, BundlePrice: 50000}})
		order := sell(t, s, with(id), gift(scentA, 0, id), gift(scentA, 50000, id))
		check(t, s, order, "1,0", 1)
	})

	t.Run("whole_price_off", func(t *testing.T) {
		tier := promo(t, write.Promotion{Type: "tiered", TieredConfig: &write.TieredConfigInput{
			Tiers: []write.TierInput{{MinSubtotal: price, Kind: "percentage", Value: 100}}}})
		full := promo(t, write.Promotion{Type: "percentage", Value: 100})
		exec(`INSERT INTO discount_codes(code,type,value,combinable) VALUES('WFB-FREE','percentage',100,true)`)
		for name, mod := range map[string]func(*service.CreateOrderInput){
			"tier":      with(tier),
			"promotion": with(full),
			"code":      func(in *service.CreateOrderInput) { in.DiscountCodes = []string{"WFB-FREE"} },
		} {
			t.Run(name, func(t *testing.T) {
				s := newShop()
				order := sell(t, s, mod, line(scentA, 2, price))
				marks(t, order, "0/-")
				check(t, s, order, "2", 0)
			})
		}
	})

	t.Run("nothing_to_pay_but_sold", func(t *testing.T) {
		s := newShop()
		order := sell(t, s, func(in *service.CreateOrderInput) {
			in.ManualKind, in.ManualValue = service.DiscountPercentage, 100
		}, line(scentA, 2, price))
		marks(t, order, "0/-")
		check(t, s, order, "0", 2)

		defer exec(`UPDATE loyalty_settings SET enabled=false, redemption_rate=0 WHERE id=1`)
		exec(`UPDATE loyalty_settings SET enabled=true, redemption_rate=100 WHERE id=1`)
		customer := newID()
		exec(`INSERT INTO customers(id,name,phone,points) VALUES($1,'WFB points','+628990000001',5000)`, customer)
		s = newShop()
		order = sell(t, s, func(in *service.CreateOrderInput) {
			in.CustomerID, in.PointsRedeemed = customer, 2000
		}, line(scentA, 2, price))
		marks(t, order, "0/-")
		check(t, s, order, "0", 2)
	})

	t.Run("returned_with_nothing_paid_back", func(t *testing.T) {
		allOff := func(in *service.CreateOrderInput) { in.ManualKind, in.ManualValue = service.DiscountPercentage, 100 }
		bogoAllOff := func(id string) func(*service.CreateOrderInput) {
			return func(in *service.CreateOrderInput) { allOff(in); in.PromotionIDs = []string{id} }
		}

		// A manual discount paid for the bottles: they count as sold, so their return takes one off.
		s := newShop()
		order := sell(t, s, allOff, line(scentA, 2, price))
		check(t, s, order, "0", 2)
		giveBack(t, s, order, 0)
		check(t, s, order, "0", 1)

		// A line that is free only in part is no gift line: the paid bottle goes back first.
		s = newShop()
		order = sell(t, s, bogoAllOff(bogo(t)), line(scentA, 2, price))
		check(t, s, order, "1", 1)
		giveBack(t, s, order, 0)
		check(t, s, order, "1", 0)

		// A line that is free in whole and has nothing left to pay takes nothing off; the other line does.
		for lineNo, left := range []int{1, 0} {
			s = newShop()
			order = sell(t, s, bogoAllOff(bogo(t)), line(scentA, 1, price), line(scentB, 1, price))
			check(t, s, order, "1,0", 1)
			giveBack(t, s, order, lineNo)
			check(t, s, order, "1,0", left)
		}

		// A Rp0 line that is no gift counts as sold and comes off when it is returned.
		s = newShop()
		order = sell(t, s, nil, line(scentA, 2, 0))
		check(t, s, order, "0", 2)
		giveBack(t, s, order, 0)
		check(t, s, order, "0", 1)
	})

	t.Run("loyalty_gift", func(t *testing.T) {
		defer exec(`UPDATE loyalty_settings SET enabled=false, points_per_thousand=0 WHERE id=1`)
		defer exec(`UPDATE loyalty_conditions SET is_active=false`)
		exec(`UPDATE loyalty_settings SET enabled=true, points_per_thousand=1 WHERE id=1`)
		cond := str(`INSERT INTO loyalty_conditions(name,type,trigger,reward_type,reward_product_ids,minimum_spend)
			VALUES('WFB reward','always_on','spending_threshold','product_reward',jsonb_build_array($1::text),1) RETURNING id::text`, giftPID)
		for _, c := range []struct{ name, condition, mark, phone string }{
			{"proven", cond, "-", "+628990000002"},
			{"unproven", newID(), "gift_loyalty_unproven", "+628990000003"},
		} {
			t.Run(c.name, func(t *testing.T) {
				customer := newID()
				exec(`INSERT INTO customers(id,name,phone) VALUES($1,'WFB buyer',$2)`, customer, c.phone)
				l := gift(giftPID, 0, "")
				l.RewardConditionID = c.condition
				s := newShop()
				order := sell(t, s, func(in *service.CreateOrderInput) { in.CustomerID = customer }, line(scentA, 1, price), l)
				marks(t, order, "100000/"+c.mark)
				check(t, s, order, "0,1", 1)
			})
		}
	})

	t.Run("promotion_deleted_before_the_sale_arrives", func(t *testing.T) {
		s := newShop()
		id := bxgy(t, 1, 1, []string{giftPID}, 100)
		exec(`DELETE FROM promotions WHERE id=$1`, id)
		order := synced(t, s, map[string]any{"promotionIds": []string{id}}, price, line(scentA, 1, price), gift(giftPID, 0, id))
		marks(t, order, "100000/gift_promo_inactive")
		check(t, s, order, "0,1", 1)
	})

	t.Run("number_not_known", func(t *testing.T) {
		s := newShop()
		order := sell(t, s, with(bogo(t)), line(scentA, 2, price))
		check(t, s, order, "1", 1)
		exec(`UPDATE order_items SET free_quantity=NULL WHERE order_id=$1`, order)
		check(t, s, order, "-", 2)
	})

	t.Run("returned_at_another_outlet", func(t *testing.T) {
		s, other := newShop(), newShop()
		order := sell(t, s, with(bogo(t)), line(scentA, 2, price))
		shift := newID()
		exec(`INSERT INTO shifts(id,outlet_id,cashier_id,cashier_name,status,opened_at) VALUES($1,$2,$3,'WFB','open',now() - interval '1 hour')`,
			shift, other.outlet, other.cashier)
		if _, err := svc.RefundCrossOutlet(ctx, service.RefundInput{OutletID: other.outlet, OrderID: order, Reason: "wfb",
			ShiftID: shift, UserID: other.cashier, UserName: "WFB", DeviceID: device, ClientRefundUUID: newID(),
			Items: []service.RefundItemInput{{LineNo: 0, Quantity: 1}}}); err != nil {
			t.Fatalf("return: %v", err)
		}
		check(t, s, order, "1", 0)
		if got := bottles(t, other); got != 0 {
			t.Errorf("returning outlet bottles = %d, want 0", got)
		}
	})
}
