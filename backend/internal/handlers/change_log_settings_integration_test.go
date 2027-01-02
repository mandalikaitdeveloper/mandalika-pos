package handlers_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/mandalika/pos-backend/internal/changelog"
	"github.com/mandalika/pos-backend/internal/poslayout"
)

// Settings, outlets, templates, layouts, the pilot outlet and the CSV imports in the change log, and
// the check that somebody decided about every column (gate CL).

// data is the data member of an answer.
func (g *clGate) data(w *httptest.ResponseRecorder, into any) {
	g.t.Helper()
	env := struct{ Data any }{Data: into}
	if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil {
		g.t.Fatalf("answer %d %s: %v", w.Code, w.Body, err)
	}
}

// appSettings is the settings as the API shows them: what a save sends back.
func (g *clGate) appSettings(tok string) map[string]any {
	g.t.Helper()
	m := map[string]any{}
	g.data(g.call("GET", "/settings/app", "", tok), &m)
	return m
}

func (g *clGate) saveSettings(tok string, set map[string]any) {
	g.t.Helper()
	m := g.appSettings(tok)
	for k, v := range set {
		m[k] = v
	}
	g.do("PUT", "/settings/app", clJSON(m), tok, 200)
}

func clJSON(v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(raw)
}

// receiptPage reads the receipt page texts and their version; this answer has no data wrapper.
func (g *clGate) receiptPage(tok string) (text map[string]any, version int) {
	g.t.Helper()
	w := g.call("GET", "/settings/receipt-page", "", tok)
	var page struct {
		Text    map[string]any
		Version int
	}
	if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil || page.Text == nil {
		g.t.Fatalf("receipt page: %d %s", w.Code, w.Body)
	}
	return page.Text, page.Version
}

// savePage saves the receipt page texts with one field changed, on the given version.
func (g *clGate) savePage(tok, submit string, stale bool, want int) {
	g.t.Helper()
	text, version := g.receiptPage(tok)
	text["submitLabel"] = submit
	if stale {
		version--
	}
	g.do("PUT", "/settings/receipt-page", clJSON(map[string]any{"text": text, "version": version}), tok, want)
}

func (g *clGate) settingsFromThreePlaces(t *testing.T) {
	g.t = t
	boss, tok := g.boss("CL Atur")
	// The first save writes down what the form shows; the next ones change one thing.
	g.saveSettings(tok, map[string]any{"taxRate": 10})
	g.unchanged("the same settings again", func() { g.saveSettings(tok, nil) })

	g.saveSettings(tok, map[string]any{"taxRate": 11, "voidWindowDays": 5})
	g.expect(g.newest("settings"), "user", boss, "CL Atur", "settings", "updated", "",
		"taxRate[] 10>11", "voidWindowDays[] 7>5")

	g.saveSettings(tok, map[string]any{"inventoryApprovalRequired": true})
	g.expect(g.newest("settings"), "user", boss, "CL Atur", "settings", "updated", "",
		"inventoryApprovalRequired[] false>true")
	g.saveSettings(tok, map[string]any{"inventoryApprovalRequired": false})

	wa := func() { g.do("PUT", "/settings/wa-receipt-template", `{"template":"Halo {tautan}"}`, tok, 200) }
	wa()
	g.expect(g.newest("settings"), "user", boss, "CL Atur", "settings", "updated", "",
		"waReceiptTemplate[] >Halo {tautan}")
	g.unchanged("the same WhatsApp text", wa)

	g.savePage(tok, "Kirim", false, 200)
	g.expect(g.newest("settings"), "user", boss, "CL Atur", "settings", "updated", "",
		"receiptPage[submitLabel] Kirim penilaian>Kirim")
	g.unchanged("the same receipt page", func() { g.savePage(tok, "Kirim", false, 200) })
	g.unchanged("a stale receipt page", func() { g.savePage(tok, "Basi", true, 409) })

	g.unchanged("a refused setting", func() {
		m := g.appSettings(tok)
		m["voidWindowDays"] = 99
		if w := g.call("PUT", "/settings/app", clJSON(m), tok); w.Code < 400 {
			t.Errorf("99 days accepted: %d", w.Code)
		}
	})
}

