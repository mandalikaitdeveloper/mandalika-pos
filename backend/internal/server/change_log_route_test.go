package server

import (
	"net/http"
	"testing"
	"time"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/coverage"
)

// Riwayat Perubahan is admin-only on the REAL router: no permission opens it, and nobody else
// reaches the database.
func TestChangeLogRouteAdminOnly(t *testing.T) {
	router, issue := newRouteHarness(t)
	const outlet = "44444444-4444-4444-8444-444444444444"
	const path = "/api/v1/change-log"

	token := func(role string, cov coverage.Coverage) string {
		t.Helper()
		perms := []string{"view_change_log", "manage_users", "manage_settings", "view_login_history", "view_reports"}
		tok, err := auth.IssueAccessCov(routeHarnessSecret, time.Hour, adminUID, role, outlet, perms, 0, cov)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	for who, c := range map[string]struct {
		tok  string
		want int
	}{
		"nobody":              {"", http.StatusUnauthorized},
		"all-outlets manager": {token("manager", coverage.Coverage{All: true}), http.StatusForbidden},
		"cashier":             {token("cashier", coverage.Coverage{}), http.StatusForbidden},
	} {
		if rec := send(router, http.MethodGet, path, c.tok, ""); rec.Code != c.want {
			t.Errorf("GET as %s = %d, want %d", who, rec.Code, c.want)
		}
	}
	// An admin reaches the handler (it may fail later on the unreachable database).
	rec := send(router, http.MethodGet, path, issue("admin", adminUID), "")
	if rec.Code == http.StatusForbidden || rec.Code == http.StatusNotFound || rec.Code == http.StatusMethodNotAllowed {
		t.Errorf("GET as admin = %d, must reach its handler", rec.Code)
	}
}
