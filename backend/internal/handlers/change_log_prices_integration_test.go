package handlers_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/mandalika/pos-backend/internal/changelog"
)

// Products, prices, promotions, codes and the deletion of a customer in the change log (gate CL).

// boss signs in an admin of its own for one subtest.
func (g *clGate) boss(name string) (id, tok string) {
	g.t.Helper()
	id, tok, _ = g.admin("cl-"+strings.ToLower(strings.ReplaceAll(name, " ", "-"))+"@example.test", name)
	return id, tok
}

// typed is the rows of one record that have the given type, oldest first.
func (g *clGate) typed(entityID, typ string) (out []clRow) {
	g.t.Helper()
	for _, r := range g.rows(entityID) {
		if r.Type == typ {
			out = append(out, r)
		}
	}
	return out
}

// newest is the newest row of a type, for rows that name no single record.
func (g *clGate) newest(typ string) (r clRow) {
	g.t.Helper()
	var changes []byte
	if err := g.pool.QueryRow(g.ctx, `SELECT source, COALESCE(actor_id::text,''), actor_name, entity_type, action,
		COALESCE(entity_id::text,''), entity_label, change_count, changes FROM change_log
		WHERE entity_type=$1 ORDER BY occurred_at DESC, id DESC LIMIT 1`, typ).
		Scan(&r.Source, &r.ActorID, &r.Actor, &r.Type, &r.Action, &r.EntityID, &r.Label, &r.Count, &changes); err != nil {
		g.t.Fatal(err)
	}
	if err := json.Unmarshal(changes, &r.Changes); err != nil {
		g.t.Fatal(err)
	}
	return r
}

// has fails when a row misses one of the lines.
func (g *clGate) has(r clRow, action string, lines ...string) {
	g.t.Helper()
	if r.Action != action {
		g.t.Errorf("action = %q, want %q (%+v)", r.Action, action, r.lines())
	}
	got := map[string]bool{}
	for _, l := range r.lines() {
		got[l] = true
	}
	for _, l := range lines {
		if !got[l] {
			g.t.Errorf("%s %s %q: line %q missing in %q", r.Type, r.Action, r.Label, l, r.lines())
		}
	}
}

// unchanged runs fn and fails when the log grew.
func (g *clGate) unchanged(what string, fn func()) {
	g.t.Helper()
	before := g.total()
	fn()
	if after := g.total(); after != before {
		g.t.Errorf("%s wrote rows: %s -> %s", what, before, after)
	}
}

func clProduct(name, prefix string, price50 string) string {
	return `{"name":"` + name + `","sellable":true,"isActive":true,"variants":[` +
		`{"size":"50ml","price":` + price50 + `,"sku":"` + prefix + `-50"},` +
		`{"size":"100ml","price":180000,"sku":"` + prefix + `-100"}]}`
}

// clConfig is an outlet-config payload: a price at both outlets for 50ml, 100ml not sold at the second.
func clConfig(priceA string) string {
	return `{"items":[` +
		`{"outletId":"` + clOutletA + `","variantSize":"50ml","price":` + priceA + `,"available":true},` +
		`{"outletId":"` + clOutletB + `","variantSize":"50ml","price":115000,"available":true},` +
		`{"outletId":"` + clOutletB + `","variantSize":"100ml","price":null,"available":false}]}`
}

const clLabelA, clLabelB = "CL Satu (CL1)", "CL Dua (CL2)"

