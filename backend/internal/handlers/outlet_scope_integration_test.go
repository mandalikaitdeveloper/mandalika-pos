package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/config"
	"github.com/mandalika/pos-backend/internal/coverage"
	mw "github.com/mandalika/pos-backend/internal/middleware"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/service"
	"github.com/mandalika/pos-backend/internal/write"
)

// Stock actions and stock pages follow the outlets the caller covers (OSC). Opt-in only, same
// isolation contract as the other gates.
func TestOutletScopePostgres(t *testing.T) {
	pool, ctx := gatePool(t, "OSC", 26504)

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
	str := func(sql string, args ...any) (s string) {
		cur.Helper()
		if err := pool.QueryRow(ctx, sql, args...).Scan(&s); err != nil {
			cur.Fatalf("%s: %v", sql, err)
		}
		return
	}
	const (
		outA   = "00000000-0000-4000-8e00-00000000000a"
		outB   = "00000000-0000-4000-8e00-00000000000b"
		outC   = "00000000-0000-4000-8e00-00000000000c"
		wh     = "00000000-0000-4000-8e00-0000000000f1"
		wh2    = "00000000-0000-4000-8e00-0000000000f2"
		prod   = "00000000-0000-4000-8e00-0000000000d1"
		admin  = "00000000-0000-4000-8e00-000000000001"
		mgrA   = "00000000-0000-4000-8e00-000000000002"
		mgrAB  = "00000000-0000-4000-8e00-000000000003"
		mgrAll = "00000000-0000-4000-8e00-000000000004"
		mgrNo  = "00000000-0000-4000-8e00-000000000005"
	)
	exec(`INSERT INTO outlets(id,name) VALUES($1,'OSC A'),($2,'OSC B'),($3,'OSC C')`, outA, outB, outC)
	exec(`INSERT INTO warehouses(id,name,is_active) VALUES($1,'OSC gudang',true),($2,'OSC gudang 2',true)`, wh, wh2)
	exec(`INSERT INTO products(id,name) VALUES($1,'OSC product')`, prod)
	exec(`INSERT INTO product_variants(product_id,size,price,stock,sku) VALUES($1,'110ml',100000,0,'OSC1')`, prod)
	for _, o := range []string{outA, outB, outC} {
		exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'110ml',100)`, o, prod)
	}
	for _, w := range []string{wh, wh2} {
		exec(`INSERT INTO warehouse_variant_stock(warehouse_id,product_id,variant_size,stock) VALUES($1,$2,'110ml',100)`, w, prod)
	}
	for _, u := range []struct{ id, role string }{
		{admin, "admin"}, {mgrA, "manager"}, {mgrAB, "manager"}, {mgrAll, "manager"}, {mgrNo, "manager"},
	} {
		exec(`INSERT INTO users(id,email,password_hash,display_name,role) VALUES($1,$2,'x',$2,$3)`, u.id, u.id+"@example.invalid", u.role)
	}

	rd, wr := read.New(pool), write.New(pool)
	h := New(rd, nil, auth.NewStore(pool), wr, service.NewOrderService(pool), nil, nil)
	secret := []byte("OSC-INTEGRATION-SYNTHETIC-KEY-012345678")
	perms := []string{"manage_inventory"}
	token := func(uid, role, home string, cov coverage.Coverage) string {
		tok, err := auth.IssueAccessCov(secret, time.Hour, uid, role, home, perms, 0, cov)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	asAdmin := token(admin, "admin", "", coverage.Coverage{})
	asA := token(mgrA, "manager", outA, coverage.Coverage{OutletIDs: []string{outA}})
	asAB := token(mgrAB, "manager", outA, coverage.Coverage{OutletIDs: []string{outA, outB}})
	asAll := token(mgrAll, "manager", "", coverage.Coverage{All: true})
	asNone := token(mgrNo, "manager", "", coverage.Coverage{})

	router := chi.NewRouter()
	router.Group(func(r chi.Router) {
		r.Use(mw.RequireAuth(&config.Config{AccessSecret: secret}))
		r.Post("/inventory/goods-receipt", h.CreateLocationGoodsReceipt)
		r.Post("/inventory/adjust", h.AdjustLocationStock)
		r.Post("/inventory/adjustment-requests", h.CreateAdjustmentRequest)
		r.Get("/transfers/location-stock", h.TransferLocationStock)
		r.Get("/transfers", h.Transfers)
		r.Get("/transfers/{id}", h.Transfer)
		r.Post("/transfers", h.CreateTransfer)
		r.Put("/transfers/{id}", h.UpdateTransfer)
		r.Post("/transfers/{id}/send", h.SendTransfer)
		r.Post("/transfers/{id}/receive", h.ReceiveTransfer)
		r.Post("/transfers/{id}/cancel", h.CancelTransfer)
		r.Get("/inventory/ingredient-location-stock", h.IngredientLocationStock)
		r.Post("/inventory/ingredient-goods-receipt", h.CreateIngredientLocationGoodsReceipt)
		r.Post("/inventory/ingredient-adjust", h.AdjustIngredientLocationStock)
		r.Get("/ingredient-transfers", h.IngredientTransfers)
		r.Get("/ingredient-transfers/{id}", h.IngredientTransfer)
		r.Post("/ingredient-transfers", h.CreateIngredientTransfer)
		r.Post("/ingredient-transfers/{id}/send", h.SendIngredientTransfer)
		r.Post("/ingredient-transfers/{id}/receive", h.ReceiveIngredientTransfer)
		r.Post("/ingredient-transfers/{id}/cancel", h.CancelIngredientTransfer)
		r.Get("/ingredient-stock-counts", h.IngredientStockCounts)
		r.Get("/ingredient-stock-counts/{id}", h.IngredientStockCount)
		r.Post("/ingredient-stock-counts", h.CreateIngredientStockCount)
		r.Post("/ingredient-stock-counts/{id}/start", h.StartIngredientStockCount)
		r.Put("/ingredient-stock-counts/{id}/save", h.SaveIngredientStockCount)
		r.Post("/ingredient-stock-counts/{id}/complete", h.CompleteIngredientStockCount)
		r.Post("/ingredient-stock-counts/{id}/cancel", h.CancelIngredientStockCount)
		r.Get("/inventory/movement-summary", h.MovementSummary)
		r.Get("/inventory/overview", h.InventoryOverview)
		r.Get("/inventory/ingredient-overview", h.IngredientOverview)
	})

	// callKey sends one request; outlet "" sends no X-Outlet-Id header.
	callKey := func(key, tok, outlet, method, path string, body any) (int, string) {
		cur.Helper()
		var raw []byte
		if s, ok := body.(string); ok {
			raw = []byte(s)
		} else if body != nil {
			var err error
			if raw, err = json.Marshal(body); err != nil {
				cur.Fatal(err)
			}
		}
		r := httptest.NewRequest(method, path, bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+tok)
		r.Header.Set("Idempotency-Key", key)
		if outlet != "" {
			r.Header.Set("X-Outlet-Id", outlet)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w.Code, w.Body.String()
	}
	newKey := func() string { cur.Helper(); return "osc-" + str(`SELECT gen_random_uuid()::text`) }
	call := func(tok, outlet, method, path string, body any) (int, string) {
		cur.Helper()
		return callKey(newKey(), tok, outlet, method, path, body)
	}
	want := func(code int, tok, outlet, method, path string, body any) string {
		cur.Helper()
		got, out := call(tok, outlet, method, path, body)
		if got != code {
			cur.Fatalf("%s %s = %d %s, want %d", method, path, got, out, code)
		}
		return out
	}
	// stockState is every product stock number and the size of the ledger: a refusal must leave it.
	stockState := func() string {
		cur.Helper()
		return str(`SELECT concat_ws('|',
		  (SELECT string_agg(outlet_id::text||'='||stock, ',' ORDER BY outlet_id) FROM outlet_variant_stock),
		  (SELECT string_agg(warehouse_id::text||'='||stock, ',' ORDER BY warehouse_id) FROM warehouse_variant_stock),
		  (SELECT count(*) FROM stock_movements),
		  (SELECT count(*) FROM goods_receipts),
		  (SELECT count(*) FROM stock_adjustment_requests))`)
	}
	refused := func(tok, outlet, method, path string, body any) {
		cur.Helper()
		before := stockState()
		if out := want(http.StatusForbidden, tok, outlet, method, path, body); !strings.Contains(out, "lokasi di luar jangkauan") {
			cur.Fatalf("%s %s: %s", method, path, out)
		}
		if after := stockState(); after != before {
			cur.Fatalf("%s %s changed stock: %s -> %s", method, path, before, after)
		}
	}

	receipt := map[string]any{"supplier": "s", "items": []any{map[string]any{"productId": prod, "variantSize": "110ml", "qty": 1}}}
	adjust := func(qty int) map[string]any {
		return map[string]any{"productId": prod, "variantSize": "110ml", "newQty": qty, "reason": "osc"}
	}
	request := func(loc string) map[string]any {
		return map[string]any{"locationType": "outlet", "locationId": loc, "productId": prod,
			"variantSize": "110ml", "newQty": 7, "reasonCode": "other", "reasonText": "osc"}
	}
	at := func(path, kind, id string) string { return path + "?kind=" + kind + "&id=" + id }
	const (
		goodsIn = "/inventory/goods-receipt"
		adj     = "/inventory/adjust"
	)

	sub("stock writes reach only covered outlets and warehouses", func(t *testing.T) {
		want(200, asA, "", "POST", at(goodsIn, "outlet", outA), receipt)
		want(200, asA, "", "POST", at(goodsIn, "warehouse", wh), receipt)
		want(200, asA, "", "POST", at(adj, "outlet", outA), adjust(50))
		refused(asA, "", "POST", at(goodsIn, "outlet", outB), receipt)
		refused(asA, "", "POST", at(adj, "outlet", outB), adjust(1))
		refused(asA, "", "POST", "/inventory/adjustment-requests", request(outB))
		refused(asNone, "", "POST", at(goodsIn, "outlet", outA), receipt)
		// Covered but not selected.
		want(200, asAB, outA, "POST", at(goodsIn, "outlet", outB), receipt)
		refused(asAB, outA, "POST", at(goodsIn, "outlet", outC), receipt)
		want(200, asAll, "", "POST", at(goodsIn, "outlet", outC), receipt)
		want(200, asAdmin, outA, "POST", at(goodsIn, "outlet", outC), receipt)
		// Zero is a number.
		want(200, asA, "", "POST", at(adj, "outlet", outA), adjust(0))
		if got := str(`SELECT stock::text FROM outlet_variant_stock WHERE outlet_id=$1`, outA); got != "0" {
			t.Fatalf("outlet A stock = %s", got)
		}
	})

	sub("source stock is read only for covered outlets and warehouses", func(t *testing.T) {
		const stock = "/transfers/location-stock"
		want(200, asA, "", "GET", at(stock, "outlet", outA), nil)
		want(200, asA, "", "GET", at(stock, "warehouse", wh), nil)
		want(403, asA, "", "GET", at(stock, "outlet", outB), nil)
		want(200, asAB, outA, "GET", at(stock, "outlet", outB), nil)
	})

	sub("movement summary follows coverage", func(t *testing.T) {
		q := "&from=2026-01-01&to=2027-12-31"
		want(200, asA, "", "GET", at("/inventory/movement-summary", "outlet", outA)+q, nil)
		want(200, asA, "", "GET", at("/inventory/movement-summary", "warehouse", wh)+q, nil)
		want(403, asA, "", "GET", at("/inventory/movement-summary", "outlet", outB)+q, nil)
		want(200, asAB, outA, "GET", at("/inventory/movement-summary", "outlet", outB)+q, nil)
	})

	type end struct{ kind, id string }
	a, b, c, w1, w2 := end{"outlet", outA}, end{"outlet", outB}, end{"outlet", outC}, end{"warehouse", wh}, end{"warehouse", wh2}
	loc := func(e end) write.TransferLoc { return write.TransferLoc{Kind: e.kind, ID: e.id} }
	items := []write.TransferItemInput{{ProductID: prod, VariantSize: "110ml", Qty: 1}}
	requests := 0
	// newTransfer makes a fresh transfer; fromRequest links it to a Permintaan Barang as a fulfil does.
	newTransfer := func(src, dst end, sent, fromRequest bool) string {
		cur.Helper()
		id, err := wr.CreateTransfer(ctx, admin, write.TransferCreate{Source: loc(src), Dest: loc(dst), Items: items})
		if err != nil {
			cur.Fatal(err)
		}
		if fromRequest {
			requests++
			exec(`INSERT INTO stock_requisitions(number,status,outlet_id,warehouse_id,requested_by,submitted_at,transfer_id)
				VALUES($1,'fulfilled',$2,$3,$4,now(),$5)`, fmt.Sprintf("PB-OSC-%d", requests), dst.id, src.id, admin, id)
			exec(`INSERT INTO stock_requisition_items(requisition_id,product_id,variant_size,requested_qty,approved_qty)
				SELECT id,$2,'110ml',1,1 FROM stock_requisitions WHERE transfer_id=$1`, id, prod)
		}
		if sent {
			if err := wr.SendTransfer(ctx, id); err != nil {
				cur.Fatal(err)
			}
		}
		return id
	}
	kinds := []struct {
		name        string
		src, dst    end
		fromRequest bool
	}{
		{"A to B", a, b, false}, {"B to A", b, a, false}, {"B to C", b, c, false}, {"gudang to A", w1, a, false},
		{"gudang to C", w1, c, false}, {"gudang to gudang", w1, w2, false}, {"B to gudang", b, w1, false},
		{"request gudang to C", w1, c, true},
	}
	// reach lists, per caller, which of kinds has a side the caller covers. covers is the
	// outlets of the caller and wide is every transfer.
	callers := []struct {
		name, tok string
		reach     [8]bool
		covers    string
		wide      bool
	}{
		{"admin", asAdmin, [8]bool{true, true, true, true, true, true, true, true}, "", true},
		{"all outlets", asAll, [8]bool{true, true, true, true, true, true, true, true}, "", true},
		{"manager A", asA, [8]bool{true, true, false, true, false, false, false, false}, outA, false},
		{"manager A+B", asAB, [8]bool{true, true, true, true, false, false, true, false}, outA + "," + outB, false},
		{"warehouse user", asNone, [8]bool{}, "", false},
	}
	transferState := func(id string) string {
		cur.Helper()
		return stockState() + str(`SELECT concat_ws('|', status, coalesce(note,''),
		  (SELECT string_agg(sent_qty::text, ',') FROM transfer_items WHERE transfer_id=t.id)) FROM transfers t WHERE id=$1`, id)
	}

	sub("transfer list shows covered transfers and requests", func(t *testing.T) {
		exec(`UPDATE outlet_variant_stock SET stock=1000`)
		exec(`UPDATE warehouse_variant_stock SET stock=1000`)
		var ids []string
		for _, k := range kinds {
			ids = append(ids, newTransfer(k.src, k.dst, false, k.fromRequest))
		}
		for _, who := range callers {
			out := want(200, who.tok, "", "GET", "/transfers?limit=200", nil)
			var v api.TransferListResponse
			if err := json.Unmarshal([]byte(out), &v); err != nil {
				t.Fatal(err)
			}
			got := map[string]bool{}
			for _, tr := range v.Data {
				got[tr.Id.String()] = true
			}
			visible := 0
			for i, k := range kinds {
				see := who.reach[i] || k.fromRequest
				if see {
					visible++
				}
				if got[ids[i]] != see {
					t.Errorf("%s, %s: listed %v, want %v", who.name, k.name, got[ids[i]], see)
				}
			}
			if v.Meta.Total != visible || len(v.Data) != visible {
				t.Errorf("%s: total %d rows %d, want %d", who.name, v.Meta.Total, len(v.Data), visible)
			}
		}
	})

	// Between two outlets an action needs the outlet whose stock it changes: need names that
	// side and msg is what a caller who covers only the other one reads.
	sub("transfer actions need the right side", func(t *testing.T) {
		actions := []struct {
			name, method, suffix string
			sent                 bool
			body                 any
			need, msg            string
		}{
			{"view", "GET", "", false, nil, "", ""},
			{"edit", "PUT", "", false, map[string]any{"note": "edited", "items": items}, "", ""},
			{"send", "POST", "/send", false, nil, "source", msgTransferSourceSends},
			{"receive", "POST", "/receive", true, map[string]any{"items": []any{map[string]any{"productId": prod, "variantSize": "110ml", "receivedQty": 1}}},
				"dest", msgTransferDestReceives},
			{"cancel draft", "POST", "/cancel", false, nil, "", ""},
			{"cancel sent", "POST", "/cancel", true, nil, "source", write.MsgCancelSentSourceOnly},
		}
		for _, who := range callers {
			for i, k := range kinds {
				for _, act := range actions {
					id := newTransfer(k.src, k.dst, act.sent, k.fromRequest)
					allowed := who.reach[i] || (k.fromRequest && act.name != "receive")
					msg := msgTransferOutOfScope
					if k.src.kind == "warehouse" && k.dst.kind == "warehouse" {
						msg = msgWarehouseTransferWide
					}
					if allowed && !who.wide && act.need != "" && k.src.kind == "outlet" && k.dst.kind == "outlet" {
						side := k.src.id
						if act.need == "dest" {
							side = k.dst.id
						}
						if !strings.Contains(who.covers, side) {
							allowed, msg = false, act.msg
						}
					}
					before := transferState(id)
					code, out := call(who.tok, "", act.method, "/transfers/"+id+act.suffix, act.body)
					if allowed && code != 200 {
						t.Errorf("%s, %s, %s: %d %s", who.name, k.name, act.name, code, out)
					}
					if !allowed && (code != 403 || !strings.Contains(out, msg) || transferState(id) != before) {
						t.Errorf("%s, %s, %s: %d %s, want 403 %q and nothing changed", who.name, k.name, act.name, code, out, msg)
					}
				}
			}
		}
	})

	sub("a cancel without a key and a replayed draft cancel", func(t *testing.T) {
		sent := newTransfer(b, a, true, false)
		before := transferState(sent)
		if code, out := callKey("", asA, "", "POST", "/transfers/"+sent+"/cancel", nil); code != 403 || transferState(sent) != before {
			t.Fatalf("cancel without a key: %d %s", code, out)
		}
		draft, key := newTransfer(b, a, false, false), newKey()
		for range 2 {
			if code, out := callKey(key, asA, "", "POST", "/transfers/"+draft+"/cancel", nil); code != 200 {
				t.Fatalf("draft cancel: %d %s", code, out)
			}
		}
	})

	sub("a new transfer needs a covered side", func(t *testing.T) {
		for _, who := range callers {
			for i, k := range kinds[:7] {
				before := str(`SELECT count(*)::text FROM transfers`)
				code, out := call(who.tok, "", "POST", "/transfers",
					map[string]any{"source": loc(k.src), "dest": loc(k.dst), "items": items})
				if who.reach[i] && code != 201 {
					t.Errorf("%s, %s: %d %s", who.name, k.name, code, out)
				}
				msg := msgTransferOutOfScope
				if k.src.kind == "warehouse" && k.dst.kind == "warehouse" {
					msg = msgWarehouseTransferWide
				}
				if !who.reach[i] && (code != 403 || !strings.Contains(out, msg) || str(`SELECT count(*)::text FROM transfers`) != before) {
					t.Errorf("%s, %s: %d %s, want 403 %q", who.name, k.name, code, out, msg)
				}
			}
		}
	})

	sub("a cancelled request transfer replays and stays readable", func(t *testing.T) {
		id, key := newTransfer(w1, c, true, true), newKey()
		for range 2 {
			if code, out := callKey(key, asNone, "", "POST", "/transfers/"+id+"/cancel", nil); code != 200 {
				t.Fatalf("cancel: %d %s", code, out)
			}
		}
		want(200, asNone, "", "GET", "/transfers/"+id, nil)
	})

	sub("an edit of a request transfer stays within the approved quantities", func(t *testing.T) {
		id := newTransfer(w1, c, false, true)
		const other = "00000000-0000-4000-8e00-0000000000d2"
		exec(`INSERT INTO products(id,name) VALUES($1,'OSC other')`, other)
		exec(`INSERT INTO product_variants(product_id,size,price,stock,sku) VALUES($1,'110ml',100000,0,'OSC2')`, other)
		line := func(pid string, qty int) write.TransferItemInput {
			return write.TransferItemInput{ProductID: pid, VariantSize: "110ml", Qty: qty}
		}
		for _, lines := range [][]write.TransferItemInput{{line(prod, 2)}, {line(prod, 1), line(other, 1)}} {
			for _, tok := range []string{asNone, asAdmin} {
				before := transferState(id)
				out := want(400, tok, "", "PUT", "/transfers/"+id, map[string]any{"items": lines})
				if !strings.Contains(out, "melebihi yang disetujui") || transferState(id) != before {
					t.Fatalf("%s", out)
				}
			}
		}
		// The same product written with other hyphen positions is still one product.
		before := transferState(id)
		out := want(400, asNone, "", "PUT", "/transfers/"+id,
			map[string]any{"items": []any{line(prod, 1), line("00000000-00004000-8e000000-000000d1", 1)}})
		if transferState(id) != before {
			t.Fatalf("%s", out)
		}
		want(200, asNone, "", "PUT", "/transfers/"+id, map[string]any{"note": "kurang", "items": []any{line(prod, 1)}})
	})

	sub("a received line needs its number", func(t *testing.T) {
		id := newTransfer(w1, a, true, false)
		line := map[string]any{"productId": prod, "variantSize": "110ml"}
		before := transferState(id)
		out := want(400, asA, "", "POST", "/transfers/"+id+"/receive", map[string]any{"items": []any{line}, "discrepancyReason": "x"})
		if !strings.Contains(out, msgReceivedQtyRequired) || transferState(id) != before {
			t.Fatalf("%s", out)
		}
		line["receivedQty"] = 0
		want(200, asA, "", "POST", "/transfers/"+id+"/receive", map[string]any{"items": []any{line}, "discrepancyReason": "x"})

		// The number sent is the number booked.
		five, err := wr.CreateTransfer(ctx, admin, write.TransferCreate{Source: loc(w1), Dest: loc(a),
			Items: []write.TransferItemInput{{ProductID: prod, VariantSize: "110ml", Qty: 5}}})
		if err != nil {
			t.Fatal(err)
		}
		if err := wr.SendTransfer(ctx, five); err != nil {
			t.Fatal(err)
		}
		stockA := func() string {
			return str(`SELECT stock::text FROM outlet_variant_stock WHERE outlet_id=$1 AND product_id=$2`, outA, prod)
		}
		exec(`UPDATE outlet_variant_stock SET stock=10 WHERE outlet_id=$1`, outA)
		line["receivedQty"] = 3
		want(200, asA, "", "POST", "/transfers/"+five+"/receive", map[string]any{"items": []any{line}, "discrepancyReason": "x"})
		if got := str(`SELECT received_qty::text FROM transfer_items WHERE transfer_id=$1`, five); got != "3" || stockA() != "13" {
			t.Fatalf("received %s, stock %s", got, stockA())
		}
	})

	sub("a send without a key records its sender", func(t *testing.T) {
		id := newTransfer(a, b, false, false)
		if code, out := callKey("", asA, "", "POST", "/transfers/"+id+"/send", nil); code != 200 {
			t.Fatalf("send: %d %s", code, out)
		}
		if got := str(`SELECT DISTINCT coalesce(actor,'') FROM stock_movements WHERE ref_id=$1`, id); got != mgrA {
			t.Fatalf("actor = %q", got)
		}
	})

	const ingr = "00000000-0000-4000-8e00-0000000000e1"
	exec(`INSERT INTO ingredients(id,name,unit) VALUES($1,'OSC bahan','ml')`, ingr)
	for _, o := range []string{outA, outB, outC} {
		exec(`INSERT INTO ingredient_outlet_stock(ingredient_id,outlet_id,qty) VALUES($1,$2,100)`, ingr, o)
	}
	exec(`INSERT INTO ingredient_warehouse_stock(ingredient_id,warehouse_id,qty) VALUES($1,$2,100)`, ingr, wh)
	// ingState is every ingredient number and document status: a refusal must leave it.
	ingState := func() string {
		cur.Helper()
		return str(`SELECT concat_ws('|',
		  (SELECT string_agg(outlet_id::text||'='||qty, ',' ORDER BY outlet_id) FROM ingredient_outlet_stock),
		  (SELECT string_agg(warehouse_id::text||'='||qty, ',' ORDER BY warehouse_id) FROM ingredient_warehouse_stock),
		  (SELECT count(*) FROM ingredient_goods_receipts),
		  (SELECT string_agg(status, ',' ORDER BY id) FROM ingredient_transfers),
		  (SELECT string_agg(status, ',' ORDER BY id) FROM ingredient_stock_counts),
		  (SELECT string_agg(coalesce(counted::text,'-'), ',' ORDER BY id) FROM ingredient_stock_count_items))`)
	}
	ingRefused := func(status int, message, tok, method, path string, body any) {
		cur.Helper()
		before := ingState()
		if out := want(status, tok, "", method, path, body); !strings.Contains(out, message) {
			cur.Fatalf("%s %s: %s", method, path, out)
		}
		if after := ingState(); after != before {
			cur.Fatalf("%s %s changed: %s -> %s", method, path, before, after)
		}
	}

	sub("ingredient stock follows coverage", func(t *testing.T) {
		const (
			view    = "/inventory/ingredient-location-stock"
			receive = "/inventory/ingredient-goods-receipt"
			change  = "/inventory/ingredient-adjust"
		)
		gin := map[string]any{"items": []any{map[string]any{"ingredientId": ingr, "qty": 1}}}
		to := func(qty any) map[string]any {
			return map[string]any{"ingredientId": ingr, "newQty": qty, "reason": "osc"}
		}
		want(200, asA, "", "GET", at(view, "outlet", outA), nil)
		want(200, asA, "", "GET", at(view, "warehouse", wh), nil)
		want(201, asA, "", "POST", at(receive, "outlet", outA), gin)
		want(200, asA, "", "POST", at(change, "outlet", outA), to(0))
		want(200, asA, "", "POST", at(change, "outlet", outA), to(42.5))
		if got := str(`SELECT (qty=42.5)::text FROM ingredient_outlet_stock WHERE outlet_id=$1`, outA); got != "true" {
			t.Fatal("outlet A ingredient stock is not 42.5")
		}
		want(201, asAB, outA, "POST", at(receive, "outlet", outB), gin)
		ingRefused(403, msgLocationOutOfScope, asA, "GET", at(view, "outlet", outB), nil)
		ingRefused(403, msgLocationOutOfScope, asA, "POST", at(receive, "outlet", outB), gin)
		ingRefused(403, msgLocationOutOfScope, asA, "POST", at(change, "outlet", outB), to(1))
		ingRefused(400, msgNewQtyRequired, asA, "POST", at(change, "outlet", outA), map[string]any{"ingredientId": ingr, "reason": "osc"})
		ingRefused(400, msgNewQtyRequired, asA, "POST", at(change, "outlet", outA), to(nil))
	})

	ingItems := []write.IngredientTransferItemInput{{IngredientID: ingr, Qty: 1}}
	ingTransfer := func(src, dst end, sent bool) string {
		cur.Helper()
		id, err := wr.CreateIngredientTransfer(ctx, admin, write.IngredientTransferCreate{Source: loc(src), Dest: loc(dst), Items: ingItems})
		if err != nil {
			cur.Fatal(err)
		}
		if sent {
			if err := wr.SendIngredientTransfer(ctx, admin, id); err != nil {
				cur.Fatal(err)
			}
		}
		return id
	}
	line := func(id string, qty any) map[string]any {
		cur.Helper()
		item := map[string]any{"itemId": str(`SELECT id::text FROM ingredient_transfer_items WHERE transfer_id=$1`, id)}
		if qty != nil {
			item["receivedQty"] = qty
		}
		return map[string]any{"items": []any{item}, "discrepancyReason": "osc"}
	}

	sub("ingredient transfers need the right side", func(t *testing.T) {
		exec(`UPDATE ingredient_outlet_stock SET qty=1000`)
		exec(`UPDATE ingredient_warehouse_stock SET qty=1000`)
		mine, other := ingTransfer(a, b, true), ingTransfer(b, c, true)
		draft, otherDraft := ingTransfer(w1, a, false), ingTransfer(w1, c, false)
		out := want(200, asA, "", "GET", "/ingredient-transfers?limit=200", nil)
		var v api.IngredientTransferListResponse
		if err := json.Unmarshal([]byte(out), &v); err != nil || v.Meta.Total != 2 || len(v.Data) != 2 ||
			strings.Contains(out, other) || strings.Contains(out, otherDraft) {
			t.Fatalf("list: %v %s", err, out)
		}
		ingRefused(403, msgTransferOutOfScope, asA, "GET", "/ingredient-transfers/"+other, nil)
		ingRefused(403, msgTransferOutOfScope, asA, "POST", "/ingredient-transfers/"+otherDraft+"/send", nil)
		ingRefused(403, msgTransferOutOfScope, asA, "POST", "/ingredient-transfers/"+other+"/receive", line(other, 1))
		ingRefused(403, msgTransferOutOfScope, asA, "POST", "/ingredient-transfers/"+other+"/cancel", map[string]any{"reason": "osc"})
		ingRefused(403, msgTransferOutOfScope, asA, "POST", "/ingredient-transfers",
			map[string]any{"source": loc(b), "dest": loc(c), "items": ingItems})
		ingRefused(403, msgWarehouseTransferWide, asA, "POST", "/ingredient-transfers",
			map[string]any{"source": loc(w1), "dest": loc(w2), "items": ingItems})
		want(200, asA, "", "GET", "/ingredient-transfers/"+mine, nil)
		want(200, asA, "", "POST", "/ingredient-transfers/"+draft+"/send", nil)
		want(200, asA, "", "POST", "/ingredient-transfers/"+draft+"/cancel", map[string]any{"reason": "osc"})
		want(201, asA, "", "POST", "/ingredient-transfers", map[string]any{"source": loc(a), "dest": loc(c), "items": ingItems})
		// Between two outlets the source sends and takes back, the destination receives.
		ingRefused(403, msgTransferDestReceives, asA, "POST", "/ingredient-transfers/"+mine+"/receive", line(mine, 1))
		fromB, fromBDraft := ingTransfer(b, a, true), ingTransfer(b, a, false)
		ingRefused(403, msgTransferSourceSends, asA, "POST", "/ingredient-transfers/"+fromBDraft+"/send", nil)
		ingRefused(403, write.MsgCancelSentSourceOnly, asA, "POST", "/ingredient-transfers/"+fromB+"/cancel",
			map[string]any{"reason": "osc"})
		want(200, asA, "", "GET", "/ingredient-transfers/"+fromB, nil)
		want(200, asA, "", "POST", "/ingredient-transfers/"+fromBDraft+"/cancel", map[string]any{"reason": "osc"})
		want(200, asAB, "", "POST", "/ingredient-transfers/"+fromB+"/cancel", map[string]any{"reason": "osc"})

		ingRefused(400, msgReceivedQtyRequired, asAB, "POST", "/ingredient-transfers/"+mine+"/receive", line(mine, nil))
		want(200, asAB, "", "POST", "/ingredient-transfers/"+mine+"/receive", line(mine, 0))

		// The number sent is the number booked.
		five, err := wr.CreateIngredientTransfer(ctx, admin, write.IngredientTransferCreate{Source: loc(w1), Dest: loc(a),
			Items: []write.IngredientTransferItemInput{{IngredientID: ingr, Qty: 5}}})
		if err != nil {
			t.Fatal(err)
		}
		if err := wr.SendIngredientTransfer(ctx, admin, five); err != nil {
			t.Fatal(err)
		}
		exec(`UPDATE ingredient_outlet_stock SET qty=10 WHERE outlet_id=$1`, outA)
		want(200, asA, "", "POST", "/ingredient-transfers/"+five+"/receive", line(five, 3.5))
		if got := str(`SELECT (i.received_qty=3.5 AND s.qty=13.5)::text FROM ingredient_transfer_items i, ingredient_outlet_stock s
			WHERE i.transfer_id=$1 AND s.outlet_id=$2`, five, outA); got != "true" {
			t.Fatal("ingredient receive did not book 3.5")
		}

		// A receipt names every line of its transfer once.
		twoLines := func() (string, []string) {
			id, err := wr.CreateIngredientTransfer(ctx, admin, write.IngredientTransferCreate{Source: loc(w1), Dest: loc(a),
				Items: []write.IngredientTransferItemInput{{IngredientID: ingr, Qty: 2}, {IngredientID: ingr, Qty: 3}}})
			if err != nil {
				t.Fatal(err)
			}
			if err := wr.SendIngredientTransfer(ctx, admin, id); err != nil {
				t.Fatal(err)
			}
			return id, []string{
				str(`SELECT id::text FROM ingredient_transfer_items WHERE transfer_id=$1 AND sent_qty=2`, id),
				str(`SELECT id::text FROM ingredient_transfer_items WHERE transfer_id=$1 AND sent_qty=3`, id)}
		}
		two, ids := twoLines()
		_, otherIDs := twoLines()
		got := func(id string, qty int) map[string]any { return map[string]any{"itemId": id, "receivedQty": qty} }
		lines := func(items ...any) map[string]any {
			return map[string]any{"items": items, "discrepancyReason": "osc"}
		}
		stockNow := func() string { return str(`SELECT qty::text FROM ingredient_outlet_stock WHERE outlet_id=$1`, outA) }
		before := stockNow()
		for _, c := range []struct {
			text string
			body any
		}{
			{"Semua baris transfer wajib diisi", lines(got(ids[0], 2))},
			{"lebih dari sekali", lines(got(ids[0], 2), got(ids[0], 2))},
			{"bukan bagian dari transfer ini", lines(got(ids[0], 2), got(ids[1], 3), got(otherIDs[0], 2))},
			{"Semua baris transfer wajib diisi", map[string]any{"items": []any{}}},
			{"Semua baris transfer wajib diisi", map[string]any{}},
		} {
			ingRefused(400, c.text, asA, "POST", "/ingredient-transfers/"+two+"/receive", c.body)
			if now := stockNow(); now != before {
				t.Fatalf("%v moved stock %s -> %s", c.body, before, now)
			}
		}
		want(200, asA, "", "POST", "/ingredient-transfers/"+two+"/receive", lines(got(ids[0], 2), got(ids[1], 3)))
		if got := str(`SELECT (qty = $2::numeric + 5)::text FROM ingredient_outlet_stock WHERE outlet_id=$1`, outA, before); got != "true" {
			t.Fatalf("stock %s after %s", stockNow(), before)
		}
	})

	sub("ingredient counts follow coverage", func(t *testing.T) {
		newCount := func(e end) string {
			cur.Helper()
			id, err := wr.CreateIngredientStockCount(ctx, admin, write.IngredientStockCount{Name: "osc", LocKind: e.kind, LocID: e.id})
			if err != nil {
				cur.Fatal(err)
			}
			return id
		}
		create := func(e end) map[string]any { return map[string]any{"name": "osc", "location": loc(e)} }
		mine, other, shared := newCount(a), newCount(b), newCount(w1)
		out := want(200, asA, "", "GET", "/ingredient-stock-counts?limit=200", nil)
		var v api.IngredientStockCountListResponse
		if err := json.Unmarshal([]byte(out), &v); err != nil || v.Meta.Total != 2 || len(v.Data) != 2 || strings.Contains(out, other) {
			t.Fatalf("list: %v %s", err, out)
		}
		if err := wr.StartIngredientStockCount(ctx, other); err != nil {
			t.Fatal(err)
		}
		save := func(id string, counted any) map[string]any {
			cur.Helper()
			item := map[string]any{"itemId": str(`SELECT id::text FROM ingredient_stock_count_items WHERE stock_count_id=$1`, id)}
			if counted != nil {
				item["counted"] = counted
			}
			return map[string]any{"items": []any{item}}
		}
		ingRefused(403, msgLocationOutOfScope, asA, "POST", "/ingredient-stock-counts", create(b))
		ingRefused(403, msgLocationOutOfScope, asA, "GET", "/ingredient-stock-counts/"+other, nil)
		ingRefused(403, msgLocationOutOfScope, asA, "POST", "/ingredient-stock-counts/"+other+"/start", nil)
		ingRefused(403, msgLocationOutOfScope, asA, "PUT", "/ingredient-stock-counts/"+other+"/save", save(other, 5))
		ingRefused(403, msgLocationOutOfScope, asA, "POST", "/ingredient-stock-counts/"+other+"/complete", nil)
		ingRefused(403, msgLocationOutOfScope, asA, "POST", "/ingredient-stock-counts/"+other+"/cancel", nil)
		want(201, asA, "", "POST", "/ingredient-stock-counts", create(a))
		want(200, asA, "", "GET", "/ingredient-stock-counts/"+shared, nil)
		want(200, asA, "", "POST", "/ingredient-stock-counts/"+mine+"/start", nil)
		ingRefused(400, msgCountedRequired, asA, "PUT", "/ingredient-stock-counts/"+mine+"/save", save(mine, nil))
		want(200, asA, "", "PUT", "/ingredient-stock-counts/"+mine+"/save", save(mine, 0))
		want(200, asA, "", "PUT", "/ingredient-stock-counts/"+mine+"/save", save(mine, 7.5))
		want(200, asA, "", "POST", "/ingredient-stock-counts/"+mine+"/complete", nil)
		if got := str(`SELECT (i.counted=7.5 AND s.qty=7.5)::text FROM ingredient_stock_count_items i, ingredient_outlet_stock s
			WHERE i.stock_count_id=$1 AND s.outlet_id=$2`, mine, outA); got != "true" {
			t.Fatal("ingredient count did not book 7.5")
		}
		want(200, asA, "", "POST", "/ingredient-stock-counts/"+shared+"/cancel", nil)
	})

	sub("overviews list only covered outlets", func(t *testing.T) {
		exec(`UPDATE outlet_variant_stock SET stock=CASE outlet_id WHEN $1 THEN 1 WHEN $2 THEN 20 ELSE 300 END`, outA, outB)
		exec(`UPDATE warehouse_variant_stock SET stock=CASE warehouse_id WHEN $1 THEN 4000 ELSE 50000 END`, wh)
		exec(`UPDATE ingredient_outlet_stock SET qty=1`) // whole numbers: the ingredient names are read as the product type
		view := func(tok, path string) (names string, total float64) {
			t.Helper()
			out := want(200, tok, "", "GET", path, nil)
			var v api.InventoryOverviewResponse
			if err := json.Unmarshal([]byte(out), &v); err != nil || strings.Contains(out, `"locations":null`) || strings.Contains(out, `"cells":null`) {
				t.Fatalf("%s: %v %s", path, err, out)
			}
			var ns []string
			for _, l := range v.Locations {
				ns = append(ns, l.Name)
			}
			for _, row := range v.Rows { // the ingredient overview has no product rows
				if row.ProductId.String() == prod {
					total = float64(row.Total)
				}
			}
			return strings.Join(ns, ","), total
		}
		for _, c := range []struct {
			name, tok, names string
			total            float64
		}{
			{"one outlet", asA, "OSC A,OSC gudang,OSC gudang 2", 54001},
			{"two outlets", asAB, "OSC A,OSC B,OSC gudang,OSC gudang 2", 54021},
			{"all outlets", asAll, "OSC A,OSC B,OSC C,OSC gudang,OSC gudang 2", 54321},
			{"admin", asAdmin, "OSC A,OSC B,OSC C,OSC gudang,OSC gudang 2", 54321},
			{"no outlet", asNone, "OSC gudang,OSC gudang 2", 54000},
		} {
			if names, total := view(c.tok, "/inventory/overview"); names != c.names || total != c.total {
				t.Errorf("%s: %q %v, want %q %v", c.name, names, total, c.names, c.total)
			}
			if names, _ := view(c.tok, "/inventory/ingredient-overview"); names != c.names {
				t.Errorf("%s ingredients: %q, want %q", c.name, names, c.names)
			}
		}
	})
}
