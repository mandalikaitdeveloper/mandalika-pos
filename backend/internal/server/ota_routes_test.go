package server

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/config"
	"github.com/mandalika/pos-backend/internal/coverage"
)

// Publishing and managing tablet updates is admin-only on the REAL router: a manager with every
// settings right is refused before any database access.
func TestOtaAdminRoutes(t *testing.T) {
	router, issue := newRouteHarness(t)
	const outlet = "44444444-4444-4444-8444-444444444444"
	const id = "22222222-2222-2222-2222-222222222222"
	token := func(role string, cov coverage.Coverage) string {
		t.Helper()
		tok, err := auth.IssueAccessCov(routeHarnessSecret, time.Hour, adminUID, role, outlet, []string{"manage_settings"}, 0, cov)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	refused := map[string]string{
		"manager": token("manager", coverage.Coverage{All: true}),
		"cashier": token("cashier", coverage.Coverage{}),
	}
	admin := issue("admin", adminUID)

	for _, route := range []struct{ method, path string }{
		{http.MethodPost, "/api/v1/ota/publish"},
		{http.MethodGet, "/api/v1/ota/releases"},
		{http.MethodPost, "/api/v1/ota/releases/" + id + "/open"},
		{http.MethodPost, "/api/v1/ota/releases/" + id + "/withdraw"},
		{http.MethodPut, "/api/v1/ota/pilot-outlet"},
	} {
		for who, tok := range refused {
			if code := send(router, route.method, route.path, tok, `{}`).Code; code != http.StatusForbidden {
				t.Errorf("%s %s as %s = %d, want 403", route.method, route.path, who, code)
			}
		}
		// An admin reaches the handler, which may fail later on the unreachable database.
		code := send(router, route.method, route.path, admin, `{}`).Code
		if code == http.StatusForbidden || code == http.StatusNotFound || code == http.StatusMethodNotAllowed {
			t.Errorf("%s %s as admin = %d, must reach its handler", route.method, route.path, code)
		}
	}
}

// The bucket from the config is the one the publish handler accepts addresses of.
func TestOtaPublishUsesConfiguredBucket(t *testing.T) {
	router, issue := newRouteHarnessCfg(t, func(cfg *config.Config) { cfg.OTABucket = "harness-ota-bucket" })
	body := `{"version":"2.31.0","url":"https://example.invalid/a.zip","checksum":"c","nativeVersionCode":14}`
	rec := send(router, http.MethodPost, "/api/v1/ota/publish", issue("admin", adminUID), body)
	const want = "https://storage.googleapis.com/harness-ota-bucket/pos/android/14/2.31.0.zip"
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), want) {
		t.Errorf("publish = %d %s, want 400 naming %s", rec.Code, rec.Body.String(), want)
	}
}