func (g *clGate) prices(t *testing.T) {
	g.t = t
	boss, tok := g.boss("CL Harga")
	id := g.do("POST", "/products", clProduct("CL Harga Parfum", "CLH", "100000"), tok, 201)
	rows := g.rows(id)
	if len(rows) != 1 || rows[0].Type != "product" || rows[0].ActorID != boss || rows[0].Label != "CL Harga Parfum" {
		t.Fatalf("create rows: %+v", rows)
	}
	g.has(rows[0], "created", "price[50ml] >100000", "price[100ml] >180000", "sku[50ml] >CLH-50", "name[] >CL Harga Parfum")

	g.do("PUT", "/products/"+id, clProduct("CL Harga Parfum", "CLH", "120000"), tok, 200)
	g.expect(g.last(id, 2), "user", boss, "CL Harga", "product", "updated", "CL Harga Parfum", "price[50ml] 100000>120000")

	g.do("PUT", "/products/"+id+"/outlet-config", clConfig("110000"), tok, 200)
	g.expect(g.last(id, 3), "user", boss, "CL Harga", "outlet_price", "updated", "CL Harga Parfum",
		"price["+clLabelA+" · 50ml] >110000", "price["+clLabelB+" · 50ml] >115000", "unavailable[] >"+clLabelB+" 100ml")

	// A renamed size takes its outlet prices with it.
	renamed := strings.Replace(clProduct("CL Harga Parfum", "CLH", "120000"), `"50ml"`, `"55ml"`, 1)
	g.do("PUT", "/products/"+id, renamed, tok, 200)
	outlet := g.typed(id, "outlet_price")
	if len(outlet) != 2 {
		t.Fatalf("outlet price rows after a rename: %d", len(outlet))
	}
	g.has(outlet[1], "updated", "price["+clLabelA+" · 50ml] 110000>", "price["+clLabelA+" · 55ml] >110000",
		"price["+clLabelB+" · 50ml] 115000>", "price["+clLabelB+" · 55ml] >115000")
	product := g.typed(id, "product")
	g.has(product[len(product)-1], "updated", "price[50ml] 120000>", "price[55ml] >120000")

	// A save that keeps every size leaves the outlet prices alone.
	g.do("PUT", "/products/"+id, strings.Replace(renamed, "CL Harga Parfum", "CL Harga Baru", 1), tok, 200)
	if n := len(g.typed(id, "outlet_price")); n != 2 {
		t.Errorf("outlet price rows after a new name: %d", n)
	}

	// A removed size loses what the outlets had set for it.
	only := `{"name":"CL Harga Baru","sellable":true,"isActive":true,"variants":[{"size":"55ml","price":120000,"sku":"CLH-50"}]}`
	g.do("PUT", "/products/"+id, only, tok, 200)
	outlet = g.typed(id, "outlet_price")
	if len(outlet) != 3 {
		t.Fatalf("outlet price rows after a removed size: %d", len(outlet))
	}
	g.has(outlet[2], "updated", "unavailable[] "+clLabelB+" 100ml>")

	g.do("DELETE", "/products/"+id, "", tok, 200)
	product = g.typed(id, "product")
	gone := product[len(product)-1]
	g.has(gone, "deleted", "outletPrices[] 2>", "price[55ml] 120000>", "name[] CL Harga Baru>")
	if gone.Label != "CL Harga Baru" || gone.Count != len(gone.Changes) {
		t.Errorf("deleted row: label %q, count %d of %d", gone.Label, gone.Count, len(gone.Changes))
	}
	g.unchanged("deleting a product that is gone", func() { g.do("DELETE", "/products/"+id, "", tok, 404) })

	// More differences than a row stores: what goes with the product is kept all the same.
	big := g.do("POST", "/products", clProduct("CL Banyak Parfum", "CLBY", "100000"), tok, 201)
	g.do("PUT", "/products/"+big+"/outlet-config", clConfig("110000"), tok, 200)
	g.exec(`INSERT INTO outlet_variant_price(outlet_id,product_id,variant_size,price) VALUES($1,$2,'100ml',170000)`,
		clOutletA, big)
	g.exec(`INSERT INTO product_variants(product_id,size,price,sku)
		SELECT $1, n||'ml', 1000, 'CLBY-X'||n FROM generate_series(201,360) n`, big)
	g.do("DELETE", "/products/"+big, "", tok, 200)
	if gone = g.typed(big, "product")[1]; len(gone.Changes) != 300 || gone.Count <= 300 || gone.lines()[0] != "outletPrices[] 3>" {
		t.Errorf("large deleted row: %d of %d differences, first %q", len(gone.Changes), gone.Count, gone.lines()[0])
	}
}

func (g *clGate) bundleSettings(standard, extra, tok string, want int) {
	g.t.Helper()
	rev := g.one(`SELECT revision::text FROM bundle_price_revision`)
	g.do("PUT", "/settings/bundles", `{"revision":`+rev+`,"standard":[{"size":"100ml","price":`+standard+
		`}],"linePrices":[]`+extra+`}`, tok, want)
}

