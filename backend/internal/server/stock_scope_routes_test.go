package server

import (
	"net/http"
	"testing"
	"time"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/coverage"
)

// Warehouse stock, the discount code list and the warehouse list on the REAL router: who is
// refused, and that the right permission reaches the handler.
func TestStockScopeRoutes(t *testing.T) {
	router, issue := newRouteHarness(t)
	const outlet = "44444444-4444-4444-8444-444444444444"
	const (
		stock = "/api/v1/warehouses/22222222-2222-2222-2222-222222222222/stock"
		list  = "/api/v1/warehouses"
		codes = "/api/v1/discount-codes"
	)
	token := func(role string, perms ...string) string {
		t.Helper()
		tok, err := auth.IssueAccessCov(routeHarnessSecret, time.Hour, adminUID, role, outlet, perms, 0, coverage.Coverage{})
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	admin := issue("admin", adminUID)
	for _, c := range []struct {
		name, tok, path string
		refused         bool
	}{
		{"cashier stock", token("cashier", "create_order"), stock, true},
		{"cashier list", token("cashier", "create_order"), list, true},
		{"cashier codes", token("cashier", "create_order"), codes, true},
		{"cashier who requests stock: list", token("cashier", "request_stock"), list, false},
		{"cashier who requests stock: stock", token("cashier", "request_stock"), stock, true},
		{"cashier who counts: list", token("cashier", "manage_stock_count"), list, false},
		{"cashier with inventory: stock", token("cashier", "manage_inventory"), stock, false},
		{"cashier with inventory: list", token("cashier", "manage_inventory"), list, false},
		{"cashier who manages outlets: list", token("cashier", "manage_outlets"), list, false},
		{"manager without promotions: codes", token("manager", "manage_inventory"), codes, true},
		{"manager: list", token("manager"), list, false},
		{"manager with inventory: stock", token("manager", "manage_inventory"), stock, false},
		{"manager with promotions: codes", token("manager", "manage_promotions"), codes, false},
		{"admin stock", admin, stock, false},
		{"admin list", admin, list, false},
		{"admin codes", admin, codes, false},
	} {
		code := send(router, http.MethodGet, c.path, c.tok, "").Code
		if c.refused && code != http.StatusForbidden {
			t.Errorf("%s = %d, want 403", c.name, code)
		}
		if !c.refused && (code == http.StatusForbidden || code == http.StatusNotFound || code == http.StatusMethodNotAllowed) {
			t.Errorf("%s = %d, must reach its handler", c.name, code)
		}
	}
}
