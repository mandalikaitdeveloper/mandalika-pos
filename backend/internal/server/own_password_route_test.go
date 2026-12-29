package server

import (
	"net/http"
	"testing"
)

// The own-password route takes any signed-in role and counts in the sign-in's per-address bucket.
// Both answers come before any DB access.
func TestOwnPasswordRouteNeedsSignIn(t *testing.T) {
	router, issue := newRouteHarness(t)
	const path = "/api/v1/account/password"
	const body = `{"currentPassword":"longenough1","newPassword":"short","refresh":"x"}`
	if rec := send(router, http.MethodPost, path, "", body); rec.Code != http.StatusUnauthorized {
		t.Fatalf("no token: status %d want 401 body=%s", rec.Code, rec.Body)
	}
	tok := issue("cashier", adminUID)
	if rec := send(router, http.MethodPost, path, tok, body); rec.Code != http.StatusBadRequest {
		t.Fatalf("cashier: status %d want 400 body=%s", rec.Code, rec.Body)
	}
	limited := false
	for range 11 {
		limited = send(router, http.MethodPost, path, tok, body).Code == http.StatusTooManyRequests
	}
	if !limited {
		t.Fatal("no 429 from one address: the route is not limited")
	}
	login := `{"email":"a@example.invalid","password":"longenough1"}`
	if rec := send(router, http.MethodPost, "/api/v1/auth/login", "", login); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("sign-in from the same address: status %d want 429 body=%s", rec.Code, rec.Body)
	}
}