func (g *clGate) bundlePrices(t *testing.T) {
	g.t = t
	boss, tok := g.boss("CL Bundel")
	// The fixture of every_kind_reads prices a size the default group does not have.
	g.exec(`DELETE FROM price_groups WHERE name='CL Kelompok'`)
	def := g.one(`SELECT name FROM price_groups WHERE is_default`)

	g.bundleSettings("90000", "", tok, 200)
	r := g.newest("bundle_price")
	g.expect(r, "user", boss, "CL Bundel", "bundle_price", "updated", "", "price["+def+" · Semua lini · 100ml] >90000")
	if r.EntityID != "" {
		t.Errorf("the bundle price row names a record: %q", r.EntityID)
	}

	group := g.do("POST", "/price-groups", `{"name":"CL Mall"}`, tok, 201)
	g.has(g.last(group, 1), "created", "name[] >CL Mall")
	g.do("PUT", "/price-groups/"+group, `{"name":"CL Mal"}`, tok, 200)
	g.expect(g.last(group, 2), "user", boss, "CL Bundel", "bundle_price", "updated", "CL Mal", "name[] CL Mall>CL Mal")

	assign := func(groupID string) string {
		return `,"groups":[{"groupId":"` + group + `","standard":[{"size":"100ml","price":85000}],"linePrices":[]}],` +
			`"outletGroups":[{"outletId":"` + clOutletA + `","groupId":"` + groupID + `"}]`
	}
	g.bundleSettings("90000", assign(group), tok, 200)
	g.has(g.newest("bundle_price"), "updated", "price[CL Mal · Semua lini · 100ml] >85000",
		"priceGroup["+clLabelA+"] "+def+">CL Mal")
	g.bundleSettings("90000", assign(g.one(`SELECT id::text FROM price_groups WHERE is_default`)), tok, 200)
	g.has(g.newest("bundle_price"), "updated", "priceGroup["+clLabelA+"] CL Mal>"+def)

	g.do("DELETE", "/price-groups/"+group, "", tok, 200)
	g.expect(g.last(group, 3), "user", boss, "CL Bundel", "bundle_price", "deleted", "CL Mal",
		"name[] CL Mal>", "price[Semua lini · 100ml] 85000>")
}

func clPromo(name, value string) string {
	return `{"name":"` + name + `","type":"percentage","value":` + value + `,"isActive":true}`
}

func clCode(code, extra string) string {
	return `{"code":"` + code + `","type":"percentage","value":10,"isActive":true` + extra + `}`
}

func (g *clGate) promotionsAndCodes(t *testing.T) {
	g.t = t
	boss, tok := g.boss("CL Promo Admin")
	promo := g.do("POST", "/promotions", clPromo("CL Diskon", "10"), tok, 201)
	g.has(g.last(promo, 1), "created", "name[] >CL Diskon", "value[] >10")
	g.do("PUT", "/promotions/"+promo, clPromo("CL Diskon", "15"), tok, 200)
	g.expect(g.last(promo, 2), "user", boss, "CL Promo Admin", "promotion", "updated", "CL Diskon", "value[] 10>15")

	link := `,"promotionId":"` + promo + `"`
	code := g.do("POST", "/discount-codes", clCode("CLKAIT", link), tok, 201)
	g.has(g.last(code, 1), "created", "code[] >CLKAIT", "promotion[] >CL Diskon", "value[] >10")
	g.do("PUT", "/discount-codes/"+code, clCode("CLKAIT", link+`,"usageLimit":5`), tok, 200)
	g.expect(g.last(code, 2), "user", boss, "CL Promo Admin", "discount_code", "updated", "CLKAIT", "usageLimit[] >5")
	g.do("DELETE", "/discount-codes/"+code, "", tok, 200)
	g.has(g.last(code, 3), "deleted", "code[] CLKAIT>")

	g.do("POST", "/discount-codes", clCode("CLIKUT", link), tok, 201)
	former := g.do("POST", "/customers", `{"name":"CL Bekas","phone":"081234500044"}`, tok, 201)
	g.exec(`INSERT INTO discount_codes(code,type,value,promotion_id,customer_id,retired_code_hash,is_active)
		VALUES('CL-TERSIMPAN','percentage',10,$1,$2,'synthetic-linked',false)`, promo, former)
	g.do("DELETE", "/promotions/"+promo, "", tok, 200)
	gone := g.last(promo, 3)
	g.has(gone, "deleted", "linkedCodes[] 1>", "name[] CL Diskon>", "value[] 15>")
	if strings.Contains(strings.Join(gone.lines(), "|"), "CLIKUT") {
		t.Errorf("the deleted promotion lists the code texts: %q", gone.lines())
	}
	g.unchanged("deleting a promotion or a code that is gone", func() {
		g.do("DELETE", "/promotions/"+promo, "", tok, 404)
		g.do("DELETE", "/discount-codes/"+code, "", tok, 404)
	})
}

