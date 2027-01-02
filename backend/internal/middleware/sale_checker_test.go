package middleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/mandalika/pos-backend/internal/auth"
)

// Marks of a sale are checked by an admin, or by a non-cashier who may void other people's sales.
func TestRequireSaleChecker(t *testing.T) {
	for _, c := range []struct {
		name, role string
		perms      []string
		want       int
	}{
		{"admin", "admin", nil, http.StatusOK},
		{"manager with the right", "manager", []string{"void_any"}, http.StatusOK},
		{"manager without it", "manager", []string{"void_own_shift", "view_reports"}, http.StatusForbidden},
		{"cashier with the right", "cashier", []string{"void_any"}, http.StatusForbidden},
		{"cashier", "cashier", nil, http.StatusForbidden},
	} {
		t.Run(c.name, func(t *testing.T) {
			ctx := context.WithValue(context.Background(), auth.CtxRole, c.role)
			ctx = context.WithValue(ctx, auth.CtxPerms, c.perms)
			h := RequireSaleChecker()(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusOK)
			}))
			w := httptest.NewRecorder()
			h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/", nil).WithContext(ctx))
			if w.Code != c.want {
				t.Fatalf("status = %d, want %d", w.Code, c.want)
			}
		})
	}
}
