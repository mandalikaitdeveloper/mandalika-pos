package handlers_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/alicebob/miniredis/v2"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/cache"
	"github.com/mandalika/pos-backend/internal/changelog"
	"github.com/mandalika/pos-backend/internal/config"
	"github.com/mandalika/pos-backend/internal/db"
	"github.com/mandalika/pos-backend/internal/handlers"
	"github.com/mandalika/pos-backend/internal/server"
)

const (
	clOutletA = "00000000-0000-4000-8c00-000000000001"
	clOutletB = "00000000-0000-4000-8c00-000000000002"
	clPW      = "S3cret-cl-pass-0"
	clNewPW   = "S3cret-cl-pass-1"
	clOwnPW   = "S3cret-cl-pass-2"
	clPIN     = "73915248"
)

type clGate struct {
	t     *testing.T
	pool  *pgxpool.Pool
	ctx   context.Context
	srv   http.Handler
	store *auth.Store
	ip    int
}

type clRow struct {
	Source, ActorID, Actor, Type, Action, EntityID, Label string
	Count                                                 int
	Changes                                               []changelog.Change
}

// lines is the changes as "field[key] old>new".
func (r clRow) lines() []string {
	out := []string{}
	for _, c := range r.Changes {
		key := ""
		if c.Key != nil {
			key = *c.Key
		}
		out = append(out, c.Field+"["+key+"] "+strings.Join(c.Old, ",")+">"+strings.Join(c.New, ","))
	}
	return out
}

// Riwayat Perubahan (opt-in fresh synthetic cluster, port 26514, prefix CL).
func TestChangeLogPostgres(t *testing.T) {
	pool, ctx := handlers.GatePool(t, "CL", 26514)
	mr := miniredis.RunT(t)
	rc := redis.NewClient(&redis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = rc.Close() })
	cfg := &config.Config{
		AccessSecret:     []byte("CL-SYNTHETIC-ACCESS-KEY-NOT-A-PRODUCTION-SECRET"),
		RefreshSecret:    []byte("CL-SYNTHETIC-REFRESH-KEY-NOT-A-PRODUCTION-SECRET"),
		AccessTTL:        15 * time.Minute,
		RefreshTTL:       24 * time.Hour,
		RateLimitRPS:     1000,
		TrustedProxyHops: 1,
		CORSOrigins:      []string{"http://localhost"},
	}
	g := &clGate{t: t, pool: pool, ctx: ctx, store: auth.NewStore(pool),
		srv: server.New(cfg, &db.DB{Pool: pool}, cache.NewFromClient(rc), nil)}
	g.exec(`INSERT INTO outlets(id,name,code) VALUES($1,'CL Satu','CL1'),($2,'CL Dua','CL2')`, clOutletA, clOutletB)

	t.Run("user_and_rights", g.userAndRights)
	t.Run("no_secret_is_stored", g.noSecretIsStored)
	t.Run("change_fails_when_the_log_fails", g.changeFailsWhenTheLogFails)
	t.Run("every_kind_reads", g.everyKindReads)
	t.Run("forget_customers", g.forgetCustomers)
	t.Run("purge", g.purge)
	t.Run("two_saves_at_once", g.twoSavesAtOnce)
	t.Run("old_rows_and_limits", g.oldRowsAndLimits)
	t.Run("prices", g.prices)
	t.Run("bundle_prices", g.bundlePrices)
	t.Run("promotions_and_codes", g.promotionsAndCodes)
	t.Run("same_save_writes_nothing", g.sameSaveWritesNothing)
	t.Run("failed_change_leaves_no_row", g.failedChangeLeavesNoRow)
	t.Run("prices_fail_when_the_log_fails", g.pricesFailWhenTheLogFails)
	t.Run("two_price_saves_at_once", g.twoPriceSavesAtOnce)
	t.Run("bulk_codes_is_one_row", g.bulkCodesIsOneRow)
	t.Run("customer_delete", g.customerDelete)
	t.Run("customer_delete_without_the_log", g.customerDeleteWithoutTheLog)
	t.Run("sale_writes_nothing", g.saleWritesNothing)
	t.Run("settings_from_three_places", g.settingsFromThreePlaces)
	t.Run("loyalty_and_outlets", g.loyaltyAndOutlets)
	t.Run("warehouses", g.warehouses)
	t.Run("templates_and_layouts", g.templatesAndLayouts)
	t.Run("pilot_outlet", g.pilotOutlet)
	t.Run("each_setting_under_its_own_name", g.eachSettingUnderItsOwnName)
	t.Run("two_settings_saves_at_once", g.twoSettingsSavesAtOnce)
	t.Run("settings_fail_when_the_log_fails", g.settingsFailWhenTheLogFails)
	t.Run("import_is_one_row", g.importIsOneRow)
	t.Run("import_and_product_save", g.importAndProductSave)
	t.Run("import_locks_in_id_order", g.importLocksInIDOrder)
	t.Run("sku_mapping_and_product_save", g.skuMappingAndProductSave)
	t.Run("list_filters", g.listFilters)
	t.Run("start_clean_ups", g.startCleanUps)
	t.Run("columns_are_decided", g.columnsAreDecided)
}

