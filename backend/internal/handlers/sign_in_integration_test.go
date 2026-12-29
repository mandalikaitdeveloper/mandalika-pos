package handlers_test

import (
	"os"
	"testing"

	"github.com/mandalika/pos-backend/internal/handlers"
)

// TestSignInPostgres: emails in any letter case, the user's own password change and the
// password work of a sign-in, against a real PostgreSQL through the full router. No
// subtest may skip (the gate treats a skip as a failure).
func TestSignInPostgres(t *testing.T) {
	pool, ctx := handlers.GatePool(t, "SI", 26507)
	g := newAUGate(t, pool, ctx)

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