// Every setting is logged under its own name: each column is changed alone, and nothing else may show.
func (g *clGate) eachSettingUnderItsOwnName(t *testing.T) {
	g.t = t
	cases := map[string]struct{ value, field, key string }{
		"tax_enabled":                 {"NOT tax_enabled", "taxEnabled", ""},
		"tax_rate":                    {"tax_rate + 1", "taxRate", ""},
		"rounding_enabled":            {"NOT rounding_enabled", "roundingEnabled", ""},
		"rounding_type":               {"rounding_type || 'x'", "roundingType", ""},
		"rounding_amount":             {"COALESCE(rounding_amount, 0) + 1", "roundingAmount", ""},
		"rounding_direction":          {"COALESCE(rounding_direction, '') || 'x'", "roundingDirection", ""},
		"rounding_apply_to_tax":       {"NOT COALESCE(rounding_apply_to_tax, false)", "roundingApplyToTax", ""},
		"auto_open_shift":             {"NOT auto_open_shift", "autoOpenShift", ""},
		"allow_negative_stock":        {"NOT allow_negative_stock", "allowNegativeStock", ""},
		"payment_methods":             {`payment_methods || '[{"id":"uji","name":"Uji"}]'::jsonb`, "paymentMethods", "uji · name"},
		"receipt":                     {`receipt || '{"uji":1}'::jsonb`, "receipt", "uji"},
		"receive_approver_roles":      {"array_append(receive_approver_roles, 'uji')", "receiveApproverRoles", ""},
		"documents_logo_url":          {"COALESCE(documents_logo_url, '') || 'x'", "documents", "logoUrl"},
		"documents_brand_name":        {"COALESCE(documents_brand_name, '') || 'x'", "documents", "brandName"},
		"documents_address_lines":     {"COALESCE(documents_address_lines, '') || 'x'", "documents", "addressLines"},
		"documents_phone":             {"COALESCE(documents_phone, '') || 'x'", "documents", "phone"},
		"documents_npwp":              {"COALESCE(documents_npwp, '') || 'x'", "documents", "npwp"},
		"recipes_enabled":             {"NOT recipes_enabled", "recipesEnabled", ""},
		"split_tender_enabled":        {"NOT split_tender_enabled", "splitTenderEnabled", ""},
		"void_window_days":            {"CASE void_window_days WHEN 1 THEN 2 ELSE 1 END", "voidWindowDays", ""},
		"login_history_days":          {"CASE login_history_days WHEN 30 THEN 31 ELSE 30 END", "loginHistoryDays", ""},
		"dead_stock_days":             {"CASE dead_stock_days WHEN 7 THEN 8 ELSE 7 END", "deadStockDays", ""},
		"lead_time_days":              {"CASE lead_time_days WHEN 1 THEN 2 ELSE 1 END", "leadTimeDays", ""},
		"cover_days":                  {"CASE cover_days WHEN 1 THEN 2 ELSE 1 END", "coverDays", ""},
		"safety_days":                 {"CASE safety_days WHEN 0 THEN 1 ELSE 0 END", "safetyDays", ""},
		"inventory_approval_required": {"NOT inventory_approval_required", "inventoryApprovalRequired", ""},
		"wa_receipt_template":         {"'Uji {tautan}'", "waReceiptTemplate", ""},
		"receipt_page":                {`'{"submitLabel":"Uji"}'::jsonb`, "receiptPage", "submitLabel"},
	}
	for _, column := range changelog.Columns["app_settings"] {
		if _, ok := cases[column]; !ok {
			t.Errorf("app_settings.%s: add it to this test", column)
		}
	}
	rollback := errors.New("rollback")
	for column, c := range cases {
		err := pgx.BeginFunc(g.ctx, g.pool, func(tx pgx.Tx) error {
			tracked, err := changelog.Begin(g.ctx, tx, changelog.Settings, "")
			if err != nil {
				return err
			}
			if _, err := tx.Exec(g.ctx, `UPDATE app_settings SET `+column+` = `+c.value+` WHERE id = 1`); err != nil {
				return err
			}
			if err := tracked.Done(g.ctx, tx); err != nil {
				return err
			}
			var raw []byte
			if err := tx.QueryRow(g.ctx, `SELECT changes FROM change_log WHERE occurred_at > now()`).Scan(&raw); err != nil {
				return err
			}
			var changes []changelog.Change
			if err := json.Unmarshal(raw, &changes); err != nil {
				return err
			}
			named := false
			for _, ch := range changes {
				key := ""
				if ch.Key != nil {
					key = *ch.Key
				}
				if ch.Field != c.field {
					t.Errorf("%s: also logged as %s", column, ch.Field)
				}
				named = named || ch.Field == c.field && key == c.key
			}
			if !named {
				t.Errorf("%s: no line %s[%s] in %s", column, c.field, c.key, raw)
			}
			return rollback
		})
		if !errors.Is(err, rollback) {
			t.Errorf("%s: %v", column, err)
		}
	}
}

func clRule(name string) string {
	return `{"name":"` + name + `","type":"always_on","trigger":"double_date","rewardType":"set_points","rewardValue":5,"isActive":true}`
}

func (g *clGate) loyaltyAndOutlets(t *testing.T) {
	g.t = t
	boss, tok := g.boss("CL Cabang")

	settings := `{"enabled":true,"tierEnabled":false,"pointsPerThousand":2,"redemptionRate":100}`
	g.exec(`UPDATE loyalty_settings SET enabled=false, tier_enabled=false, points_per_thousand=1, redemption_rate=100`)
	g.do("PUT", "/settings/loyalty", settings, tok, 200)
	g.expect(g.newest("loyalty"), "user", boss, "CL Cabang", "loyalty", "updated", "",
		"enabled[] false>true", "pointsPerThousand[] 1>2")
	g.unchanged("the same loyalty settings", func() { g.do("PUT", "/settings/loyalty", settings, tok, 200) })

	rule := g.do("POST", "/loyalty-conditions", clRule("CL Aturan Baru"), tok, 201)
	g.has(g.last(rule, 1), "created", "name[] >CL Aturan Baru", "rewardValue[] >5")
	g.do("PUT", "/loyalty-conditions/"+rule, clRule("CL Aturan Ganti"), tok, 200)
	g.expect(g.last(rule, 2), "user", boss, "CL Cabang", "loyalty", "updated", "CL Aturan Ganti",
		"name[] CL Aturan Baru>CL Aturan Ganti")
	g.unchanged("the same rule", func() { g.do("PUT", "/loyalty-conditions/"+rule, clRule("CL Aturan Ganti"), tok, 200) })
	g.do("DELETE", "/loyalty-conditions/"+rule, "", tok, 200)
	g.has(g.last(rule, 3), "deleted", "name[] CL Aturan Ganti>")

	outlet := g.do("POST", "/outlets", `{"name":"CL Tiga","code":"CL3","isActive":true}`, tok, 201)
	g.has(g.last(outlet, 1), "created", "name[] >CL Tiga", "code[] >CL3", "isActive[] >true")
	body := `{"name":"CL Tiga","code":"CL3","address":"Jalan Satu","isActive":true}`
	g.do("PUT", "/outlets/"+outlet, body, tok, 200)
	g.expect(g.last(outlet, 2), "user", boss, "CL Cabang", "outlet", "updated", "CL Tiga", "address[] >Jalan Satu")
	g.unchanged("the same outlet", func() { g.do("PUT", "/outlets/"+outlet, body, tok, 200) })
	g.unchanged("a code already in use", func() {
		for _, c := range [][2]string{{"POST", "/outlets"}, {"PUT", "/outlets/" + outlet}} {
			if w := g.call(c[0], c[1], `{"name":"CL Dobel","code":"CL1","isActive":true}`, tok); w.Code < 400 {
				t.Errorf("%s: a second outlet with code CL1 accepted: %d", c[0], w.Code)
			}
		}
	})
	g.exec(`UPDATE outlets SET is_active=false WHERE id=$1`, outlet)
}

