package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	mw "github.com/mandalika/pos-backend/internal/middleware"
	"github.com/mandalika/pos-backend/internal/observability"
)

// assertResponseDefaults fails unless the answer carries each default exactly once.
func assertResponseDefaults(t *testing.T, label string, h http.Header) {
	t.Helper()
	for name, want := range map[string]string{"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"} {
		if got := h.Values(name); len(got) != 1 || got[0] != want {
			t.Errorf("%s: %s = %q, want exactly %q", label, name, got, want)
		}
	}
}

func TestEveryRouteCarriesTheResponseDefaults(t *testing.T) {
	router, _ := newRouteHarness(t)
	routes, ok := router.(chi.Routes)
	if !ok {
		t.Fatal("router does not expose its routes")
	}
	walked := 0
	err := chi.Walk(routes, func(method, pattern string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		path := strings.ReplaceAll(strings.ReplaceAll(pattern, "/*", ""), "{", "")
		path = strings.NewReplacer("token}", "x", "id}", "22222222-2222-2222-2222-222222222222").Replace(path)
		for strings.Contains(path, "}") {
			i := strings.Index(path, "}")
			j := strings.LastIndex(path[:i], "/")
			path = path[:j+1] + "x" + path[i+1:]
		}
		walked++
		assertResponseDefaults(t, method+" "+pattern, send(router, method, path, "", `{}`).Header())
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if walked == 0 {
		t.Fatal("no routes walked")
	}

	for _, tc := range []struct {
		label, method, path string
		want                int
	}{
		{"unknown path", http.MethodGet, "/no-such-path", http.StatusNotFound},
		{"wrong method", http.MethodDelete, "/livez", http.StatusMethodNotAllowed},
	} {
		rec := send(router, tc.method, tc.path, "", "")
		if rec.Code != tc.want {
			t.Fatalf("%s = %d, want %d", tc.label, rec.Code, tc.want)
		}
		assertResponseDefaults(t, tc.label, rec.Header())
	}

	// A preflight is answered by the CORS middleware itself.
	req := httptest.NewRequest(http.MethodOptions, "/api/v1/products", nil)
	req.Header.Set("Origin", "https://backoffice.example")
	req.Header.Set("Access-Control-Request-Method", http.MethodGet)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	assertResponseDefaults(t, "preflight", rec.Header())
}

func TestLimitedAnswerCarriesTheResponseDefaults(t *testing.T) {
	router, _ := newRouteHarness(t)
	// A malformed sign-in body is counted by the address limit and answered without the database.
	for i := 1; i <= 11; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", strings.NewReader("{"))
		req.RemoteAddr = "203.0.113.10:4000"
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		want := http.StatusBadRequest
		if i == 11 {
			want = http.StatusTooManyRequests
		}
		if rec.Code != want {
			t.Fatalf("POST #%d = %d, want %d", i, rec.Code, want)
		}
		if i == 11 {
			assertResponseDefaults(t, "429", rec.Header())
		}
	}
}

func TestRecoveredPanicCarriesTheResponseDefaults(t *testing.T) {
	sentry, err := observability.NewSentry("", "test", "r")
	if err != nil {
		t.Fatal(err)
	}
	h := sentryRecoverer(sentry, &fakeSink{})(mw.ResponseDefaults(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		panic("boom")
	})))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/orders", nil))
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d", w.Code)
	}
	assertResponseDefaults(t, "500", w.Header())
}

// The receipt page sets its own headers; the defaults neither replace nor double them.
func TestReceiptPageKeepsItsOwnPolicy(t *testing.T) {
	router, _ := newRouteHarness(t)
	rec := send(router, http.MethodGet, "/r/x", "", "")
	const want = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
	if got := rec.Header().Values("Content-Security-Policy"); len(got) != 1 || got[0] != want {
		t.Errorf("receipt page policy = %q", got)
	}
	assertResponseDefaults(t, "receipt page", rec.Header())
}