func (g *clGate) exec(sql string, args ...any) {
	g.t.Helper()
	if _, err := g.pool.Exec(g.ctx, sql, args...); err != nil {
		g.t.Fatal(err)
	}
}

func (g *clGate) one(sql string, args ...any) (s string) {
	g.t.Helper()
	if err := g.pool.QueryRow(g.ctx, sql, args...).Scan(&s); err != nil {
		g.t.Fatal(err)
	}
	return
}

func (g *clGate) call(method, path, body, bearer string) *httptest.ResponseRecorder {
	g.t.Helper()
	g.ip++
	r := httptest.NewRequest(method, "/api/v1"+path, strings.NewReader(body))
	r.RemoteAddr = "192.0.2.1:4321"
	r.Header.Set("X-Forwarded-For", "198.51.100."+strconv.Itoa(g.ip%250+1))
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		r.Header.Set("Authorization", "Bearer "+bearer)
	}
	w := httptest.NewRecorder()
	g.srv.ServeHTTP(w, r)
	return w
}

// do is call with the expected status; it returns data.id when the answer has one.
func (g *clGate) do(method, path, body, bearer string, want int) string {
	g.t.Helper()
	w := g.call(method, path, body, bearer)
	if w.Code != want {
		g.t.Fatalf("%s %s: %d %s, want %d", method, path, w.Code, w.Body, want)
	}
	var env struct {
		ID   string `json:"id"`
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &env)
	if env.Data.ID != "" {
		return env.Data.ID
	}
	return env.ID
}

// admin creates an admin outside any request and signs in.
func (g *clGate) admin(email, name string) (id, access, refresh string) {
	g.t.Helper()
	id, err := g.store.CreateUser(g.ctx, email, clPW, name, "admin", "", nil, nil, false)
	if err != nil {
		g.t.Fatal(err)
	}
	access, refresh = g.login(email, clPW)
	return id, access, refresh
}

func (g *clGate) login(email, pw string) (access, refresh string) {
	g.t.Helper()
	body, _ := json.Marshal(map[string]string{"email": email, "password": pw})
	w := g.call("POST", "/auth/login", string(body), "")
	var env struct {
		Data struct{ Access, Refresh string }
	}
	if err := json.Unmarshal(w.Body.Bytes(), &env); err != nil || w.Code != 200 || env.Data.Access == "" {
		g.t.Fatalf("login %s: %d %s", email, w.Code, w.Body)
	}
	return env.Data.Access, env.Data.Refresh
}

// rows returns the log rows of one record, oldest first.
func (g *clGate) rows(entityID string) []clRow {
	g.t.Helper()
	rows, err := g.pool.Query(g.ctx, `SELECT source, COALESCE(actor_id::text,''), actor_name, entity_type, action,
		COALESCE(entity_id::text,''), entity_label, change_count, changes FROM change_log
		WHERE entity_id=$1 ORDER BY occurred_at, id`, entityID)
	if err != nil {
		g.t.Fatal(err)
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[clRow])
	if err != nil {
		g.t.Fatal(err)
	}
	return out
}

// fields is the record as it is now, each field as "field[key] >new".
func (g *clGate) fields(k changelog.Kind, id string) (lines []string) {
	g.t.Helper()
	if err := pgx.BeginFunc(g.ctx, g.pool, func(tx pgx.Tx) error {
		_, changes, err := changelog.Fields(g.ctx, tx, k, id)
		lines = clRow{Changes: changes}.lines()
		return err
	}); err != nil {
		g.t.Fatal(err)
	}
	return lines
}

func (g *clGate) total() string { return g.one(`SELECT count(*)::text FROM change_log`) }

// last checks that the record has exactly n rows and returns the newest.
func (g *clGate) last(entityID string, n int) clRow {
	g.t.Helper()
	rows := g.rows(entityID)
	if len(rows) != n {
		g.t.Fatalf("%d rows, want %d: %+v", len(rows), n, rows)
	}
	return rows[n-1]
}

func (g *clGate) expect(r clRow, source, actorID, actor, typ, action, label string, lines ...string) {
	g.t.Helper()
	got := []string{r.Source, r.ActorID, r.Actor, r.Type, r.Action, r.Label}
	want := []string{source, actorID, actor, typ, action, label}
	if !reflect.DeepEqual(got, want) {
		g.t.Errorf("row = %q, want %q", got, want)
	}
	if lines == nil {
		lines = []string{}
	}
	if !reflect.DeepEqual(r.lines(), lines) || r.Count != len(lines) {
		g.t.Errorf("%s %s changes (%d) = %q, want %q", typ, action, r.Count, r.lines(), lines)
	}
}