// A warehouse logs its create, rename, switch off and delete; a refused change logs nothing.
func (g *clGate) warehouses(t *testing.T) {
	g.t = t
	boss, tok := g.boss("CL Gudang")

	body := `{"name":"CL Pusat","code":"CLW1","phone":"0800-111","logoUrl":"https://example.invalid/clw.png","isActive":true}`
	id := g.do("POST", "/warehouses", body, tok, 201)
	g.has(g.last(id, 1), "created", "name[] >CL Pusat", "code[] >CLW1", "phone[] >0800-111",
		"logoUrl[] >https://example.invalid/clw.png", "isActive[] >true")
	renamed := `{"name":"CL Pusat Baru","code":"CLW1","address":"Jalan Dua","phone":"0800-111",` +
		`"logoUrl":"https://example.invalid/clw.png","isActive":true}`
	g.do("PUT", "/warehouses/"+id, renamed, tok, 200)
	g.expect(g.last(id, 2), "user", boss, "CL Gudang", "warehouse", "updated", "CL Pusat Baru",
		"address[] >Jalan Dua", "name[] CL Pusat>CL Pusat Baru")
	g.unchanged("the same warehouse", func() { g.do("PUT", "/warehouses/"+id, renamed, tok, 200) })
	g.do("PUT", "/warehouses/"+id, strings.Replace(renamed, `"isActive":true`, `"isActive":false`, 1), tok, 200)
	g.expect(g.last(id, 3), "user", boss, "CL Gudang", "warehouse", "updated", "CL Pusat Baru", "isActive[] true>false")

	product := g.one(`INSERT INTO products(name) VALUES('CL Parfum Gudang') RETURNING id::text`)
	g.exec(`INSERT INTO warehouse_variant_stock(warehouse_id,product_id,variant_size,stock) VALUES($1,$2,'50ml',3)`, id, product)
	g.unchanged("a delete of a stocked warehouse", func() { g.do("DELETE", "/warehouses/"+id, "", tok, 409) })
	g.exec(`DELETE FROM warehouse_variant_stock WHERE warehouse_id=$1`, id)
	g.do("DELETE", "/warehouses/"+id, "", tok, 200)
	g.has(g.last(id, 4), "deleted", "name[] CL Pusat Baru>", "code[] CLW1>")
	g.unchanged("a delete of a warehouse that is gone", func() { g.do("DELETE", "/warehouses/"+id, "", tok, 404) })
	g.unchanged("an update of a warehouse that is gone", func() { g.do("PUT", "/warehouses/"+id, body, tok, 404) })
}

const clBlocks = `[{"id":"i","type":"items","enabled":true},{"id":"o","type":"totals","enabled":true},` +
	`{"id":"p","type":"payment","enabled":true}]`

func clTemplate(name string, width int, version int) string {
	return fmt.Sprintf(`{"name":%q,"paperWidth":%d,"version":%d,"blocks":%s}`, name, width, version, clBlocks)
}

func clLayout(name string, showStock bool, version int) string {
	cfg := poslayout.Standar()
	cfg.ShowStock = showStock
	return clJSON(map[string]any{"name": name, "config": cfg, "version": version})
}

