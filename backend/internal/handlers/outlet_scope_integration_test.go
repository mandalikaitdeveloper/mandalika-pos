package handlers

import (
	"bytes"
	"encoding/json"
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
		r.Get("/inventory/movement-summary", h.MovementSummary)
		r.Get("/inventory/overview", h.InventoryOverview)
		r.Get("/inventory/ingredient-overview", h.IngredientOverview)
	})

	// call sends one request; outlet "" sends no X-Outlet-Id header.
	call := func(tok, outlet, method, path string, body any) (int, string) {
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
		r.Header.Set("Idempotency-Key", "osc-"+str(`SELECT gen_random_uuid()::text`))
		if outlet != "" {
			r.Header.Set("X-Outlet-Id", outlet)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w.Code, w.Body.String()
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

	sub("overviews list only covered outlets", func(t *testing.T) {
		exec(`UPDATE outlet_variant_stock SET stock=CASE outlet_id WHEN $1 THEN 1 WHEN $2 THEN 20 ELSE 300 END`, outA, outB)
		exec(`UPDATE warehouse_variant_stock SET stock=CASE warehouse_id WHEN $1 THEN 4000 ELSE 50000 END`, wh)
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
			if path == "/inventory/overview" && len(v.Rows) == 1 {
				total = float64(v.Rows[0].Total)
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