func (g *clGate) sameSaveWritesNothing(t *testing.T) {
	g.t = t
	_, tok := g.boss("CL Sama")
	product := g.do("POST", "/products", clProduct("CL Sama Parfum", "CLS", "100000"), tok, 201)
	g.do("PUT", "/products/"+product+"/outlet-config", clConfig("110000"), tok, 200)
	promo := g.do("POST", "/promotions", clPromo("CL Sama Promo", "10"), tok, 201)
	code := g.do("POST", "/discount-codes", clCode("CLSAMA", ""), tok, 201)
	group := g.do("POST", "/price-groups", `{"name":"CL Sama Kelompok"}`, tok, 201)
	g.bundleSettings("91000", "", tok, 200)
	for what, fn := range map[string]func(){
		"product":       func() { g.do("PUT", "/products/"+product, clProduct("CL Sama Parfum", "CLS", "100000"), tok, 200) },
		"outlet prices": func() { g.do("PUT", "/products/"+product+"/outlet-config", clConfig("110000"), tok, 200) },
		"promotion":     func() { g.do("PUT", "/promotions/"+promo, clPromo("CL Sama Promo", "10"), tok, 200) },
		"code":          func() { g.do("PUT", "/discount-codes/"+code, clCode("CLSAMA", ""), tok, 200) },
		"price group":   func() { g.do("PUT", "/price-groups/"+group, `{"name":"CL Sama Kelompok"}`, tok, 200) },
		"bundle prices": func() { g.bundleSettings("91000", "", tok, 200) },
	} {
		g.unchanged("saving the same "+what+" again", fn)
	}
	g.do("DELETE", "/price-groups/"+group, "", tok, 200)
}

func (g *clGate) failedChangeLeavesNoRow(t *testing.T) {
	g.t = t
	_, tok := g.boss("CL Tolak")
	g.do("POST", "/products", clProduct("CL Tolak Parfum", "CLT", "100000"), tok, 201)
	other := g.do("POST", "/products", clProduct("CL Lain Parfum", "CLL", "100000"), tok, 201)
	g.unchanged("a refused SKU", func() {
		g.do("POST", "/products", clProduct("CL Dobel", "CLT", "100000"), tok, 409)
		g.do("PUT", "/products/"+other, clProduct("CL Lain Parfum", "CLT", "130000"), tok, 409)
	})
	g.unchanged("a stale bundle revision", func() {
		g.do("PUT", "/settings/bundles", `{"revision":999999,"standard":[{"size":"100ml","price":1000}],"linePrices":[]}`, tok, 409)
	})
}