func (g *clGate) userAndRights(t *testing.T) {
	g.t = t
	boss, tok, _ := g.admin("cl-boss@example.test", "CL Boss")
	g.expect(g.last(boss, 1), "system", "", "", "user", "created", "CL Boss",
		"allOutlets[] >false", "email[] >cl-boss@example.test", "name[] >CL Boss", "role[] >admin")

	create := `{"email":"cl-mgr@example.test","password":"` + clPW + `","displayName":"CL Manajer","role":"manager",` +
		`"outletId":"` + clOutletA + `","outletIds":["` + clOutletA + `","` + clOutletB + `"],"permissions":["view_reports","manage_products"]}`
	id := g.do("POST", "/users", create, tok, 201)
	g.expect(g.last(id, 1), "user", boss, "CL Boss", "user", "created", "CL Manajer",
		"allOutlets[] >false", "email[] >cl-mgr@example.test", "extraOutlets[] >CL Dua (CL2)", "homeOutlet[] >CL Satu (CL1)",
		"name[] >CL Manajer", "permissions[] >manage_products,view_reports", "role[] >manager")

	update := `{"role":"cashier","outletId":"` + clOutletB + `","outletIds":["` + clOutletB + `"],"permissions":["view_reports"],` +
		`"basedOn":{"role":"manager","outletId":"` + clOutletA + `","outletIds":["` + clOutletA + `","` + clOutletB + `"],` +
		`"allOutlets":false,"permissions":["view_reports","manage_products"]}}`
	g.do("PUT", "/users/"+id, update, tok, 200)
	g.expect(g.last(id, 2), "user", boss, "CL Boss", "user", "updated", "CL Manajer",
		"extraOutlets[] CL Dua (CL2)>", "homeOutlet[] CL Satu (CL1)>CL Dua (CL2)",
		"permissions[] manage_products,view_reports>view_reports", "role[] manager>cashier")

	// Sent again it changes nothing, and a save made from rights that are gone is refused.
	before := g.total()
	g.do("PUT", "/users/"+id, update, tok, 200)
	stale := `{"permissions":["manage_products"],"basedOn":{"role":"manager","outletId":"` + clOutletA + `",` +
		`"outletIds":["` + clOutletA + `"],"allOutlets":false,"permissions":[]}}`
	g.do("PUT", "/users/"+id, stale, tok, 409)
	if after := g.total(); after != before {
		t.Errorf("a resend or a refused save wrote rows: %s -> %s", before, after)
	}

	// An extra outlet left over from an earlier role is not shown, so dropping it is not a change.
	g.exec(`INSERT INTO user_outlets(user_id,outlet_id) VALUES($1,$2)`, id, clOutletA)
	g.do("PUT", "/users/"+id, `{"displayName":"CL Kasir"}`, tok, 200)
	g.expect(g.last(id, 3), "user", boss, "CL Boss", "user", "updated", "CL Kasir", "name[] CL Manajer>CL Kasir")

	// All outlets instead of a list.
	wide := g.do("POST", "/users", `{"email":"cl-wide@example.test","password":"`+clPW+`","displayName":"CL Luas","role":"manager",`+
		`"outletId":"`+clOutletA+`","outletIds":["`+clOutletA+`","`+clOutletB+`"]}`, tok, 201)
	g.do("PUT", "/users/"+wide, `{"allOutlets":true,"outletId":null,"outletIds":[]}`, tok, 200)
	g.expect(g.last(wide, 2), "user", boss, "CL Boss", "user", "updated", "CL Luas",
		"allOutlets[] false>true", "extraOutlets[] CL Dua (CL2)>", "homeOutlet[] CL Satu (CL1)>")

	g.do("DELETE", "/users/"+id, "", tok, 204)
	g.expect(g.last(id, 4), "user", boss, "CL Boss", "user", "deleted", "CL Kasir",
		"allOutlets[] false>", "email[] cl-mgr@example.test>", "homeOutlet[] CL Dua (CL2)>",
		"name[] CL Kasir>", "permissions[] view_reports>", "role[] cashier>")

	self, selfTok, _ := g.admin("cl-self@example.test", "CL Sendiri")
	g.do("DELETE", "/users/"+self, "", selfTok, 204)
	g.expect(g.last(self, 2), "user", self, "CL Sendiri", "user", "deleted", "CL Sendiri",
		"allOutlets[] false>", "email[] cl-self@example.test>", "name[] CL Sendiri>", "role[] admin>")

	g.do("POST", "/custom-roles", `{"name":"CL Peran","permissions":["view_reports"]}`, tok, 201)
	role := g.one(`SELECT id::text FROM custom_roles WHERE name='CL Peran'`)
	g.expect(g.last(role, 1), "user", boss, "CL Boss", "role", "created", "CL Peran",
		"name[] >CL Peran", "permissions[] >view_reports")
	g.do("PUT", "/custom-roles/"+role, `{"name":"CL Peran","permissions":["view_reports","manage_products"]}`, tok, 200)
	g.expect(g.last(role, 2), "user", boss, "CL Boss", "role", "updated", "CL Peran",
		"permissions[] view_reports>manage_products,view_reports")
	g.do("PUT", "/custom-roles/"+role, `{"name":"CL Peran","permissions":["manage_products","view_reports"]}`, tok, 200)
	g.last(role, 2)
	g.do("PUT", "/custom-roles/"+role, `{"name":"CL Peran Baru","permissions":["manage_products","view_reports"]}`, tok, 200)
	g.expect(g.last(role, 3), "user", boss, "CL Boss", "role", "updated", "CL Peran Baru",
		"name[] CL Peran>CL Peran Baru")
	g.do("DELETE", "/custom-roles/"+role, "", tok, 200)
	g.expect(g.last(role, 4), "user", boss, "CL Boss", "role", "deleted", "CL Peran Baru",
		"name[] CL Peran Baru>", "permissions[] manage_products,view_reports>")

	// A role that is already gone is answered as not found.
	before = g.total()
	g.do("DELETE", "/custom-roles/"+role, "", tok, 404)
	if after := g.total(); after != before {
		t.Errorf("deleting a role that is gone wrote rows: %s -> %s", before, after)
	}
}

