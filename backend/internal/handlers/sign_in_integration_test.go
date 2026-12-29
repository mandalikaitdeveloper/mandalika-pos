package handlers_test

import (
	"encoding/json"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/mandalika/pos-backend/internal/handlers"
)

// TestSignInPostgres: emails in any letter case, the user's own password change and the
// password work of a sign-in, against a real PostgreSQL through the full router. No
// subtest may skip (the gate treats a skip as a failure).
func TestSignInPostgres(t *testing.T) {
	pool, ctx := handlers.GatePool(t, "SI", 26507)
	g := newAUGate(t, pool, ctx)

	t.Run("created with capitals signs in in any case", g.emailCreate)
	t.Run("same email in another case is refused", g.emailTaken)
	t.Run("row left with capitals signs in", g.emailLeftover)
	t.Run("admin reset takes the email in any case", g.emailAdminReset)
	t.Run("unknown email takes as long as a wrong password", g.sameWork)
	t.Run("migration lowercases emails without a twin", g.emailMigration)
}

// siInsert stores a user row with the email exactly as given.
func (g *auGate) siInsert(t *testing.T, id, email, role string) {
	t.Helper()
	var outlet any = auOutlet
	if role == "admin" {
		outlet = nil
	}
	g.exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id) VALUES($1,$2,$3,'SI user',$4,$5)`,
		id, email, g.hash, role, outlet)
}

func (g *auGate) siEmail(t *testing.T, id string) (email string) {
	t.Helper()
	if err := g.pool.QueryRow(g.ctx, `SELECT email FROM users WHERE id=$1`, id).Scan(&email); err != nil {
		t.Fatal(err)
	}
	return
}

func (g *auGate) emailMigration(t *testing.T) {
	raw, err := os.ReadFile("../db/migrations/0125_user_email_lowercase.sql")
	if err != nil {
		t.Fatal(err)
	}
	rows := []struct{ id, email, want string }{
		{"00000000-0000-4000-8f25-000000000001", "Mig.Alone@Example.Invalid", "mig.alone@example.invalid"},
		{"00000000-0000-4000-8f25-000000000002", "Mig.Pair@example.invalid", "Mig.Pair@example.invalid"},
		{"00000000-0000-4000-8f25-000000000003", "mig.pair@example.invalid", "mig.pair@example.invalid"},
		{"00000000-0000-4000-8f25-000000000004", "Mig.Both@example.invalid", "Mig.Both@example.invalid"},
		{"00000000-0000-4000-8f25-000000000005", "MIG.BOTH@example.invalid", "MIG.BOTH@example.invalid"},
	}
	for _, r := range rows {
		g.siInsert(t, r.id, r.email, "cashier")
	}
	for range 2 {
		g.exec(string(raw))
	}
	for _, r := range rows {
		if got := g.siEmail(t, r.id); got != r.want {
			t.Errorf("email of %q = %q, want %q", r.email, got, r.want)
		}
	}
}

// siCreate creates a cashier through the admin API.
func (g *auGate) siCreate(t *testing.T, srv http.Handler, admin, email string) (int, string) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{"email": email, "password": auPW, "displayName": "SI user",
		"role": "cashier", "outletId": auOutlet})
	w := g.call(srv, "POST", "/api/v1/users", string(body), admin, g.nextIP())
	return w.Code, w.Body.String()
}

// siAdmin is a router with its own cache and the access token of a new admin.
func (g *auGate) siAdmin(t *testing.T) (http.Handler, string) {
	t.Helper()
	c, _ := g.miniCache(t)
	srv := g.router(c)
	_, email := g.newUser("admin")
	return srv, g.mustLogin(srv, email).Access
}

func (g *auGate) emailCreate(t *testing.T) {
	srv, admin := g.siAdmin(t)
	if code, body := g.siCreate(t, srv, admin, "Si.One@Example.INVALID"); code != http.StatusCreated {
		t.Fatalf("create: %d %s", code, body)
	}
	if n := g.count(`SELECT count(*) FROM users WHERE email='si.one@example.invalid'`); n != 1 {
		t.Errorf("rows stored in lower case = %d, want 1", n)
	}
	for _, typed := range []string{"si.one@example.invalid", "Si.One@Example.INVALID", " SI.ONE@EXAMPLE.INVALID "} {
		if _, code := g.login(srv, typed, auPW); code != 200 {
			t.Errorf("sign-in as %q: %d, want 200", typed, code)
		}
	}
}

func (g *auGate) emailTaken(t *testing.T) {
	srv, admin := g.siAdmin(t)
	g.siInsert(t, "00000000-0000-4000-8f25-000000000011", "si.taken@example.invalid", "cashier")
	g.siInsert(t, "00000000-0000-4000-8f25-000000000012", "Si.Kept@Example.invalid", "cashier")
	for _, typed := range []string{"SI.Taken@example.invalid", "si.kept@example.invalid"} {
		code, body := g.siCreate(t, srv, admin, typed)
		if code != http.StatusBadRequest || !strings.Contains(body, "Email ini sudah dipakai pengguna lain.") {
			t.Errorf("create %q: %d %s", typed, code, body)
		}
		if n := g.count(`SELECT count(*) FROM users WHERE lower(email)=lower($1)`, typed); n != 1 {
			t.Errorf("rows for %q = %d, want 1", typed, n)
		}
	}
}

func (g *auGate) emailLeftover(t *testing.T) {
	c, _ := g.miniCache(t)
	srv := g.router(c)
	g.siInsert(t, "00000000-0000-4000-8f25-000000000021", "Si.Left@Example.invalid", "cashier")
	signsInAs := func(typed, wantID string) {
		t.Helper()
		u, _, err := g.store.Authenticate(g.ctx, typed, auPW)
		if err != nil || u.ID != wantID {
			t.Errorf("sign-in as %q: user %v err %v, want %s", typed, u, err, wantID)
		}
	}
	if _, code := g.login(srv, "si.left@example.invalid", auPW); code != 200 {
		t.Errorf("sign-in of a row with capitals: %d, want 200", code)
	}
	signsInAs("si.left@example.invalid", "00000000-0000-4000-8f25-000000000021")
	// With a row stored exactly in lower case beside it, that one signs in. The capital row is the older one.
	g.siInsert(t, "00000000-0000-4000-8f25-000000000022", "si.left@example.invalid", "cashier")
	signsInAs("Si.Left@Example.invalid", "00000000-0000-4000-8f25-000000000022")
}

func (g *auGate) emailAdminReset(t *testing.T) {
	const id = "00000000-0000-4000-8f25-000000000031"
	g.siInsert(t, id, "Si.Boss@Example.invalid", "admin")
	// The seed asks this to know whether the admin is there.
	if got, err := g.store.UserIDByEmail(g.ctx, "SI.Boss@Example.INVALID"); err != nil || got != id {
		t.Errorf("UserIDByEmail = %q, %v, want %s", got, err, id)
	}
	if _, err := g.store.ResetPasswordByEmail(g.ctx, " SI.BOSS@example.invalid ", "S3cret-si-pass-1"); err != nil {
		t.Fatalf("reset: %v", err)
	}
	u, _, err := g.store.Authenticate(g.ctx, "si.boss@example.invalid", "S3cret-si-pass-1")
	if err != nil || u.ID != id {
		t.Errorf("sign-in after reset: user %v err %v", u, err)
	}
}

// authTime is the median time of five refused sign-ins, after one to warm up.
func (g *auGate) authTime(t *testing.T, email string) time.Duration {
	t.Helper()
	var took []time.Duration
	for i := range 6 {
		start := time.Now()
		if _, _, err := g.store.Authenticate(g.ctx, email, "not-the-password"); err == nil {
			t.Fatalf("sign-in as %q succeeded", email)
		}
		if i > 0 {
			took = append(took, time.Since(start))
		}
	}
	slices.Sort(took)
	return took[len(took)/2]
}

func (g *auGate) sameWork(t *testing.T) {
	_, known := g.newUser("cashier")
	id, unusable := g.newUser("cashier")
	g.exec(`UPDATE users SET password_hash='!firebase-migrated-no-password' WHERE id=$1`, id)
	wrong := g.authTime(t, known)
	for name, email := range map[string]string{"unknown email": "si.nobody@example.invalid", "unusable stored hash": unusable} {
		if got := g.authTime(t, email); got < wrong/2 {
			t.Errorf("%s took %v, a wrong password %v", name, got, wrong)
		}
	}
}