func (g *clGate) pricesFailWhenTheLogFails(t *testing.T) {
	g.t = t
	_, tok := g.boss("CL Gagal Harga")
	product := g.do("POST", "/products", clProduct("CL Gagal Parfum", "CLG", "100000"), tok, 201)
	g.do("PUT", "/products/"+product+"/outlet-config", clConfig("110000"), tok, 200)
	promo := g.do("POST", "/promotions", clPromo("CL Gagal Promo", "10"), tok, 201)
	code := g.do("POST", "/discount-codes", clCode("CLGAGAL", ""), tok, 201)
	group := g.do("POST", "/price-groups", `{"name":"CL Gagal Kelompok"}`, tok, 201)
	customer := g.do("POST", "/customers", `{"name":"CL Gagal Pelanggan","phone":"081234500066"}`, tok, 201)
	rev := g.one(`SELECT revision::text FROM bundle_price_revision`)
	state := func() string {
		return g.one(`SELECT md5(concat_ws('|',
			(SELECT string_agg(concat_ws(',', name, is_active), ';' ORDER BY id) FROM products),
			(SELECT string_agg(concat_ws(',', size, price, sku), ';' ORDER BY id) FROM product_variants),
			(SELECT string_agg(concat_ws(',', outlet_id, product_id, variant_size, price), ';' ORDER BY outlet_id, product_id, variant_size) FROM outlet_variant_price),
			(SELECT string_agg(concat_ws(',', outlet_id, product_id, variant_size, available), ';' ORDER BY outlet_id, product_id, variant_size) FROM outlet_variant_stock),
			(SELECT string_agg(concat_ws(',', name, value), ';' ORDER BY id) FROM promotions),
			(SELECT string_agg(concat_ws(',', code, value, is_active), ';' ORDER BY id) FROM discount_codes),
			(SELECT string_agg(name, ';' ORDER BY id) FROM price_groups),
			(SELECT string_agg(concat_ws(',', group_id, line, size, price), ';' ORDER BY group_id, line, size) FROM bundle_prices),
			(SELECT revision::text FROM bundle_price_revision),
			(SELECT string_agg(concat_ws(',', name, phone, deleted_at), ';' ORDER BY id) FROM customers)))`)
	}
	before := state()
	g.exec(`ALTER TABLE change_log RENAME TO change_log_off`)
	defer g.exec(`ALTER TABLE IF EXISTS change_log_off RENAME TO change_log`)

	for _, c := range []struct{ method, path, body string }{
		{"POST", "/products", clProduct("CL Gagal Baru", "CLGB", "100000")},
		{"PUT", "/products/" + product, clProduct("CL Gagal Parfum", "CLG", "130000")},
		{"PUT", "/products/" + product + "/outlet-config", clConfig("111000")},
		{"DELETE", "/products/" + product, ""},
		{"POST", "/promotions", clPromo("CL Gagal Baru", "10")},
		{"PUT", "/promotions/" + promo, clPromo("CL Gagal Promo", "20")},
		{"DELETE", "/promotions/" + promo, ""},
		{"POST", "/discount-codes", clCode("CLGAGALBARU", "")},
		{"POST", "/discount-codes/batch", `{"count":3,"prefix":"CLGB","suffixLength":6,"type":"percentage","value":5,"isActive":true}`},
		{"PUT", "/discount-codes/" + code, clCode("CLGAGAL", `,"usageLimit":9`)},
		{"DELETE", "/discount-codes/" + code, ""},
		{"POST", "/price-groups", `{"name":"CL Gagal Dua"}`},
		{"PUT", "/price-groups/" + group, `{"name":"CL Gagal Ganti"}`},
		{"DELETE", "/price-groups/" + group, ""},
		{"PUT", "/settings/bundles", `{"revision":` + rev + `,"standard":[{"size":"100ml","price":77000}],"linePrices":[]}`},
		{"DELETE", "/customers/" + customer, ""},
	} {
		if w := g.call(c.method, c.path, c.body, tok); w.Code < 400 {
			t.Errorf("%s %s: %d although the row cannot be written", c.method, c.path, w.Code)
		}
		if after := state(); after != before {
			t.Fatalf("%s %s changed data without a row", c.method, c.path)
		}
	}
}

// waitForLock returns once another connection waits for a row lock.
func (g *clGate) waitForLock() {
	g.t.Helper()
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		if g.one(`SELECT count(*)::text FROM pg_stat_activity
			WHERE datname = current_database() AND wait_event_type = 'Lock'`) != "0" {
			return
		}
		if time.Now().After(deadline) {
			g.t.Fatal("the second save never waited for the first")
		}
	}
}