// noSecretIsStored runs every way a password or a PIN changes and then reads the whole log as text.
func (g *clGate) noSecretIsStored(t *testing.T) {
	g.t = t
	boss, tok, _ := g.admin("cl-secret@example.test", "CL Rahasia")
	id := g.do("POST", "/users", `{"email":"cl-pin@example.test","password":"`+clPW+`","displayName":"CL Pin","role":"cashier",`+
		`"outletId":"`+clOutletA+`","outletIds":["`+clOutletA+`"]}`, tok, 201)

	g.do("PUT", "/users/"+id+"/receive-pin", `{"pin":"`+clPIN+`"}`, tok, 200)
	g.expect(g.last(id, 2), "user", boss, "CL Rahasia", "user", "pin_set", "CL Pin")
	g.do("DELETE", "/users/"+id+"/receive-pin-lockout", "", tok, 204)
	g.expect(g.last(id, 3), "user", boss, "CL Rahasia", "user", "pin_unlocked", "CL Pin")
	g.do("PUT", "/users/"+id+"/receive-pin", `{"clear":true}`, tok, 200)
	g.expect(g.last(id, 4), "user", boss, "CL Rahasia", "user", "pin_cleared", "CL Pin")

	g.do("POST", "/users/"+id+"/reset-password", `{"password":"`+clNewPW+`"}`, tok, 204)
	g.expect(g.last(id, 5), "user", boss, "CL Rahasia", "user", "password_reset", "CL Pin")

	own, refresh := g.login("cl-pin@example.test", clNewPW)
	body, _ := json.Marshal(map[string]string{"currentPassword": clNewPW, "newPassword": clOwnPW, "refresh": refresh})
	g.do("POST", "/account/password", string(body), own, 204)
	g.expect(g.last(id, 6), "user", id, "CL Pin", "user", "password_changed", "CL Pin")

	// The seed and the staging scripts have no signed-in person.
	if _, err := g.store.ResetPasswordByEmail(g.ctx, "cl-secret@example.test", clNewPW); err != nil {
		t.Fatal(err)
	}
	g.expect(g.last(boss, 2), "system", "", "", "user", "password_reset", "CL Rahasia")

	// A user that does not exist gets no row, and the answer stays what it was.
	const nobody = "00000000-0000-4000-8c00-0000000000ff"
	g.do("DELETE", "/users/"+nobody+"/receive-pin-lockout", "", tok, 404)
	g.do("PUT", "/users/"+nobody+"/receive-pin", `{"clear":true}`, tok, 200)
	if n := len(g.rows(nobody)); n != 0 {
		t.Errorf("%d rows for a user that does not exist", n)
	}

	for _, secret := range []string{clPW, clNewPW, clOwnPW, clPIN, "argon2"} {
		if n := g.one(`SELECT count(*)::text FROM change_log c WHERE strpos(c::text, $1) > 0`, secret); n != "0" {
			t.Errorf("%s rows hold %q", n, secret)
		}
	}
}

