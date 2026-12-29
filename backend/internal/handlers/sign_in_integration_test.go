package handlers_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/handlers"
	"github.com/mandalika/pos-backend/internal/rules"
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
	t.Run("of two rows with capitals the older signs in", g.emailTwoCapitals)
	t.Run("admin reset takes the email in any case", g.emailAdminReset)
	t.Run("unknown email takes as long as a wrong password", g.sameWork)
	t.Run("unknown email reads permissions too", g.samePermissionsQuery)
	t.Run("a failed permissions query is no refusal", g.brokenPermissionsQuery)
	t.Run("own password change ends the other sessions", g.ownPasswordSessions)
	t.Run("own password change with the just rotated token", g.ownPasswordRotated)
	t.Run("own password change ends a session known only to Redis", g.ownPasswordRedisOnly)
	t.Run("own password change ends a session without a family", g.ownPasswordNoFamily)
	t.Run("refused own password change writes nothing", g.ownPasswordRefused)
	t.Run("own password changed meanwhile", g.ownPasswordStale)
	t.Run("busy password work answers 503 and counts nothing", g.passwordBusy)
	t.Run("migration lowercases emails without a twin", g.emailMigration)
}

// passwordBusy: with every password slot taken nothing is checked, for a known and an unknown
// email alike, and no failed sign-in is counted.
func (g *auGate) passwordBusy(t *testing.T) {
	c, mr := g.miniCache(t)
	srv := g.router(c)
	_, adminEmail := g.newUser("admin")
	admin := g.mustLogin(srv, adminEmail).Access
	target, email := g.newUser("cashier")
	// A stored value that is no password hash.
	unreadable, noHash := g.newUser("cashier")
	g.exec(`UPDATE users SET password_hash = 'not-a-hash' WHERE id = $1`, unreadable)

	release := rules.HoldPasswordSlots(50 * time.Millisecond)
	defer release()
	refused := func(method, path, body, token string) {
		t.Helper()
		w := g.call(srv, method, path, body, token, g.nextIP())
		if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") != "5" ||
			!strings.Contains(w.Body.String(), rules.ErrPasswordBusy.Error()) {
			t.Errorf("%s %s: %d %s Retry-After=%q, want 503", method, path, w.Code, w.Body.String(), w.Header().Get("Retry-After"))
		}
	}
	for _, typed := range []string{email, noHash, "si.nobody@example.invalid"} {
		body, _ := json.Marshal(map[string]string{"email": typed, "password": "wrong-password"})
		refused("POST", "/api/v1/auth/login", string(body), "")
	}
	for _, key := range mr.Keys() {
		if strings.HasPrefix(key, "rl:login:email:") {
			t.Errorf("a failed sign-in was counted: %s", key)
		}
	}
	if code, body := g.siCreate(t, srv, admin, "si.busy@example.invalid"); code != http.StatusServiceUnavailable {
		t.Errorf("create user: %d %s, want 503", code, body)
	}
	refused("PUT", "/api/v1/users/"+target+"/receive-pin", `{"pin":"4321"}`, admin)

	release()

	// A check that got no slot is not followed by a second wait.
	const wait = time.Second
	again := rules.HoldPasswordSlots(wait)
	defer again()
	start := time.Now()
	if _, _, err := g.store.Authenticate(g.ctx, email, auPW); !errors.Is(err, rules.ErrPasswordBusy) {
		t.Errorf("sign-in while busy: err = %v, want ErrPasswordBusy", err)
	}
	if took := time.Since(start); took >= 2*wait {
		t.Errorf("sign-in while busy took %v, want one wait of %v", took, wait)
	}
	again()
	if _, code := g.login(srv, email, auPW); code != http.StatusOK {
		t.Errorf("sign-in after the slots are free: %d, want 200", code)
	}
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

func (g *auGate) emailTwoCapitals(t *testing.T) {
	// The older row has the larger id, so the age decides and not the id.
	const older, newer = "00000000-0000-4000-8f25-000000000029", "00000000-0000-4000-8f25-000000000028"
	g.siInsert(t, older, "Si.Twin@example.invalid", "cashier")
	g.siInsert(t, newer, "SI.TWIN@example.invalid", "cashier")
	g.exec(`UPDATE users SET created_at=now()-interval '1 day' WHERE id=$1`, older)
	u, _, err := g.store.Authenticate(g.ctx, "si.twin@example.invalid", auPW)
	if err != nil || u.ID != older {
		t.Errorf("sign-in: user %v err %v, want %s", u, err, older)
	}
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
	// Only an admin's password is reset this way.
	other, email := g.newUser("manager")
	before := g.credentials(t, other)
	if _, err := g.store.ResetPasswordByEmail(g.ctx, email, "S3cret-si-pass-1"); !errors.Is(err, auth.ErrNotFound) {
		t.Errorf("reset of a manager: err = %v, want %v", err, auth.ErrNotFound)
	}
	if after := g.credentials(t, other); after != before {
		t.Errorf("reset of a manager wrote: %q -> %q", before, after)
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

// queryLog records the SQL of every query of a pool.
type queryLog struct{ sql []string }

func (l *queryLog) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	l.sql = append(l.sql, d.SQL)
	return ctx
}

func (l *queryLog) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func (g *auGate) samePermissionsQuery(t *testing.T) {
	log := &queryLog{}
	cfg := g.pool.Config()
	cfg.ConnConfig.Tracer = log
	pool, err := pgxpool.NewWithConfig(g.ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	store := auth.NewStore(pool)
	_, known := g.newUser("cashier")
	for name, email := range map[string]string{"wrong password": known, "unknown email": "si.nobody@example.invalid"} {
		log.sql = nil
		if _, _, err := store.Authenticate(g.ctx, email, "not-the-password"); err == nil {
			t.Fatalf("sign-in as %q succeeded", email)
		}
		if !slices.ContainsFunc(log.sql, func(q string) bool { return strings.Contains(q, "FROM user_permissions") }) {
			t.Errorf("%s: no permissions query in %q", name, log.sql)
		}
	}
}

// permissionsBreaker makes the permissions query of a pool fail.
type permissionsBreaker struct{}

func (permissionsBreaker) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	if !strings.Contains(d.SQL, "FROM user_permissions") {
		return ctx
	}
	ended, cancel := context.WithCancel(ctx)
	cancel()
	return ended
}

func (permissionsBreaker) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

// When the database fails between the two queries, a known and an unknown email get the same answer.
func (g *auGate) brokenPermissionsQuery(t *testing.T) {
	cfg := g.pool.Config()
	cfg.ConnConfig.Tracer = permissionsBreaker{}
	pool, err := pgxpool.NewWithConfig(g.ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	store := auth.NewStore(pool)
	_, known := g.newUser("cashier")
	for name, email := range map[string]string{"known email": known, "unknown email": "si.nobody@example.invalid"} {
		if _, _, err := store.Authenticate(g.ctx, email, "not-the-password"); err == nil || errors.Is(err, auth.ErrNotFound) {
			t.Errorf("%s: err = %v, want the database error and no refusal", name, err)
		}
	}
}

const siNewPW = "S3cret-si-pass-2"

func (g *auGate) changeOwn(t *testing.T, srv http.Handler, access, current, next, refresh string) (int, string) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"currentPassword": current, "newPassword": next, "refresh": refresh})
	w := g.call(srv, "POST", "/api/v1/account/password", string(body), access, g.nextIP())
	return w.Code, w.Body.String()
}