// A save that waits for another one logs the price that one left, not the one before the wait; the
// same for a delete.
func (g *clGate) twoPriceSavesAtOnce(t *testing.T) {
	g.t = t
	_, tok := g.boss("CL Antre Harga")
	product := g.do("POST", "/products", clProduct("CL Antre Parfum", "CLA", "100000"), tok, 201)
	g.do("PUT", "/products/"+product+"/outlet-config", clConfig("110000"), tok, 200)
	promo := g.do("POST", "/promotions", clPromo("CL Antre Promo", "10"), tok, 201)
	code := g.do("POST", "/discount-codes", clCode("CLANTRE", ""), tok, 201)
	const (
		holdProduct = `SELECT 1 FROM products WHERE id=$1 FOR NO KEY UPDATE`
		holdPromo   = `SELECT 1 FROM promotions WHERE id=$1 FOR NO KEY UPDATE`
		holdCode    = `SELECT 1 FROM discount_codes WHERE id=$1 FOR NO KEY UPDATE`
		linkCode    = `INSERT INTO discount_codes(code,type,value,promotion_id) VALUES('CLANTRE2','percentage',10,$1)`
	)
	for _, c := range []struct {
		method, typ, id, path, body string
		holder                      []string // run in a transaction that commits while the request waits
		want                        []string
	}{
		{"PUT", "product", product, "/products/" + product, clProduct("CL Antre Parfum", "CLA", "130000"),
			[]string{holdProduct, `UPDATE product_variants SET price=125000 WHERE product_id=$1 AND size='50ml'`},
			[]string{"price[50ml] 125000>130000"}},
		{"PUT", "outlet_price", product, "/products/" + product + "/outlet-config", clConfig("130000"),
			[]string{holdProduct, `UPDATE outlet_variant_price SET price=125000 WHERE product_id=$1 AND outlet_id='` + clOutletA + `'`},
			[]string{"price[" + clLabelA + " · 50ml] 125000>130000"}},
		{"PUT", "promotion", promo, "/promotions/" + promo, clPromo("CL Antre Promo", "20"),
			[]string{holdPromo, `UPDATE promotions SET value=12 WHERE id=$1`},
			[]string{"value[] 12>20"}},
		// Without a customer: the lock of the change log is then the first one on the code.
		{"PUT", "discount_code", code, "/discount-codes/" + code, strings.Replace(clCode("CLANTRE", ""), `"value":10`, `"value":20`, 1),
			[]string{holdCode, `UPDATE discount_codes SET value=12 WHERE id=$1`},
			[]string{"value[] 12>20"}},
		{"DELETE", "discount_code", code, "/discount-codes/" + code, "",
			[]string{holdCode, `UPDATE discount_codes SET value=14 WHERE id=$1`},
			[]string{"value[] 14>"}},
		{"DELETE", "promotion", promo, "/promotions/" + promo, "",
			[]string{holdPromo, `UPDATE promotions SET value=25 WHERE id=$1`, linkCode},
			[]string{"value[] 25>", "linkedCodes[] 1>"}},
	} {
		holder, err := g.pool.Begin(g.ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = holder.Rollback(g.ctx) }()
		for _, sql := range c.holder {
			if _, err := holder.Exec(g.ctx, sql, c.id); err != nil {
				t.Fatal(err)
			}
		}
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { done <- g.call(c.method, c.path, c.body, tok) }()
		g.waitForLock()
		if err := holder.Commit(g.ctx); err != nil {
			t.Fatal(err)
		}
		if w := <-done; w.Code != http.StatusOK {
			t.Fatalf("%s %s: %d %s", c.method, c.path, w.Code, w.Body)
		}
		action := "updated"
		if c.method == "DELETE" {
			action = "deleted"
		}
		rows := g.typed(c.id, c.typ)
		g.has(rows[len(rows)-1], action, c.want...)
	}
}

func (g *clGate) bulkCodesIsOneRow(t *testing.T) {
	g.t = t
	boss, tok := g.boss("CL Massal")
	batch := func(prefix, key string, count string) {
		t.Helper()
		body := `{"count":` + count + `,"prefix":"` + prefix + `","suffixLength":6,"type":"percentage","value":5,"isActive":true,"usageLimit":1}`
		r := httptest.NewRequest(http.MethodPost, "/api/v1/discount-codes/batch", strings.NewReader(body))
		r.RemoteAddr = "192.0.2.1:4321"
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Authorization", "Bearer "+tok)
		if key != "" {
			r.Header.Set("Idempotency-Key", key)
		}
		w := httptest.NewRecorder()
		g.srv.ServeHTTP(w, r)
		if w.Code >= 300 {
			t.Fatalf("batch %s: %d %s", prefix, w.Code, w.Body)
		}
	}
	check := func(prefix, count string) {
		t.Helper()
		r := g.newest("discount_code")
		g.has(r, "bulk_created", "count[] >"+count, "value[] >5", "usageLimit[] >1", "type[] >percentage")
		if r.Label != prefix || r.EntityID != "" || r.ActorID != boss {
			t.Errorf("bulk row: %+v", r)
		}
		for _, l := range r.lines() {
			if strings.HasPrefix(l, "code[") {
				t.Errorf("the bulk row holds a code: %q", l)
			}
		}
	}
	rows := func() string { return g.one(`SELECT count(*)::text FROM change_log WHERE action='bulk_created'`) }

	batch("CLMA", "", "200")
	check("CLMA", "200")
	batch("CLMB", "cl-batch-1", "3")
	batch("CLMB", "cl-batch-1", "3")
	check("CLMB", "3")
	if n := rows(); n != "2" {
		t.Errorf("bulk rows = %s, want 2: one per batch, none for a replay", n)
	}
}