func (g *clGate) changeFailsWhenTheLogFails(t *testing.T) {
	g.t = t
	_, tok, _ := g.admin("cl-fail@example.test", "CL Gagal")
	id := g.do("POST", "/users", `{"email":"cl-still@example.test","password":"`+clPW+`","displayName":"CL Tetap","role":"cashier",`+
		`"outletId":"`+clOutletA+`","outletIds":["`+clOutletA+`"],"permissions":["view_reports"]}`, tok, 201)
	g.do("POST", "/custom-roles", `{"name":"CL Utuh","permissions":["view_reports"]}`, tok, 201)
	role := g.one(`SELECT id::text FROM custom_roles WHERE name='CL Utuh'`)
	own, refresh := g.login("cl-still@example.test", clPW)
	ownBody, _ := json.Marshal(map[string]string{"currentPassword": clPW, "newPassword": clOwnPW, "refresh": refresh})
	state := func() string {
		return g.one(`SELECT md5(concat_ws('|',
			(SELECT string_agg(concat_ws(',', email, display_name, role, outlet_id, password_hash, receive_pin_hash, perm_version), ';' ORDER BY email) FROM users),
			(SELECT string_agg(user_id::text || permission, ';' ORDER BY user_id, permission) FROM user_permissions),
			(SELECT string_agg(name, ';' ORDER BY name) FROM custom_roles),
			(SELECT string_agg(role_id::text || permission, ';' ORDER BY role_id, permission) FROM custom_role_permissions)))`)
	}
	before := state()
	g.exec(`ALTER TABLE change_log RENAME TO change_log_off`)
	restore := func() { g.exec(`ALTER TABLE IF EXISTS change_log_off RENAME TO change_log`) }
	defer restore()

	for _, c := range []struct{ method, path, body, bearer string }{
		// First: the cases below may end the sign-in this one needs.
		{"POST", "/account/password", string(ownBody), own},
		{"POST", "/users", `{"email":"cl-new@example.test","password":"` + clPW + `","displayName":"CL Baru","role":"admin"}`, tok},
		{"PUT", "/users/" + id, `{"role":"manager","displayName":"CL Lain","permissions":["manage_products"]}`, tok},
		{"PUT", "/users/" + id + "/receive-pin", `{"pin":"` + clPIN + `"}`, tok},
		{"DELETE", "/users/" + id + "/receive-pin-lockout", "", tok},
		{"POST", "/users/" + id + "/reset-password", `{"password":"` + clNewPW + `"}`, tok},
		{"DELETE", "/users/" + id, "", tok},
		{"POST", "/custom-roles", `{"name":"CL Baru","permissions":["view_reports"]}`, tok},
		{"PUT", "/custom-roles/" + role, `{"name":"CL Ganti","permissions":["manage_products"]}`, tok},
		{"DELETE", "/custom-roles/" + role, "", tok},
	} {
		if w := g.call(c.method, c.path, c.body, c.bearer); w.Code < 400 {
			t.Errorf("%s %s: %d although the row cannot be written", c.method, c.path, w.Code)
		}
		if after := state(); after != before {
			t.Fatalf("%s %s changed data without a row:\n%s\n%s", c.method, c.path, before, after)
		}
	}
}