func (g *clGate) templatesAndLayouts(t *testing.T) {
	g.t = t
	boss, tok := g.boss("CL Tampilan")
	for _, c := range []struct {
		typ, path, idKey      string
		first, renamed, other string
		changed               string // the field the third save changes, besides nothing else
	}{
		{"receipt_template", "/receipt-templates", "templateId",
			clTemplate("CL Struk A", 58, 1), clTemplate("CL Struk B", 58, 1), clTemplate("CL Struk B", 80, 2), "paperWidth[] 58>80"},
		{"pos_layout", "/pos-layouts", "layoutId",
			clLayout("CL Tata A", false, 1), clLayout("CL Tata B", false, 1), clLayout("CL Tata B", true, 2), "content[] "},
	} {
		oldName, newName := "CL Struk A", "CL Struk B"
		if c.typ == "pos_layout" {
			oldName, newName = "CL Tata A", "CL Tata B"
		}
		id := g.do("POST", c.path, c.first, tok, 201)
		g.has(g.last(id, 1), "created", "name[] >"+oldName, "isDefault[] >false")
		g.do("PUT", c.path+"/"+id, c.renamed, tok, 200)
		g.expect(g.last(id, 2), "user", boss, "CL Tampilan", c.typ, "updated", newName, "name[] "+oldName+">"+newName)
		g.unchanged("a stale "+c.typ, func() { g.do("PUT", c.path+"/"+id, c.first, tok, 409) })
		g.do("PUT", c.path+"/"+id, c.other, tok, 200)
		third := g.last(id, 3)
		if len(third.Changes) != 1 || !strings.HasPrefix(third.lines()[0], c.changed) {
			t.Errorf("%s third save: %q, want only %q", c.typ, third.lines(), c.changed)
		}

		assign := func(body string) { g.do("PUT", c.path+"/assign", body, tok, 200) }
		to := `{"` + c.idKey + `":"` + id + `","outletIds":["` + clOutletA + `"]}`
		assign(to)
		g.expect(g.newest(c.typ), "user", boss, "CL Tampilan", c.typ, "assigned", "",
			"outlet["+clLabelA+"] >"+newName)
		g.unchanged("the same assignment", func() { assign(to) })
		g.unchanged("deleting a "+c.typ+" in use", func() { g.do("DELETE", c.path+"/"+id, "", tok, 409) })
		assign(`{"outletIds":["` + clOutletA + `"]}`)
		g.expect(g.newest(c.typ), "user", boss, "CL Tampilan", c.typ, "assigned", "",
			"outlet["+clLabelA+"] "+newName+">")
		g.do("DELETE", c.path+"/"+id, "", tok, 200)
		g.has(g.last(id, 4), "deleted", "name[] "+newName+">")

		// The default is no assignment, whatever it is called; another record called "Standar" is one.
		create := func(name string) string {
			body := clTemplate(name, 58, 1)
			if c.typ == "pos_layout" {
				body = clLayout(name, false, 1)
			}
			return g.do("POST", c.path, body, tok, 201)
		}
		table := c.typ + "s"
		fallback, plain := create("CL Bawaan"), create("Standar")
		g.exec(`UPDATE `+table+` SET is_default = (id = $1)`, fallback)
		to = `{"` + c.idKey + `":"` + plain + `","outletIds":["` + clOutletA + `"]}`
		assign(to)
		g.expect(g.newest(c.typ), "user", boss, "CL Tampilan", c.typ, "assigned", "",
			"outlet["+clLabelA+"] >Standar")
		assign(`{"` + c.idKey + `":"` + fallback + `","outletIds":["` + clOutletA + `"]}`)
		g.expect(g.newest(c.typ), "user", boss, "CL Tampilan", c.typ, "assigned", "",
			"outlet["+clLabelA+"] Standar>")

		// An outlet created while an assignment waits is not part of that assignment.
		holder, err := g.pool.Begin(g.ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = holder.Rollback(g.ctx) }()
		for _, sql := range []string{
			`SELECT 1 FROM outlets WHERE id='` + clOutletA + `' FOR UPDATE`,
			`INSERT INTO outlets(name,code,is_active) VALUES('CL Sisip','CL6',false)`,
		} {
			if _, err := holder.Exec(g.ctx, sql); err != nil {
				t.Fatal(err)
			}
		}
		done := make(chan *httptest.ResponseRecorder, 1)
		go func() { done <- g.call("PUT", c.path+"/assign", to, tok) }()
		g.waitForLock()
		if err := holder.Commit(g.ctx); err != nil {
			t.Fatal(err)
		}
		if w := <-done; w.Code != http.StatusOK {
			t.Fatalf("assign behind a new outlet: %d %s", w.Code, w.Body)
		}
		g.expect(g.newest(c.typ), "user", boss, "CL Tampilan", c.typ, "assigned", "",
			"outlet["+clLabelA+"] >Standar")
		assign(`{"outletIds":["` + clOutletA + `"]}`)
		g.exec(`UPDATE ` + table + ` SET is_default = false`)
		g.exec(`DELETE FROM `+table+` WHERE id = ANY($1::uuid[])`, []string{fallback, plain})
		g.exec(`DELETE FROM content_versions WHERE outlet_id IN (SELECT id FROM outlets WHERE code='CL6')`)
		g.exec(`DELETE FROM outlets WHERE code='CL6'`)
	}
}

func (g *clGate) pilotOutlet(t *testing.T) {
	g.t = t
	boss, tok := g.boss("CL Rilis")
	g.exec(`DELETE FROM ota_settings`)
	pilot := func(outlet string, want int) {
		g.do("PUT", "/ota/pilot-outlet", `{"outletId":"`+outlet+`"}`, tok, want)
	}
	pilot(clOutletA, 200)
	g.expect(g.newest("settings"), "user", boss, "CL Rilis", "settings", "updated", "", "pilotOutlet[] >"+clLabelA)
	g.unchanged("the same pilot outlet", func() { pilot(clOutletA, 200) })
	pilot(clOutletB, 200)
	g.expect(g.newest("settings"), "user", boss, "CL Rilis", "settings", "updated", "",
		"pilotOutlet[] "+clLabelA+">"+clLabelB)
	g.unchanged("an unknown outlet", func() { pilot("00000000-0000-4000-8c00-0000000000ff", 404) })
}