func (g *auGate) me(srv http.Handler, access string) (int, string) {
	w := g.call(srv, "GET", "/api/v1/auth/me", "", access, g.nextIP())
	return w.Code, w.Body.String()
}

// credentials is what a refused change must leave as it is.
func (g *auGate) credentials(t *testing.T, id string) (s string) {
	t.Helper()
	if err := g.pool.QueryRow(g.ctx, `SELECT u.password_hash || ' ' || u.perm_version || ' ' ||
		(SELECT count(*) FROM refresh_tokens r WHERE r.user_id=u.id AND NOT r.revoked) FROM users u WHERE u.id=$1`, id).Scan(&s); err != nil {
		t.Fatal(err)
	}
	return
}

func (g *auGate) ownPasswordSessions(t *testing.T) {
	c, _ := g.miniCache(t)
	srv := g.router(c)
	_, email := g.newUser("cashier")
	a, b := g.mustLogin(srv, email), g.mustLogin(srv, email)
	if code, body := g.changeOwn(t, srv, a.Access, auPW, siNewPW, a.Refresh); code != http.StatusNoContent {
		t.Fatalf("change: %d %s", code, body)
	}
	if code, body := g.me(srv, b.Access); code != 401 || !strings.Contains(body, "token revoked") {
		t.Errorf("other session's access token: %d %s", code, body)
	}
	if _, code := g.refresh(srv, b.Refresh); code != 401 {
		t.Errorf("other session's refresh: %d, want 401", code)
	}
	kept, code := g.refresh(srv, a.Refresh)
	if code != 200 {
		t.Fatalf("own refresh: %d, want 200", code)
	}
	if code, body := g.me(srv, kept.Access); code != 200 {
		t.Errorf("own new access token: %d %s", code, body)
	}
	if _, code := g.login(srv, email, auPW); code != 401 {
		t.Errorf("old password: %d, want 401", code)
	}
	if _, code := g.login(srv, email, siNewPW); code != 200 {
		t.Errorf("new password: %d, want 200", code)
	}
}

func (g *auGate) ownPasswordRotated(t *testing.T) {
	c, _ := g.miniCache(t)
	srv := g.router(c)
	_, email := g.newUser("manager")
	first := g.mustLogin(srv, email)
	second, code := g.refresh(srv, first.Refresh)
	if code != 200 {
		t.Fatalf("refresh: %d", code)
	}
	// A client that refreshed on the way resends the body it built, with the token just replaced.
	if code, body := g.changeOwn(t, srv, second.Access, auPW, siNewPW, first.Refresh); code != http.StatusNoContent {
		t.Fatalf("change: %d %s", code, body)
	}
	if _, code := g.refresh(srv, second.Refresh); code != 200 {
		t.Errorf("own refresh: %d, want 200", code)
	}
}