// everyKindReads runs every snapshot on a record of its type, so a wrong column is found here.
func (g *clGate) everyKindReads(t *testing.T) {
	g.t = t
	const (
		product = "00000000-0000-4000-8c00-000000000021"
		group   = "00000000-0000-4000-8c00-000000000031"
		promo   = "00000000-0000-4000-8c00-000000000041"
		code    = "00000000-0000-4000-8c00-000000000051"
		rule    = "00000000-0000-4000-8c00-000000000061"
		tpl     = "00000000-0000-4000-8c00-000000000071"
		layout  = "00000000-0000-4000-8c00-000000000081"
		role    = "00000000-0000-4000-8c00-000000000091"
		user    = "00000000-0000-4000-8c00-0000000000a1"
		store   = "00000000-0000-4000-8c00-0000000000b1"
	)
	g.exec(`INSERT INTO warehouses(id,name,code) VALUES($1,'CL Gudang Jenis','CLG')`, store)
	g.exec(`INSERT INTO users(id,email,password_hash,display_name,role) VALUES($1,'cl-kind@example.test','x','CL Jenis','admin')`, user)
	g.exec(`INSERT INTO custom_roles(id,name) VALUES($1,'CL Jenis')`, role)
	g.exec(`INSERT INTO products(id,name) VALUES($1,'CL Parfum')`, product)
	g.exec(`INSERT INTO product_variants(product_id,size,price,sku) VALUES($1,'50ml',120000,'CL-1'),($1,'50ml',130000,'CL-2')`, product)
	g.exec(`INSERT INTO outlet_variant_price(outlet_id,product_id,variant_size,price) VALUES($1,$2,'50ml',125000)`, clOutletA, product)
	g.exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,available) VALUES($1,$2,'50ml',false)`, clOutletB, product)
	g.exec(`INSERT INTO price_groups(id,name,sort_order) VALUES($1,'CL Kelompok',99)`, group)
	g.exec(`INSERT INTO bundle_prices(group_id,line,size,price) VALUES($1,'','50ml',90000)`, group)
	g.exec(`INSERT INTO promotions(id,name,type,value,outlet_ids,active_days) VALUES($1,'CL Promo','percentage',10,'null'::jsonb,'[1,2]')`, promo)
	g.exec(`INSERT INTO discount_codes(id,code,promotion_id,type,value) VALUES($1,'CLKODE',$2,'percentage',10)`, code, promo)
	g.exec(`INSERT INTO loyalty_conditions(id,name,type,trigger,reward_type) VALUES($1,'CL Aturan','always_on','x','set_points')`, rule)
	g.exec(`INSERT INTO receipt_templates(id,name,paper_width,blocks) VALUES($1,'CL Struk',58,'[]')`, tpl)
	g.exec(`INSERT INTO pos_layouts(id,name,config) VALUES($1,'CL Tata','{}')`, layout)
	g.exec(`UPDATE outlets SET receipt_template_id=$1, pos_layout_id=$2 WHERE id=$3`, tpl, layout, clOutletA)
	defer g.exec(`UPDATE outlets SET receipt_template_id=NULL, pos_layout_id=NULL WHERE id=$1`, clOutletA)

	ids := map[string]string{"users": user, "custom_roles": role}
	for i, c := range []struct {
		kind changelog.Kind
		id   string
		want string // one change the record must show, as "field[key] new"
	}{
		{changelog.User, ids["users"], "name[] CL Jenis"},
		{changelog.Role, ids["custom_roles"], "name[] CL Jenis"},
		{changelog.Product, product, "sku[50ml #2] "},
		{changelog.OutletPrice, product, "unavailable[] CL Dua (CL2) 50ml"},
		{changelog.BundlePrice, "", "price[CL Kelompok · Semua lini · 50ml] 90000"},
		{changelog.PriceGroup, group, "price[Semua lini · 50ml] 90000"},
		{changelog.Promotion, promo, "activeDays[] 1,2"},
		{changelog.Code, code, "promotion[] CL Promo"},
		{changelog.Settings, "", "receiptPage[submitLabel] Kirim penilaian"},
		{changelog.Loyalty, "", "enabled[] false"},
		{changelog.LoyaltyCondition, rule, "rewardType[] set_points"},
		{changelog.Outlet, clOutletA, "code[] CL1"},
		{changelog.Warehouse, store, "code[] CLG"},
		{changelog.ReceiptTemplate, tpl, "paperWidth[] 58"},
		{changelog.PosLayout, layout, "name[] CL Tata"},
		{changelog.ReceiptTemplateOutlets, "", "outlet[CL Satu (CL1)] CL Struk"},
		{changelog.PosLayoutOutlets, "", "outlet[CL Satu (CL1)] CL Tata"},
		{changelog.OtaPilot, "", ""},
	} {
		err := pgx.BeginFunc(g.ctx, g.pool, func(tx pgx.Tx) error {
			_, changes, err := changelog.Fields(g.ctx, tx, c.kind, c.id)
			if err != nil {
				return err
			}
			lines := clRow{Changes: changes}.lines()
			found := c.want == ""
			for _, l := range lines {
				field, value, _ := strings.Cut(c.want, "] ")
				if strings.HasPrefix(l, field+"] >") && strings.HasPrefix(strings.TrimPrefix(l, field+"] >"), value) {
					found = true
				}
			}
			if !found {
				t.Errorf("kind %d (%s): %q not in %q", i, c.kind.Type, c.want, lines)
			}
			id := c.id
			if _, err := changelog.Begin(g.ctx, tx, c.kind, id); err != nil {
				return err
			}
			_, err = changelog.BeginDelete(g.ctx, tx, c.kind, id)
			return err
		})
		if err != nil {
			t.Errorf("kind %d (%s): %v", i, c.kind.Type, err)
		}
	}
}

func (g *clGate) forgetCustomers(t *testing.T) {
	g.t = t
	const (
		customer = "00000000-0000-4000-8c00-0000000000c1"
		assigned = "00000000-0000-4000-8c00-0000000000d1"
		earlier  = "00000000-0000-4000-8c00-0000000000d2"
		other    = "00000000-0000-4000-8c00-0000000000d3"
	)
	g.exec(`INSERT INTO customers(id,name,phone) VALUES($1,'CL Pelanggan','081234500099')`, customer)
	err := pgx.BeginFunc(g.ctx, g.pool, func(tx pgx.Tx) error {
		for id, code := range map[string]string{assigned: "CLBUDI", earlier: "CLDULU", other: "CLUMUM"} {
			var owner any
			if id != other {
				owner = customer
			}
			if _, err := tx.Exec(g.ctx, `INSERT INTO discount_codes(id,code,type,value,customer_id) VALUES($1,$2,'percentage',5,$3)`,
				id, code, owner); err != nil {
				return err
			}
			if err := changelog.Created(g.ctx, tx, changelog.Code, id); err != nil {
				return err
			}
		}
		// An assignment that ended is known from the log alone.
		if _, err := tx.Exec(g.ctx, `UPDATE discount_codes SET customer_id=NULL WHERE id=$1`, earlier); err != nil {
			return err
		}
		return changelog.ForgetCustomers(g.ctx, tx, []string{customer})
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{assigned, earlier} {
		if r := g.last(id, 1); r.Label != "" || r.Count != 0 || len(r.Changes) != 0 {
			t.Errorf("row kept after the customer was forgotten: %+v", r)
		}
	}
	if r := g.last(other, 1); r.Label != "CLUMUM" || r.Count == 0 {
		t.Errorf("another code was emptied: %+v", r)
	}
}

func (g *clGate) purge(t *testing.T) {
	g.t = t
	g.exec(`INSERT INTO change_log(occurred_at,source,entity_type,action,entity_label)
		VALUES (now() - interval '25 months','system','user','updated','CL lama'),
		       (now() - interval '26 months','system','user','updated','CL lebih lama'),
		       (now() - interval '23 months','system','user','updated','CL baru')`)
	left := func() string {
		return g.one(`SELECT COALESCE(string_agg(entity_label, ',' ORDER BY occurred_at), '') FROM change_log
			WHERE entity_label IN ('CL lama','CL lebih lama','CL baru')`)
	}
	for _, c := range []struct {
		limit   int
		removed int64
		left    string
	}{{1, 1, "CL lama,CL baru"}, {5000, 1, "CL baru"}, {5000, 0, "CL baru"}} {
		n, err := changelog.Purge(g.ctx, g.pool, c.limit)
		if err != nil || n != c.removed || left() != c.left {
			t.Fatalf("purge(%d) = %d %v, left %q; want %d, %q", c.limit, n, err, left(), c.removed, c.left)
		}
	}
}

// twoSavesAtOnce: the rows of a record follow the order of its changes, each with the value it replaced.
func (g *clGate) twoSavesAtOnce(t *testing.T) {
	g.t = t
	_, tok, _ := g.admin("cl-twice@example.test", "CL Bersamaan")
	newRole := func(name string) string {
		g.do("POST", "/custom-roles", `{"name":"`+name+`","permissions":["view_reports"]}`, tok, 201)
		return g.one(`SELECT id::text FROM custom_roles WHERE name=$1`, name)
	}

	// A transaction that began first but changes the record last must be the newest row.
	role := newRole("CL v0")
	long, err := g.pool.Begin(g.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = long.Rollback(g.ctx) }()
	g.do("PUT", "/custom-roles/"+role, `{"name":"CL v1","permissions":["view_reports"]}`, tok, 200)
	tracked, err := changelog.Begin(g.ctx, long, changelog.Role, role)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := long.Exec(g.ctx, `UPDATE custom_roles SET name='CL v2' WHERE id=$1`, role); err != nil {
		t.Fatal(err)
	}
	if err := tracked.Done(g.ctx, long); err != nil {
		t.Fatal(err)
	}
	if err := long.Commit(g.ctx); err != nil {
		t.Fatal(err)
	}
	rows := g.rows(role)
	got := []string{}
	for _, r := range rows[1:] {
		got = append(got, r.lines()...)
	}
	if want := []string{"name[] CL v0>CL v1", "name[] CL v1>CL v2"}; !reflect.DeepEqual(got, want) {
		t.Errorf("order of the rows = %q, want %q", got, want)
	}

	// A save that waits for another one logs what that one left, not what was there before the wait.
	role = newRole("CL Antre")
	holder, err := g.pool.Begin(g.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = holder.Rollback(g.ctx) }()
	for _, sql := range []string{
		`SELECT 1 FROM custom_roles WHERE id=$1 FOR NO KEY UPDATE`,
		`INSERT INTO custom_role_permissions(role_id,permission) VALUES($1,'manage_products')`,
	} {
		if _, err := holder.Exec(g.ctx, sql, role); err != nil {
			t.Fatal(err)
		}
	}
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		done <- g.call("PUT", "/custom-roles/"+role, `{"name":"CL Antre","permissions":["view_reports"]}`, tok)
	}()
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		if g.one(`SELECT count(*)::text FROM pg_stat_activity
			WHERE datname = current_database() AND wait_event_type = 'Lock'`) != "0" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the second save never waited for the first")
		}
	}
	if err := holder.Commit(g.ctx); err != nil {
		t.Fatal(err)
	}
	if w := <-done; w.Code != 200 {
		t.Fatalf("second save: %d %s", w.Code, w.Body)
	}
	g.expect(g.last(role, 2), "user", g.one(`SELECT id::text FROM users WHERE email='cl-twice@example.test'`),
		"CL Bersamaan", "role", "updated", "CL Antre", "permissions[] manage_products,view_reports>view_reports")
}

// oldRowsAndLimits covers what no writer of this package's gate reaches by itself.
func (g *clGate) oldRowsAndLimits(t *testing.T) {
	g.t = t
	has := func(lines []string, want string) bool { return slices.Contains(lines, want) }
	mentions := func(lines []string, field string) bool {
		return slices.ContainsFunc(lines, func(l string) bool { return strings.HasPrefix(l, field+"[") })
	}

	// Rows left over from before: the home outlet among the extra ones, "all outlets" on another role.
	const manager = "00000000-0000-4000-8c00-0000000000e1"
	g.exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id)
		VALUES($1,'cl-old@example.test','x','CL Lama Sekali','manager',$2)`, manager, clOutletA)
	g.exec(`INSERT INTO user_outlets(user_id,outlet_id) VALUES($1,$2)`, manager, clOutletA)
	if lines := g.fields(changelog.User, manager); mentions(lines, "extraOutlets") {
		t.Errorf("the home outlet is listed as an extra one: %q", lines)
	}
	g.exec(`UPDATE users SET role='admin', outlet_id=NULL, all_outlets=true WHERE id=$1`, manager)
	if lines := g.fields(changelog.User, manager); !has(lines, "allOutlets[] >false") {
		t.Errorf("all outlets is shown for a role that has no such choice: %q", lines)
	}

	// An outlet without its own price group uses the default one.
	name := g.one(`SELECT name FROM price_groups WHERE is_default`)
	if lines := g.fields(changelog.BundlePrice, ""); !has(lines, "priceGroup[CL Satu (CL1)] >"+name) {
		t.Errorf("no default group %q for the outlet: %q", name, lines)
	}

	// A long label is cut; the count is of all differences, not only of the stored ones.
	changes := make([]changelog.Change, 305)
	for i := range changes {
		changes[i] = changelog.Change{Field: "f" + strconv.Itoa(i), New: []string{"x"}}
	}
	const event = "00000000-0000-4000-8c00-0000000000e2"
	if err := pgx.BeginFunc(g.ctx, g.pool, func(tx pgx.Tx) error {
		return changelog.Event(g.ctx, tx, changelog.Entry{Type: "user", Action: "updated", EntityID: event,
			Label: strings.Repeat("é", 1005), Changes: changes})
	}); err != nil {
		t.Fatal(err)
	}
	if r := g.last(event, 1); utf8.RuneCountInString(r.Label) != 1000 || r.Count != 305 || len(r.Changes) != 300 {
		t.Errorf("label %d, count %d, stored %d", utf8.RuneCountInString(r.Label), r.Count, len(r.Changes))
	}
	const product = "00000000-0000-4000-8c00-0000000000e3"
	g.exec(`INSERT INTO products(id,name) VALUES($1,'CL Banyak')`, product)
	g.exec(`INSERT INTO product_variants(product_id,size,price,sku,barcode)
		SELECT $1, n || 'ml', 1000, 'CLB-' || n, 'CLB' || n FROM generate_series(1,90) n`, product)
	if err := pgx.BeginFunc(g.ctx, g.pool, func(tx pgx.Tx) error {
		return changelog.Created(g.ctx, tx, changelog.Product, product)
	}); err != nil {
		t.Fatal(err)
	}
	if r := g.last(product, 1); r.Count <= 360 || len(r.Changes) != 300 {
		t.Errorf("product: count %d, stored %d", r.Count, len(r.Changes))
	}

	// Assigning and choosing the pilot outlet keep their action, also where no row existed before.
	rollback := errors.New("rollback")
	for _, c := range []struct {
		kind           changelog.Kind
		before, change string
		action         string
	}{
		{changelog.OtaPilot, `DELETE FROM ota_settings`,
			`INSERT INTO ota_settings(id,pilot_outlet_id) VALUES(1,'` + clOutletA + `')`, "updated"},
		{changelog.ReceiptTemplateOutlets, `INSERT INTO receipt_templates(name,paper_width,blocks) VALUES('CL Pasang',58,'[]')`,
			`UPDATE outlets SET receipt_template_id=(SELECT id FROM receipt_templates WHERE name='CL Pasang')`, "assigned"},
	} {
		err := pgx.BeginFunc(g.ctx, g.pool, func(tx pgx.Tx) error {
			if _, err := tx.Exec(g.ctx, c.before); err != nil {
				return err
			}
			tracked, err := changelog.Begin(g.ctx, tx, c.kind, "")
			if err != nil {
				return err
			}
			if _, err := tx.Exec(g.ctx, c.change); err != nil {
				return err
			}
			if err := tracked.Done(g.ctx, tx); err != nil {
				return err
			}
			var action string
			if err := tx.QueryRow(g.ctx, `SELECT action FROM change_log WHERE entity_type=$1 AND entity_id IS NULL`,
				c.kind.Type).Scan(&action); err != nil {
				return err
			}
			if action != c.action {
				t.Errorf("%s action = %q, want %q", c.kind.Type, action, c.action)
			}
			return rollback
		})
		if !errors.Is(err, rollback) {
			t.Errorf("%s: %v", c.kind.Type, err)
		}
	}
}