// holding returns how many rows of the whole log, read as text, hold s.
func (g *clGate) holding(s string) string {
	g.t.Helper()
	return g.one(`SELECT count(*)::text FROM change_log c WHERE strpos(lower(c::text), lower($1)) > 0`, s)
}

// assignedBefore is a code that was the customer's before there was a log, with one later change that
// does not name the customer.
func (g *clGate) assignedBefore(code, customer, tok string) string {
	g.t.Helper()
	id := g.one(`INSERT INTO discount_codes(code,type,value,customer_id)
		VALUES($1,'percentage',10,$2) RETURNING id::text`, code, customer)
	g.do("PUT", "/discount-codes/"+id, clCode(code, `,"customerId":"`+customer+`","usageLimit":5`), tok, 200)
	rows := g.rows(id)
	if len(rows) != 1 || rows[0].Label != code || strings.Contains(strings.Join(rows[0].lines(), "|"), "customerId") {
		g.t.Fatalf("rows of a code assigned before the log: %+v", rows)
	}
	return id
}

// assign creates a public code and then gives it to a customer.
func (g *clGate) assign(code, customer, tok string) string {
	g.t.Helper()
	id := g.do("POST", "/discount-codes", clCode(code, ""), tok, 201)
	g.do("PUT", "/discount-codes/"+id, clCode(code, `,"customerId":"`+customer+`"`), tok, 200)
	return id
}

func (g *clGate) customerDelete(t *testing.T) {
	g.t = t
	boss, tok := g.boss("CL Hapus")
	customer := g.do("POST", "/customers", `{"name":"Ani Rahasia","phone":"081234500077"}`, tok, 201)
	renamed := g.assign("CLANI10", customer, tok)
	g.do("PUT", "/discount-codes/"+renamed, clCode("CLANI11", `,"customerId":"`+customer+`"`), tok, 200)
	unassigned := g.assign("CLANI20", customer, tok)
	g.do("PUT", "/discount-codes/"+unassigned, clCode("CLANI20", ""), tok, 200)
	deleted := g.assign("CLANI30", customer, tok)
	g.do("DELETE", "/discount-codes/"+deleted, "", tok, 200)
	dup := g.do("POST", "/customers", `{"name":"Ani Ganda","phone":"081234500078"}`, tok, 201)
	merged := g.assign("CLANI40", dup, tok)
	g.exec(`UPDATE customers SET merged_into=$2 WHERE id=$1`, dup, customer)
	before := g.assignedBefore("CLANI50", customer, tok)
	// A batch of one is that one code, and its prefix can name the person.
	g.do("POST", "/discount-codes/batch", `{"count":1,"prefix":"CLANI6","suffixLength":6,"type":"percentage","value":10,"isActive":true}`, tok, 200)
	single := g.one(`SELECT id::text FROM discount_codes WHERE code LIKE 'CLANI6%'`)
	g.do("PUT", "/discount-codes/"+single,
		clCode(g.one(`SELECT code FROM discount_codes WHERE id=$1`, single), `,"customerId":"`+customer+`"`), tok, 200)
	other := g.do("POST", "/discount-codes", clCode("CLTETAP", ""), tok, 201)

	g.do("DELETE", "/customers/"+customer, "", tok, 200)
	r := g.last(customer, 1)
	g.expect(r, "user", boss, "CL Hapus", "customer", "deleted", "", "mergedRecords[] 1>")
	for _, s := range []string{"CLANI", "Ani Rahasia", "Ani Ganda", "081234500077", "081234500078"} {
		if n := g.holding(s); n != "0" {
			t.Errorf("%s rows still hold %q", n, s)
		}
	}
	for _, id := range []string{renamed, unassigned, deleted, merged, before, single} {
		for _, row := range g.rows(id) {
			if row.Label != "" || row.Count != 0 || len(row.Changes) != 0 {
				t.Errorf("row kept after the customer was deleted: %+v", row)
			}
		}
	}
	if row := g.last(other, 1); row.Label != "CLTETAP" || row.Count == 0 {
		t.Errorf("another code was emptied: %+v", row)
	}
	g.unchanged("deleting a customer that is gone", func() { g.do("DELETE", "/customers/"+customer, "", tok, 404) })

	// A customer without merged records has no such line.
	alone := g.do("POST", "/customers", `{"name":"Ani Sendiri","phone":"081234500079"}`, tok, 201)
	g.do("DELETE", "/customers/"+alone, "", tok, 200)
	g.expect(g.last(alone, 1), "user", boss, "CL Hapus", "customer", "deleted", "")
}