func (g *auGate) ownPasswordRedisOnly(t *testing.T) {
	c, mr := g.miniCache(t)
	srv := g.router(c)
	// redisOnly signs in and drops the session row: what is left is the Redis key.
	redisOnly := func(email string) tokenPair {
		p := g.mustLogin(srv, email)
		g.exec(`DELETE FROM refresh_tokens WHERE jti=$1`, g.jti(p.Refresh))
		if !mr.Exists("refresh:" + g.jti(p.Refresh)) {
			t.Fatal("the session has no Redis key")
		}
		return p
	}
	_, email := g.newUser("cashier")
	_, bystander := g.newUser("cashier")
	a, b, untouched := g.mustLogin(srv, email), redisOnly(email), redisOnly(bystander)
	if code, body := g.changeOwn(t, srv, a.Access, auPW, siNewPW, a.Refresh); code != http.StatusNoContent {
		t.Fatalf("change: %d %s", code, body)
	}
	if _, code := g.refresh(srv, b.Refresh); code != 401 {
		t.Errorf("refresh of the Redis-only session: %d, want 401", code)
	}
	// Without a password change such a session is still taken over.
	if _, code := g.refresh(srv, untouched.Refresh); code != 200 {
		t.Errorf("refresh of another user's Redis-only session: %d, want 200", code)
	}
}

func (g *auGate) ownPasswordNoFamily(t *testing.T) {
	c, _ := g.miniCache(t)
	srv := g.router(c)
	id, email := g.newUser("cashier")
	a, b := g.mustLogin(srv, email), g.mustLogin(srv, email)
	g.exec(`UPDATE refresh_tokens SET family_id=NULL WHERE user_id=$1`, id)
	if code, body := g.changeOwn(t, srv, a.Access, auPW, siNewPW, a.Refresh); code != http.StatusNoContent {
		t.Fatalf("change: %d %s", code, body)
	}
	if _, code := g.refresh(srv, b.Refresh); code != 401 {
		t.Errorf("other session's refresh: %d, want 401", code)
	}
	if _, code := g.refresh(srv, a.Refresh); code != 200 {
		t.Errorf("own refresh: %d, want 200", code)
	}
}

func (g *auGate) ownPasswordRefused(t *testing.T) {
	c, _ := g.miniCache(t)
	srv := g.router(c)
	id, email := g.newUser("cashier")
	_, otherEmail := g.newUser("cashier")
	mine, other := g.mustLogin(srv, email), g.mustLogin(srv, otherEmail)
	g.mustLogin(srv, email)
	before := g.credentials(t, id)
	if code, body := g.changeOwn(t, srv, mine.Access, "S3cret-wrong-0", siNewPW, mine.Refresh); code != 422 {
		t.Errorf("wrong current password: %d %s", code, body)
	}
	if code, body := g.changeOwn(t, srv, mine.Access, auPW, siNewPW, other.Refresh); code != 409 {
		t.Errorf("another user's refresh token: %d %s", code, body)
	}
	if after := g.credentials(t, id); after != before {
		t.Errorf("a refused change wrote: %q -> %q", before, after)
	}
}

func (g *auGate) ownPasswordStale(t *testing.T) {
	c, _ := g.miniCache(t)
	srv := g.router(c)
	id, email := g.newUser("cashier")
	p := g.mustLogin(srv, email)
	_, otherEmail := g.newUser("cashier")
	other := g.mustLogin(srv, otherEmail)
	before := g.credentials(t, id)
	for name, tc := range map[string]struct {
		in   auth.OwnPasswordChange
		want error
	}{
		"hash changed meanwhile": {auth.OwnPasswordChange{UserID: id, VerifiedHash: "outdated", NewHash: "x", KeepJTI: g.jti(p.Refresh)}, auth.ErrCredentialsChanged},
		"session not stored":     {auth.OwnPasswordChange{UserID: id, VerifiedHash: g.hash, NewHash: "x", KeepJTI: "00000000-0000-4000-8f25-0000000000ff"}, auth.ErrRefreshRejected},
		"another user's session": {auth.OwnPasswordChange{UserID: id, VerifiedHash: g.hash, NewHash: "x", KeepJTI: g.jti(other.Refresh)}, auth.ErrRefreshRejected},
	} {
		if _, err := g.store.ChangeOwnPassword(g.ctx, tc.in); !errors.Is(err, tc.want) {
			t.Errorf("%s: err = %v, want %v", name, err, tc.want)
		}
	}
	if after := g.credentials(t, id); after != before {
		t.Errorf("a refused change wrote: %q -> %q", before, after)
	}
}
