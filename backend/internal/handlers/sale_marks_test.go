package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/mandalika/pos-backend/internal/read"
)

// A number that cannot be counted is an error, never 0: the menu must not say that nothing is open.
func TestOpenSaleMarkCountFails(t *testing.T) {
	pool, err := pgxpool.New(context.Background(), "postgres://nobody@127.0.0.1:1/none")
	if err != nil {
		t.Fatal(err)
	}
	pool.Close()
	w := httptest.NewRecorder()
	(&Handlers{Repo: read.New(pool)}).OpenSaleMarkCount(w, httptest.NewRequest(http.MethodGet, "/order-marks/open-count", nil))
	if w.Code != http.StatusInternalServerError || strings.Contains(w.Body.String(), "openCount") {
		t.Fatalf("open count = %d %s, want 500 without a number", w.Code, w.Body.String())
	}
}