// A server that does not write the log can delete a customer; the start-up clean-up catches up.
func (g *clGate) customerDeleteWithoutTheLog(t *testing.T) {
	g.t = t
	_, tok := g.boss("CL Susul")
	gone := g.do("POST", "/customers", `{"name":"Susul Hilang","phone":"081234500055"}`, tok, 201)
	stays := g.do("POST", "/customers", `{"name":"Susul Tetap","phone":"081234500056"}`, tok, 201)
	retired := g.assign("CLSUSUL1", gone, tok)
	freed := g.assign("CLSUSUL2", gone, tok)
	g.do("PUT", "/discount-codes/"+freed, clCode("CLSUSUL2", ""), tok, 200)
	kept := g.assign("CLSIMPAN", stays, tok)
	before := g.assignedBefore("CLSUSUL3", gone, tok)
	g.exec(`UPDATE discount_codes SET retired_code_hash='synthetic', code='deleted-' || id::text, is_active=false WHERE id=$1`, retired)
	g.exec(`UPDATE customers SET name='Pelanggan dihapus', phone='', deleted_at=now() WHERE id=$1`, gone)

	n, err := changelog.ForgetDeletedCustomers(g.ctx, g.pool)
	if err != nil || n == 0 {
		t.Fatalf("clean-up = %d, %v", n, err)
	}
	if left := g.holding("CLSUSUL"); left != "0" {
		t.Errorf("%s rows still hold the codes", left)
	}
	for _, id := range []string{retired, freed, before} {
		for _, row := range g.rows(id) {
			if row.Label != "" || row.Count != 0 || len(row.Changes) != 0 {
				t.Errorf("row kept: %+v", row)
			}
		}
	}
	if row := g.last(kept, 2); row.Label != "CLSIMPAN" || row.Count == 0 {
		t.Errorf("a live customer's code was emptied: %+v", row)
	}
	if n, err = changelog.ForgetDeletedCustomers(g.ctx, g.pool); err != nil || n != 0 {
		t.Errorf("second clean-up = %d, %v; want nothing left to empty", n, err)
	}
}

// A sale with a code from a tablet is stored as always and writes nothing into the log.
func (g *clGate) saleWritesNothing(t *testing.T) {
	g.t = t
	_, tok := g.boss("CL Jual")
	product := g.do("POST", "/products", clProduct("CL Jual Parfum", "CLJ", "100000"), tok, 201)
	code := g.do("POST", "/discount-codes", clCode("CLJUAL", ""), tok, 201)
	cashier, err := g.store.CreateUser(g.ctx, "cl-kasir@example.test", clPW, "CL Kasir Jual", "cashier",
		clOutletA, []string{"create_order"}, []string{clOutletA}, false)
	if err != nil {
		t.Fatal(err)
	}
	access, _ := g.login("cl-kasir@example.test", clPW)
	const order, device = "00000000-0000-4000-8c00-0000000000f1", "00000000-0000-4000-8c00-0000000000f2"
	body, err := json.Marshal(map[string]any{"items": []any{map[string]any{
		"type": "order", "idempotencyKey": device + ":" + order,
		"payload": map[string]any{"orderUuid": order, "deviceId": device, "paymentMethod": "cash", "amountPaid": 90000,
			"discountCode": "CLJUAL", "items": []any{map[string]any{"productId": product, "productName": "CL Jual Parfum",
				"variantSize": "50ml", "price": 100000, "quantity": 1, "subtotal": 100000}}},
		"envelope": map[string]any{"v": 1, "outletId": clOutletA, "userId": cashier, "deviceId": device,
			"capturedAt": time.Now().UTC().Format(time.RFC3339Nano), "offlineMs": time.Hour.Milliseconds()},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	g.unchanged("a sale with a code", func() {
		w := g.call("POST", "/sync/batch", string(body), access)
		var out struct {
			Data struct{ Results []struct{ Status string } }
		}
		if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 200 ||
			len(out.Data.Results) != 1 || out.Data.Results[0].Status != "ok" {
			t.Fatalf("batch: %d %s", w.Code, w.Body)
		}
	})
	if got := g.one(`SELECT concat_ws('|', o.total::text, d.usage_count) FROM orders o, discount_codes d
		WHERE o.order_uuid=$1 AND d.id=$2`, order, code); got != "90000.00|1" {
		t.Errorf("sale and code use = %q", got)
	}
}
