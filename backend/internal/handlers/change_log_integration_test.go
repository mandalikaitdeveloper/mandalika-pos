package handlers_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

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
	g.do("DELETE", "/custom-roles/"+role, "", tok, 200)
	g.expect(g.last(role, 3), "user", boss, "CL Boss", "role", "deleted", "CL Peran",
		"name[] CL Peran>", "permissions[] manage_products,view_reports>")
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

	for _, c := range []struct{ method, path, body string }{
		{"POST", "/users", `{"email":"cl-new@example.test","password":"` + clPW + `","displayName":"CL Baru","role":"admin"}`},
		{"PUT", "/users/" + id, `{"role":"manager","displayName":"CL Lain","permissions":["manage_products"]}`},
		{"PUT", "/users/" + id + "/receive-pin", `{"pin":"` + clPIN + `"}`},
		{"DELETE", "/users/" + id + "/receive-pin-lockout", ""},
		{"POST", "/users/" + id + "/reset-password", `{"password":"` + clNewPW + `"}`},
		{"DELETE", "/users/" + id, ""},
		{"POST", "/custom-roles", `{"name":"CL Baru","permissions":["view_reports"]}`},
		{"PUT", "/custom-roles/" + role, `{"name":"CL Ganti","permissions":["manage_products"]}`},
		{"DELETE", "/custom-roles/" + role, ""},
	} {
		if w := g.call(c.method, c.path, c.body, tok); w.Code < 400 {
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
	)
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
		{changelog.ReceiptTemplate, tpl, "paperWidth[] 58"},
		{changelog.PosLayout, layout, "name[] CL Tata"},
		{changelog.ReceiptTemplateOutlets, "", "outlet[CL Satu (CL1)] Standar"},
		{changelog.PosLayoutOutlets, "", "outlet[CL Satu (CL1)] Standar"},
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