// A save of a single-record setting, or of an outlet or rule, that waits for another one logs the
// value that one left.
func (g *clGate) twoSettingsSavesAtOnce(t *testing.T) {
	g.t = t
	_, tok := g.boss("CL Antre Atur")
	g.saveSettings(tok, map[string]any{"taxRate": 10})
	outlet := g.do("POST", "/outlets", `{"name":"CL Antre Cabang","code":"CL4","isActive":false}`, tok, 201)
	rule := g.do("POST", "/loyalty-conditions", clRule("CL Antre Aturan"), tok, 201)
	store := g.do("POST", "/warehouses", `{"name":"CL Antre Gudang","code":"CLW2","isActive":true}`, tok, 201)
	settings := g.appSettings(tok)
	settings["taxRate"] = 12
	g.exec(`UPDATE loyalty_settings SET enabled=true, points_per_thousand=1, redemption_rate=100`)
	for _, c := range []struct {
		typ, id, method, path, body string
		holder                      []string // run in a transaction that commits while the request waits
		want                        string
	}{
		{"settings", "", "PUT", "/settings/app", clJSON(settings),
			[]string{`SELECT 1 FROM app_settings WHERE id=1 FOR NO KEY UPDATE`, `UPDATE app_settings SET tax_rate=7`},
			"taxRate[] 7>12"},
		{"settings", "", "PUT", "/settings/wa-receipt-template", `{"template":"Baru {tautan}"}`,
			[]string{`UPDATE app_settings SET wa_receipt_template='Lama {tautan}'`},
			"waReceiptTemplate[] Lama {tautan}>Baru {tautan}"},
		{"loyalty", "", "PUT", "/settings/loyalty", `{"enabled":true,"tierEnabled":false,"pointsPerThousand":3,"redemptionRate":100}`,
			[]string{`UPDATE loyalty_settings SET points_per_thousand=5`},
			"pointsPerThousand[] 5>3"},
		{"loyalty", rule, "PUT", "/loyalty-conditions/" + rule, clRule("CL Antre Aturan"),
			[]string{`UPDATE loyalty_conditions SET name='CL Sela' WHERE id='` + rule + `'`},
			"name[] CL Sela>CL Antre Aturan"},
		{"outlet", outlet, "PUT", "/outlets/" + outlet, `{"name":"CL Antre Cabang","code":"CL4","isActive":false}`,
			[]string{`UPDATE outlets SET name='CL Sela' WHERE id='` + outlet + `'`},
			"name[] CL Sela>CL Antre Cabang"},
		{"warehouse", store, "PUT", "/warehouses/" + store, `{"name":"CL Antre Gudang","code":"CLW2","isActive":true}`,
			[]string{`UPDATE warehouses SET name='CL Sela' WHERE id='` + store + `'`},
			"name[] CL Sela>CL Antre Gudang"},
	} {
		holder, err := g.pool.Begin(g.ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = holder.Rollback(g.ctx) }()
		for _, sql := range c.holder {
			if _, err := holder.Exec(g.ctx, sql); err != nil {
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
		r := g.newest(c.typ)
		if c.id != "" {
			rows := g.typed(c.id, c.typ)
			if len(rows) == 0 {
				t.Fatalf("%s %s: no row for the record", c.method, c.path)
			}
			r = rows[len(rows)-1]
		}
		g.has(r, "updated", c.want)
	}
}

func (g *clGate) settingsFailWhenTheLogFails(t *testing.T) {
	g.t = t
	_, tok := g.boss("CL Gagal Atur")
	rule := g.do("POST", "/loyalty-conditions", clRule("CL Gagal Aturan"), tok, 201)
	outlet := g.do("POST", "/outlets", `{"name":"CL Gagal Cabang","code":"CL5","isActive":false}`, tok, 201)
	tpl := g.do("POST", "/receipt-templates", clTemplate("CL Gagal Struk", 58, 1), tok, 201)
	store := g.do("POST", "/warehouses", `{"name":"CL Gagal Gudang","code":"CLW3","isActive":true}`, tok, 201)
	layout := g.do("POST", "/pos-layouts", clLayout("CL Gagal Tata", false, 1), tok, 201)
	settings := g.appSettings(tok)
	settings["taxRate"] = 3
	g.exec(`DELETE FROM ota_settings`)
	state := func() string {
		return g.one(`SELECT md5(concat_ws('|',
			(SELECT concat_ws(',', tax_rate, wa_receipt_template, receipt_page::text) FROM app_settings),
			(SELECT concat_ws(',', enabled, points_per_thousand) FROM loyalty_settings),
			(SELECT string_agg(concat_ws(',', name, reward_value), ';' ORDER BY id) FROM loyalty_conditions),
			(SELECT string_agg(concat_ws(',', name, code, address, is_active, receipt_template_id, pos_layout_id), ';' ORDER BY id) FROM outlets),
			(SELECT string_agg(concat_ws(',', name, paper_width, version), ';' ORDER BY id) FROM receipt_templates),
			(SELECT string_agg(concat_ws(',', name, version), ';' ORDER BY id) FROM pos_layouts),
			(SELECT string_agg(pilot_outlet_id::text, ';') FROM ota_settings),
			(SELECT string_agg(concat_ws(',', name, code, is_active), ';' ORDER BY id) FROM warehouses)))`)
	}
	text, version := g.receiptPage(tok)
	text["submitLabel"] = "Gagal"
	before := state()
	g.exec(`ALTER TABLE change_log RENAME TO change_log_off`)
	defer g.exec(`ALTER TABLE IF EXISTS change_log_off RENAME TO change_log`)

	for _, c := range []struct{ method, path, body string }{
		{"PUT", "/settings/app", clJSON(settings)},
		{"PUT", "/settings/wa-receipt-template", `{"template":"Gagal {tautan}"}`},
		{"PUT", "/settings/receipt-page", clJSON(map[string]any{"text": text, "version": version})},
		{"PUT", "/settings/loyalty", `{"enabled":true,"tierEnabled":false,"pointsPerThousand":9,"redemptionRate":100}`},
		{"POST", "/loyalty-conditions", clRule("CL Gagal Baru")},
		{"PUT", "/loyalty-conditions/" + rule, clRule("CL Gagal Ganti")},
		{"DELETE", "/loyalty-conditions/" + rule, ""},
		{"POST", "/outlets", `{"name":"CL Gagal Enam","code":"CL6","isActive":false}`},
		{"PUT", "/outlets/" + outlet, `{"name":"CL Gagal Ganti","code":"CL5","isActive":false}`},
		{"POST", "/receipt-templates", clTemplate("CL Gagal Dua", 58, 1)},
		{"PUT", "/receipt-templates/" + tpl, clTemplate("CL Gagal Ganti", 58, 1)},
		{"PUT", "/receipt-templates/assign", `{"templateId":"` + tpl + `","outletIds":["` + clOutletA + `"]}`},
		{"DELETE", "/receipt-templates/" + tpl, ""},
		{"POST", "/pos-layouts", clLayout("CL Gagal Dua", false, 1)},
		{"PUT", "/pos-layouts/" + layout, clLayout("CL Gagal Ganti", false, 1)},
		{"PUT", "/pos-layouts/assign", `{"layoutId":"` + layout + `","outletIds":["` + clOutletA + `"]}`},
		{"DELETE", "/pos-layouts/" + layout, ""},
		{"PUT", "/ota/pilot-outlet", `{"outletId":"` + clOutletA + `"}`},
		{"POST", "/warehouses", `{"name":"CL Gagal Gudang Dua","code":"CLW4","isActive":true}`},
		{"PUT", "/warehouses/" + store, `{"name":"CL Gagal Ganti","code":"CLW3","isActive":true}`},
		{"DELETE", "/warehouses/" + store, ""},
	} {
		if w := g.call(c.method, c.path, c.body, tok); w.Code < 400 {
			t.Errorf("%s %s: %d although the row cannot be written", c.method, c.path, w.Code)
		}
		if after := state(); after != before {
			t.Fatalf("%s %s changed data without a row", c.method, c.path)
		}
	}
}

// importCSV previews a file and applies it under key; it returns the status of the commit.
func (g *clGate) importCSV(tok, path, csv, file, key string) int {
	g.t.Helper()
	w := g.call("POST", path, clJSON(map[string]any{"csv": csv, "fileName": file, "dryRun": true}), tok)
	var preview struct {
		FileSHA256 string `json:"fileSha256"`
		Summary    map[string]any
	}
	g.data(w, &preview)
	if w.Code != 200 || preview.FileSHA256 == "" {
		g.t.Fatalf("preview %s: %d %s", path, w.Code, w.Body)
	}
	return g.commitCSV(tok, path, csv, file, key, preview.FileSHA256, preview.Summary)
}

func (g *clGate) commitCSV(tok, path, csv, file, key, sha string, summary map[string]any) int {
	g.t.Helper()
	g.ip++
	r := httptest.NewRequest(http.MethodPost, "/api/v1"+path, strings.NewReader(clJSON(map[string]any{
		"csv": csv, "fileName": file, "dryRun": false, "fileSha256": sha, "expectedSummary": summary})))
	r.RemoteAddr = "192.0.2.1:4321"
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Authorization", "Bearer "+tok)
	r.Header.Set("Idempotency-Key", key)
	w := httptest.NewRecorder()
	g.srv.ServeHTTP(w, r)
	return w.Code
}

const clImportHeader = "Nama,Brand,Kategori,Deskripsi,Ukuran,Harga,SKU,Barcode,Jual,Aktif,Unggulan\n"

// clImportFile is 100 products of 5 sizes each; price says what one row costs.
func clImportFile(price func(row int) int) string {
	var b strings.Builder
	b.WriteString(clImportHeader)
	for i := 0; i < 500; i++ {
		fmt.Fprintf(&b, "CL Impor %03d,CL,,,%dml,%d,CLI-%03d,,,,\n", i/5, (i%5+1)*10, price(i), i)
	}
	return b.String()
}

func (g *clGate) importIsOneRow(t *testing.T) {
	g.t = t
	boss, tok := g.boss("CL Impor")
	rows := func() string { return g.one(`SELECT count(*)::text FROM change_log WHERE action='imported'`) }
	all := func() string { return g.total() }

	before := all()
	if code := g.importCSV(tok, "/products/import", clImportFile(func(int) int { return 100000 }), "awal.csv", "cl-imp-1"); code != 200 {
		t.Fatalf("create import: %d", code)
	}
	run := g.one(`SELECT id::text FROM import_runs WHERE idempotency_key='cl-imp-1'`)
	r := g.last(run, 1)
	g.has(r, "imported", "fileName[] >awal.csv", "created[] >500", "updated[] >0", "newCategories[] >0")
	if r.Source != "import" || r.ActorID != boss || r.Actor != "CL Impor" || r.Type != "product" || r.Count != 4 {
		t.Errorf("import row: %+v", r)
	}
	if after := all(); after == before || rows() != "1" {
		t.Fatalf("rows after the create import: %s imported", rows())
	}

	changed := clImportFile(func(i int) int {
		if i == 0 || i == 1 || i == 499 {
			return 150000
		}
		return 100000
	})
	total := all()
	if code := g.importCSV(tok, "/products/import", changed, "harga.csv", "cl-imp-2"); code != 200 {
		t.Fatalf("price import: %d", code)
	}
	r = g.last(g.one(`SELECT id::text FROM import_runs WHERE idempotency_key='cl-imp-2'`), 1)
	g.has(r, "imported", "created[] >0", "updated[] >3",
		"price[CL Impor 000 10ml] 100000>150000", "price[CL Impor 000 20ml] 100000>150000",
		"price[CL Impor 099 50ml] 100000>150000")
	if r.Count != 7 || len(r.Changes) != 7 {
		t.Errorf("price import row: %d of %d differences %q", len(r.Changes), r.Count, r.lines())
	}
	if n := g.one(`SELECT count(*)::text FROM change_log`); n == total {
		t.Fatal("no row for the price import")
	}
	g.unchanged("a replay", func() {
		if code := g.importCSV(tok, "/products/import", changed, "harga.csv", "cl-imp-2"); code != 200 {
			t.Fatalf("replay: %d", code)
		}
	})
	g.unchanged("an import that changes nothing", func() {
		if code := g.importCSV(tok, "/products/import", changed, "harga.csv", "cl-imp-3"); code != 200 {
			t.Fatalf("same file again: %d", code)
		}
	})
	g.unchanged("a customer import", func() {
		if code := g.importCSV(tok, "/customers/import", "Nama,Telepon\nCL Impor Pelanggan,081234500055\n",
			"pelanggan.csv", "cl-imp-4"); code != 200 {
			t.Fatalf("customer import: %d", code)
		}
	})
	if rows() != "2" {
		t.Errorf("imported rows = %s, want 2", rows())
	}
}

// An import that waits for a save of the same product logs the price that save left.
func (g *clGate) importAndProductSave(t *testing.T) {
	g.t = t
	_, tok := g.boss("CL Impor Antre")
	id := g.do("POST", "/products", strings.Replace(clProduct("CL Impor Antre Parfum", "CLIA", "100000"),
		`"sellable"`, `"brand":"CL","sellable"`, 1), tok, 201)
	file := clImportHeader + "CL Impor Antre Parfum,CL,,,50ml,130000,CLIA-50,,,,\n" +
		"CL Impor Antre Parfum,CL,,,100ml,190000,CLIA-100,,,,\n"
	w := g.call("POST", "/products/import", clJSON(map[string]any{"csv": file, "dryRun": true}), tok)
	var preview struct {
		FileSHA256 string `json:"fileSha256"`
		Summary    map[string]any
	}
	g.data(w, &preview)
	if w.Code != 200 || preview.FileSHA256 == "" {
		t.Fatalf("preview: %d %s", w.Code, w.Body)
	}

	holder, err := g.pool.Begin(g.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = holder.Rollback(g.ctx) }()
	for _, sql := range []string{
		`SELECT 1 FROM products WHERE id=$1 FOR NO KEY UPDATE`,
		`UPDATE product_variants SET price=125000 WHERE product_id=$1 AND size='50ml'`,
	} {
		if _, err := holder.Exec(g.ctx, sql, id); err != nil {
			t.Fatal(err)
		}
	}
	done := make(chan int, 1)
	go func() {
		done <- g.commitCSV(tok, "/products/import", file, "antre.csv", "cl-imp-wait", preview.FileSHA256, preview.Summary)
	}()
	g.waitForLocks(1)
	// The import waits at the product, before it holds any of its sizes.
	g.exec(`SELECT 1 FROM product_variants WHERE product_id=$1 AND size='100ml' FOR UPDATE NOWAIT`, id)
	if err := holder.Commit(g.ctx); err != nil {
		t.Fatal(err)
	}
	if code := <-done; code != 200 {
		t.Fatalf("import behind the save: %d", code)
	}
	r := g.last(g.one(`SELECT id::text FROM import_runs WHERE idempotency_key='cl-imp-wait'`), 1)
	g.has(r, "imported", "price[CL Impor Antre Parfum 50ml] 125000>130000",
		"price[CL Impor Antre Parfum 100ml] 180000>190000")
}

// An import takes the products it changes in id order, whatever order their rows lie in, so two
// writers of the same products never hold one each.
func (g *clGate) importLocksInIDOrder(t *testing.T) {
	g.t = t
	_, tok := g.boss("CL Urut")
	const (
		low  = "00000000-0000-4000-8c00-0000000000b1"
		high = "00000000-0000-4000-8c00-0000000000b2"
	)
	// The higher id first, so the rows lie in the other order.
	for _, p := range [][2]string{{high, "CL Urut Dua"}, {low, "CL Urut Satu"}} {
		g.exec(`INSERT INTO products(id,name,brand) VALUES($1,$2,'CL')`, p[0], p[1])
		g.exec(`INSERT INTO product_variants(product_id,size,price) VALUES($1,'50ml',100000)`, p[0])
	}
	file := clImportHeader + "CL Urut Satu,CL,,,50ml,130000,CLU-1,,,,\n" + "CL Urut Dua,CL,,,50ml,130000,CLU-2,,,,\n"
	w := g.call("POST", "/products/import", clJSON(map[string]any{"csv": file, "dryRun": true}), tok)
	var preview struct {
		FileSHA256 string `json:"fileSha256"`
		Summary    map[string]any
	}
	g.data(w, &preview)
	if w.Code != 200 || preview.FileSHA256 == "" {
		t.Fatalf("preview: %d %s", w.Code, w.Body)
	}
	holder, err := g.pool.Begin(g.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = holder.Rollback(g.ctx) }()
	if _, err := holder.Exec(g.ctx, `SELECT 1 FROM products WHERE id=$1 FOR NO KEY UPDATE`, low); err != nil {
		t.Fatal(err)
	}
	done := make(chan int, 1)
	go func() {
		done <- g.commitCSV(tok, "/products/import", file, "urut.csv", "cl-imp-urut", preview.FileSHA256, preview.Summary)
	}()
	g.waitForLocks(1)
	g.exec(`SELECT 1 FROM products WHERE id=$1 FOR UPDATE NOWAIT`, high)
	if err := holder.Commit(g.ctx); err != nil {
		t.Fatal(err)
	}
	if code := <-done; code != 200 {
		t.Fatalf("import behind the lock: %d", code)
	}
}

// waitForLocks returns once n other connections wait for a lock.
func (g *clGate) waitForLocks(n int) {
	g.t.Helper()
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		if g.one(`SELECT (count(*) >= $1)::text FROM pg_stat_activity
			WHERE datname = current_database() AND wait_event_type = 'Lock'`, n) == "true" {
			return
		}
		if time.Now().After(deadline) {
			g.t.Fatalf("fewer than %d connections ever waited", n)
		}
	}
}

// A SKU mapping and a product save of the same product wait for each other on the product row, so
// the save logs the SKU the mapping left and neither one is aborted.
func (g *clGate) skuMappingAndProductSave(t *testing.T) {
	g.t = t
	_, tok := g.boss("CL Peta")
	mapping := func(prefix string) (id, variant, file string) {
		id = g.do("POST", "/products", clProduct("CL Peta "+prefix, prefix, "100000"), tok, 201)
		variant = g.one(`SELECT id::text FROM product_variants WHERE product_id=$1 AND size='50ml'`, id)
		return id, variant, "variant_id,fg_code,fg_slug,erp_group_key\n" +
			variant + "," + prefix + "-F50," + prefix + "-f50,erp:" + prefix + "\n"
	}
	start := func(file, key string) chan int {
		w := g.call("POST", "/admin/erp/sku-mapping/import", clJSON(map[string]any{"csv": file, "dryRun": true}), tok)
		var preview struct {
			FileSHA256 string `json:"fileSha256"`
			Summary    map[string]any
		}
		g.data(w, &preview)
		if w.Code != 200 {
			t.Fatalf("preview: %d %s", w.Code, w.Body)
		}
		done := make(chan int, 1)
		go func() {
			done <- g.commitCSV(tok, "/admin/erp/sku-mapping/import", file, "peta.csv", key, preview.FileSHA256, preview.Summary)
		}()
		return done
	}
	hold := func(sql, id string) func() {
		tx, err := g.pool.Begin(g.ctx)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = tx.Rollback(g.ctx) })
		if _, err := tx.Exec(g.ctx, sql, id); err != nil {
			t.Fatal(err)
		}
		return func() {
			if err := tx.Commit(g.ctx); err != nil {
				t.Fatal(err)
			}
		}
	}

	// The product is held first: the mapping must wait there, before it has touched a size.
	id, variant, file := mapping("CLPA")
	release := hold(`SELECT 1 FROM products WHERE id=$1 FOR NO KEY UPDATE`, id)
	done := start(file, "cl-map-1")
	g.waitForLocks(1)
	g.exec(`SELECT 1 FROM product_variants WHERE id=$1 FOR UPDATE NOWAIT`, variant)
	release()
	if code := <-done; code != 200 {
		t.Fatalf("mapping after the product was free: %d", code)
	}
	r := g.last(g.one(`SELECT id::text FROM import_runs WHERE idempotency_key='cl-map-1'`), 1)
	g.has(r, "imported", "fileName[] >peta.csv", "updated[] >1")
	if r.Source != "import" || r.Count != 4 {
		t.Errorf("mapping row: %+v", r)
	}

	// The mapping holds the product and waits for the size: a save queues behind it.
	id, variant, file = mapping("CLPB")
	release = hold(`SELECT 1 FROM product_variants WHERE id=$1 FOR UPDATE`, variant)
	done = start(file, "cl-map-2")
	g.waitForLocks(1)
	// The form names each size by its id and sends the ERP code the mapping is giving the size. A save
	// that read before the mapping committed would log that SKU as its own change.
	body := strings.Replace(clProduct("CL Peta CLPB", "CLPB", "130000"), `"CLPB-50"`, `"CLPB-F50"`, 1)
	for _, size := range []string{"50ml", "100ml"} {
		sizeID := g.one(`SELECT id::text FROM product_variants WHERE product_id=$1 AND size=$2`, id, size)
		body = strings.Replace(body, `{"size":"`+size+`"`, `{"id":"`+sizeID+`","size":"`+size+`"`, 1)
	}
	saved := make(chan *httptest.ResponseRecorder, 1)
	go func() { saved <- g.call("PUT", "/products/"+id, body, tok) }()
	g.waitForLocks(2)
	release()
	if code := <-done; code != 200 {
		t.Fatalf("mapping with a save waiting: %d", code)
	}
	if w := <-saved; w.Code != 200 {
		t.Fatalf("save behind the mapping: %d %s", w.Code, w.Body)
	}
	rows := g.typed(id, "product")
	last := rows[len(rows)-1]
	g.has(last, "updated", "price[50ml] 100000>130000")
	for _, line := range last.lines() {
		if strings.HasPrefix(line, "sku[50ml] CLPB-50>") {
			t.Errorf("the save logs a SKU the mapping had already replaced: %q", last.lines())
		}
	}
}

