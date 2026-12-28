package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mandalika/pos-backend/internal/auth"
)

// A stock change without its number is refused before any write (the handler has no repository).
func TestStockWriteNeedsNumber(t *testing.T) {
	h := &Handlers{}
	for _, c := range []struct {
		name    string
		handle  http.HandlerFunc
		query   string
		message string
	}{
		{"adjust", h.AdjustLocationStock, "?kind=warehouse&id=" + covA, msgNewQtyRequired},
		{"ingredient adjust", h.AdjustIngredientLocationStock, "?kind=warehouse&id=" + covA, msgNewQtyRequired},
		{"adjustment request", h.CreateAdjustmentRequest, "", msgNewQtyRequired},
	} {
		for _, body := range []string{`{"locationType":"warehouse","locationId":"` + covA + `"}`, `{"locationType":"warehouse","newQty":null}`} {
			r := httptest.NewRequest(http.MethodPost, "/x"+c.query, strings.NewReader(body))
			r.Header.Set("Idempotency-Key", "k")
			ctx := context.WithValue(r.Context(), auth.CtxRole, "admin")
			w := httptest.NewRecorder()
			c.handle(w, r.WithContext(ctx))
			if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), c.message) {
				t.Errorf("%s %s: %d %s", c.name, body, w.Code, w.Body.String())
			}
		}
	}
}