// clReads reports whether a snapshot names both the table and the column.
func clReads(sql, table, column string) bool {
	word := func(w string) bool { return regexp.MustCompile(`\b` + w + `\b`).MatchString(sql) }
	return word(table) && word(column)
}

// Every column of a table the log follows is either read by a snapshot or left out on purpose.
func (g *clGate) columnsAreDecided(t *testing.T) {
	g.t = t
	ignored := map[string]bool{}
	var snapshots []string
	for _, k := range changelog.Kinds() {
		for _, c := range k.Ignored() {
			ignored[c] = true
		}
		snapshots = append(snapshots, k.Snapshot())
	}
	logged := map[string]bool{}
	for table, columns := range changelog.Columns {
		for _, c := range columns {
			logged[table+"."+c] = true
			// A column named as logged is read by a snapshot of its table.
			if !slices.ContainsFunc(snapshots, func(sql string) bool { return clReads(sql, table, c) }) {
				t.Errorf("%s.%s is listed as logged but no snapshot reads it", table, c)
			}
		}
	}
	real := map[string]bool{}
	for table := range changelog.Columns {
		rows, err := g.pool.Query(g.ctx, `SELECT column_name FROM information_schema.columns
			WHERE table_schema = current_schema() AND table_name = $1`, table)
		if err != nil {
			t.Fatal(err)
		}
		var name string
		n := 0
		for rows.Next() {
			if err := rows.Scan(&name); err != nil {
				t.Fatal(err)
			}
			n++
			c := table + "." + name
			real[c] = true
			// A column one kind ignores may be logged by another, such as an outlet's assigned template.
			if !logged[c] && !ignored[c] {
				t.Errorf("%s: nobody decided. Read it in a snapshot and list it in changelog.Columns, "+
					"or name it in a Kind's ignore list with the reason", c)
			}
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		if n == 0 {
			t.Errorf("table %s does not exist", table)
		}
	}
	for c := range ignored {
		if !real[c] {
			t.Errorf("%s is ignored but is no column of a followed table", c)
		}
	}
	for c := range logged {
		if !real[c] {
			t.Errorf("%s is listed as logged but does not exist", c)
		}
	}
}
